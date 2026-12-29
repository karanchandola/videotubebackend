import { User } from "../models/user.models.js";
import ApiError from "../utils/ApiError.js";
import { asyncHandler } from "../utils/asynchandler.js";
import { uploadFileOnCloudinary } from "../utils/coudinary.js";
import Jwt from "jsonwebtoken";
import nodemailer from "nodemailer";
import crypto from "crypto";
import redis from "../config/redis.js";


const generateAccessandRefreshTokens = async (userId) => {
    const user = await User.findById(userId);
    if (!user) {
        throw new ApiError(404, "User not found", ["userId"]);
    }

    const accessToken = user.generateAccessToken();
    const refreshToken = user.generateRefreshToken();
    const updateResult = await User.updateOne(
        { _id: userId },
        { $set: { refreshToken } }
    );

    if (updateResult.matchedCount === 0) {
        throw new ApiError(404, "User not found", ["userId"]);
    }

    return { accessToken, refreshToken };
}

const registerUser = asyncHandler(async (req, res) => {
    // console.log("req.body", req.body);

    const { username, email, firstName, lastName, password } = req.body;

    if ([email, firstName, lastName, password].some(field => field?.trim() === "")) {
        throw new ApiError(400, "All fields are required", ["email", "firstName", "lastName", "password"]);
    }

    if (!username || username?.trim() === "") {
        username = email.split("@")[0]; // Generate username from email if not provided
    }

    const userExists = await User.findOne({
        $or: [{ username }, { email }]
    });

    if (userExists) {
        throw new ApiError(409, "User already exists", ["username", "email"]);
    }

    // console.log("req.files", req.files);
    // console.log("avatar", req.files?.avatar?.[0]?.path);
    // console.log("coverImage", req.files?.coverImage?.[0]?.path);


    const avatarLocalPath = req.files?.avatar?.[0]?.path || null;
    const coverImageLocalPath = req.files?.coverImage?.[0]?.path || null;

    if (avatarLocalPath) {
        const avatarUploadRes = await uploadFileOnCloudinary(avatarLocalPath)

        if (!avatarUploadRes?.secure_url) {
            throw new ApiError(500, "Failed to upload avatar image to Cloudinary");
        }

        req.body.avatar = avatarUploadRes.secure_url;
    }

    if (coverImageLocalPath) {
        const coverImageUploadRes = await uploadFileOnCloudinary(coverImageLocalPath)

        if (!coverImageUploadRes?.secure_url) {
            throw new ApiError(500, "Failed to upload cover image to Cloudinary");
        }

        req.body.coverImage = coverImageUploadRes.secure_url;
    }


    // console.log("req.body after adding avatar and coverImage", req.body);

    const newUser = await User.create({
        username: username.toLowerCase().trim(),
        email,
        firstName,
        lastName,
        password,
        avatar: req.body?.avatar || "",
        coverImage: req.body?.coverImage || "https://res.cloudinary.com/dxjv0qg1k/image/upload/v1696351875/default-cover-image_ow7y6r.png",
    })

    if (!newUser) {
        throw new ApiError(500, "Failed to create user");
    }

    const userCreated = await User.findById(newUser._id).select("-password -refreshToken"); //here -password and -refreshToken means we are excluding these fields from the response

    if (!userCreated) {
        throw new ApiError(500, "Failed to create user");
    }

    return res.status(201).json(
        new ApiResponse(201, "User registered successfully", userCreated)
    )
}
)

