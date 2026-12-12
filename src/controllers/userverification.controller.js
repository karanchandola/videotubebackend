import { Resend } from "resend";
import { asyncHandler } from "../utils/asynchandler.js";
import ApiError from "../utils/ApiError.js";
import { ApiResponse } from "../utils/ApiResponse.js";
import { OTP } from "../models/otp.models.js";
import { User } from "../models/user.models.js";
import nodemailer from "nodemailer";
import crypto from "crypto";
import Redis from "ioredis";

const redis = new Redis();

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

export { sendVerificationEmail, verifyUser, sendEmail };