const loginUser = asyncHandler(async (req, res) => {
    /* todo :
        1. Validata the fields are req.
        2. check if user exists or not.
        3. check password is correct or not with bcrypt
        4. if pass correct : then generate tokens.
        5. send response in secure cookies.
    */
    const { username, email, password } = req.body;

    // here we are using username or email for login, like optional methods login using username or email

    if (!(username || email) || !password) {
        throw new ApiError(400, "Username or email and password are required", ["username", "email", "password"]);
    }


    const user = await User.findOne({
        $or: [{ username }, { email }]
    })

    if (!user) {
        throw new ApiError(404, "User not found", ["username", "email"]);

    }

    const isPasswordCorrect = await user.isPasswordCorrect(password); // in this we are passing the password from req.body and comparing it with the this.password which is the hashed password stored in the database

    if (!isPasswordCorrect) {
        throw new ApiError(401, "Invalid password", ["password"]);
    }

    const { accessToken, refreshToken } = await generateAccessandRefreshTokens(user._id);

    const loggedInUser = await User.findById(user._id).select("-password -refreshToken");

    if (!loggedInUser) {
        throw new ApiError(500, "Failed to login user");
    }

    const cookieOptions = {
        httpOnly: true,
        secure: true,
        maxAge: 7 * 24 * 60 * 60 * 1000, // 7 days
        sameSite: "None", // for cross-site cookie
    }

    return res
        .status(200)
        .cookie("accessToken", accessToken, cookieOptions)
        .cookie("refreshToken", refreshToken, cookieOptions)
        .header("Authorization", `Bearer ${accessToken}`)
        .json(
            new ApiResponse(200, "User logged in successfully", { user: loggedInUser, accessToken, refreshToken })
        )
})

const logoutUser = asyncHandler(async (req, res) => {
    await User.findByIdAndUpdate(req.user._id, {
        $unset: { refreshToken: 1 },
    }); // here we are unsetting the refreshToken field from the user document in the database when the user logs out, so that the refresh token is no longer valid and cannot be used to generate new access tokens.

    const cookieOptions = {
        httpOnly: true,
        secure: true,
        sameSite: "None",
    }

    return res
        .status(200)
        .clearCookie("accessToken", cookieOptions)
        .clearCookie("refreshToken", cookieOptions)
        .json(
            new ApiResponse(200, "User logged out successfully", {})
        )
})

const refreshAccessToken = async (req, res) => {
    try {
        const incomingRefreshToken =
            req.cookies?.refreshToken ||
            req.body?.refreshToken ||
            req.headers?.authorization?.replace("Bearer ", "");

        if (!incomingRefreshToken) {
            throw new ApiError(401, "Unauthorized: No refresh token provided");
        }


        const decodedToken = Jwt.verify(incomingRefreshToken, process.env.REFRESH_TOKEN_SECRET);

        const user = await User.findById(decodedToken?._id).select("+refreshToken");

        if (!user) {
            throw new ApiError(401, "Unauthorized: Invalid refresh token");
        }

        // Reuse detection: invalidate stored token if mismatch occurs
        if (incomingRefreshToken !== user.refreshToken) {
            user.refreshToken = undefined;
            await user.save(); //{ validateBeforeSave: false } adding it later if saving cause any error.

            throw new ApiError(401, "Unauthorized: Refresh token reuse detected");
        }

        const { accessToken, refreshToken } = await generateAccessandRefreshTokens(user._id);

        const isProduction = process.env.NODE_ENV === "production";
        const cookieOptions = {
            httpOnly: true,
            secure: isProduction,
            sameSite: isProduction ? "none" : "lax",
        };

        return res
            .status(200)
            .cookie("accessToken", accessToken, { ...cookieOptions, maxAge: 15 * 60 * 1000 }) // 15mins only
            .cookie("refreshToken", refreshToken, { ...cookieOptions, maxAge: 7 * 24 * 60 * 60 * 1000 }) // 7 days
            .json(new ApiResponse(200, "Access token refreshed successfully", {}));
    } catch (error) {
        if (error instanceof ApiError) throw error;
        throw new ApiError(401, error?.message || "Invalid or expired refresh token");
    }
}

// using this later for sending email, but for now we are using nodemailer
// const sendEmail = async (to, subject, text) => {
//     const resend = new Resend(process.env.RESEND_API_KEY);

//     const emailResponse = await resend.emails.send({
//         from: 'onboarding@resend.dev',
//         to: to,
//         subject: subject,
//         html: text,
//     });

//     return emailResponse;
// }

const transporter = nodemailer.createTransport({
    service: 'gmail',
    auth: {
        user: process.env.EMAIL_USER,
        pass: process.env.EMAIL_PASSWORD,
    },
});

const sendEmail = async (to, subject, text) => {
    const mailOptions = {
        from: process.env.EMAIL_USER,
        to: to,
        subject: subject,
        html: text,
    }

    const emailResponse = await transporter.sendMail(mailOptions);

    return emailResponse;
}
// we can use same fucntion for sending verfication email, and also for resend otp 
const sendVerificationEmail = asyncHandler(async (req, res) => {
    try {
        const email = req.user?.email; // Get email from req.user because we are verifying user using JWT (and if user has only registers we are marking it as logged-in user and sending verification email), here we are not taking email from req.body because it can be manipulated by user, so we are taking it from JWT token which is verified and secure.

        if (!email) {
            throw new ApiError(400, "Email is required", ["email"]);
        }

        // Rate limiting: Allow only one OTP request per minute per email

        const rateLimitKey = `otp-limit:${email}`;
        const isLimited = await redis.get(rateLimitKey);

        if (isLimited) {
            return res.status(429).json(
                new ApiResponse(429, "Too many OTP requests. Please try again later.", { email })
            );
        }

        const OTp = crypto.randomInt(100000, 1000000).toString(); // Generate a 6-digit OTP

        const subject = "Email Verification";
        const text = `<p>Your OTP for email verification is: <strong>${OTp}</strong>. OTP is only valid for 5 minutes.</p>`;

        const emailResponse = await sendEmail(email, subject, text);

        // console.log("Email response:", emailResponse);

        if (!emailResponse) {
            throw new ApiError(500, "Failed to send verification email");
        }

        const redisKey = `otp:${email}`;

        const hashedOTP = crypto.createHash("sha256").update(OTp).digest("hex"); // Hash the OTP before storing it in Redis

        await redis.set(redisKey, hashedOTP, "EX", 300); // Store hashed OTP in Redis with a 5-minute expiration

        await redis.set(rateLimitKey, "locked", "EX", 60); // Set rate limit key with a 1-minute expiration

        return res.status(200).json(
            new ApiResponse(200, "Verification email sent successfully", { email })
        )

    } catch (error) {
        throw new ApiError(500, "Failed to send verification email", error?.message || ["verification"]);
    }
})

const verifyUser = asyncHandler(async (req, res) => {
    try {
        const { otp } = req.body;

        const email = req.user?.email; // Get email from req.user because we are verifying user using JWT (and if user has only registers we are marking it as logged-in user and sending verification email), here we are not taking email from req.body because it can be manipulated by user, so we are taking it from JWT token which is verified and secure.

        if (!email) {
            throw new ApiError(400, "Email is required", ["email"]);
        }

        const attemptsKey = `otp-attempts:${email}`;
        const redisKey = `otp:${email}`;


        const attempts = await redis.get(attemptsKey);
    
        if (attempts && parseInt(attempts) >= 3) {
            await redis.del(redisKey); // Delete the OTP from Redis after 3 failed attempts
            return res.status(429).json(
                new ApiResponse(429, "Too many verification attempts. Please try again later.", { email })
            );
        }

        const hashedOTP = await redis.get(redisKey);

        if (!hashedOTP) {
            throw new ApiError(400, "OTP has expired or is invalid", ["otp"]);
        }

        const providedHashedOTP = crypto.createHash("sha256").update(otp).digest("hex");

        if(hashedOTP !== providedHashedOTP) {
            const newAttempts = await redis.incr(attemptsKey);

            if(newAttempts === 1) {
                await redis.expire(attemptsKey, 300); // Set expiration for attempts key to 5 minutes
            }

            const remainingAttempts = 3 - newAttempts;

            return res.status(400).json(
                new ApiResponse(400, `Invalid OTP. You have ${remainingAttempts} attempts left.`, { email })
            );
        }

        await redis.del(redisKey); // Delete the OTP from Redis after successful verification

        
        // Update the user's verified status in the database
        const user = await User.findOneAndUpdate(
            { email },
            { verified: true },
            { returnDocument: "after" }
        ).select("-password -refreshToken"); // Exclude sensitive fields

        if (!user) {
            throw new ApiError(404, "User not found", ["user"]);
        }

        await otpDocument.deleteOne(); // Delete the OTP document after successful verification

        return res.status(200).json(
            new ApiResponse(200, "User verified successfully", { user })
        );


    } catch (error) {
        throw new ApiError(500, "Failed to verify user", error?.message || ["verification"]);
    }
})


export {
    refreshAccessToken,
    registerUser,
    loginUser,
    logoutUser,
    generateAccessandRefreshTokens,
    sendVerificationEmail,
    verifyUser, 
    sendEmail
}
