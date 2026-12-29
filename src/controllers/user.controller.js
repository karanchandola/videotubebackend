import { User } from "../models/user.models.js";
import ApiError from "../utils/ApiError.js";
import { ApiResponse } from "../utils/ApiResponse.js";
import { asyncHandler } from "../utils/asynchandler.js";
import { deleteFileFromCloudinary, uploadFileOnCloudinary } from "../utils/coudinary.js";
import mongoose from "mongoose";
import crypto from "crypto";
import { sendEmail } from "./auth.controller.js";
import redis from "../config/redis.js";

//whenever token expires and server return 401 req. invalid token, then from frontend's side it calls this function silently to refresh the access token using the refresh token stored in the cookie or local storage. If the refresh token is valid, it will return a new access token and refresh token, otherwise it will return an error and the user will have to login again.

const resetPasswordUsingOldPassword = asyncHandler(async (req, res) => {
    const { email, oldPassword, newPassword } = req.body;

    if (!oldPassword || !newPassword) {
        throw new ApiError(400, "Old password and new password are required", ["oldPassword", "newPassword"]);
    }

    const user = await User.findOne({ email: email.toLowerCase() });

    if (!user) {
        throw new ApiError(404, "User not found", ["userId"]);
    }

    const isOldPasswordCorrect = await user.isPasswordCorrect(oldPassword);

    if (!isOldPasswordCorrect) {
        throw new ApiError(401, "Old password is incorrect", ["oldPassword"]);
    }

    user.password = newPassword;
    await user.save(); //here when saving the user data, the pre save hook will be called and the password will be hashed before saving to the database

    return res.status(200).json(
        new ApiResponse(200, "Password changed successfully", {})
    )
})

const resetPasswordEmailGeneration = asyncHandler(async (req, res) => {
    const { email } = req.body;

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

    const subject = "Password Reset OTP";
    const text = `<p>Your OTP for password reset is: <strong>${OTp}</strong>. OTP is only valid for 5 minutes.</p>`;

    const emailResponse = await sendEmail(email, subject, text);

    if (!emailResponse) {
        throw new ApiError(500, "Failed to send password reset email");
    }

    const redisKey = `otp:${email}`;

    const hashedOTP = crypto.createHash("sha256").update(OTp).digest("hex"); // Hash the OTP before storing it in Redis

    await redis.set(redisKey, hashedOTP, "EX", 300); // Store hashed OTP in Redis with a 5-minute expiration
    await redis.set(rateLimitKey, "locked", "EX", 60); // Set rate limit key with a 1-minute expiration

    return res.status(200).json(
        new ApiResponse(200, "Password reset OTP sent successfully", { email })
    )
})

const resetPasswordUsingOTP = asyncHandler(async (req, res) => {
    const { email, otp, newPassword } = req.body;

    if (!email || !otp || !newPassword) {
        throw new ApiError(400, "Email, OTP and new password are required", ["email", "otp", "newPassword"]);
    }

    const attemptsKey = `otp-attempts:${email}`;
    const redisKey = `otp:${email}`;
    const attempts = await redis.get(attemptsKey) || 0;

    if (attempts >= 5) {
        await redis.del(redisKey); // Delete the OTP from Redis after 5 failed attempts
        return res.status(429).json(
            new ApiResponse(429, "Too many failed OTP attempts. Please try again later.", { email })
        );
    }

    const hashedOTP = await redis.get(redisKey);

    if (!hashedOTP) {
        return res.status(400).json(
            new ApiResponse(400, "OTP has expired or is invalid. Please request a new OTP.", { email })
        );
    }

    const hashedInputOTP = crypto.createHash("sha256").update(otp).digest("hex");

    if (hashedInputOTP !== hashedOTP) {
        const newAttempts = await redis.incr(attemptsKey);

        if (newAttempts === 1) {
            await redis.expire(attemptsKey, 300); // Set expiration for attempts key to 5 minutes
        }

        const remainingAttempts = 5 - newAttempts;

        return res.status(400).json(
            new ApiResponse(400, `Invalid OTP. You have ${remainingAttempts} attempts left.`, { email })
        );
    }

    await redis.del(redisKey); // Delete the OTP from Redis after successful verification

    const user = await User.findOne({ email: email.toLowerCase() });

    console.log("user", user);

    if (!user) {
        throw new ApiError(404, "User not found", ["userId"]);
    }

    user.password = newPassword;
    await user.save(); //here when user data is saving, the pre save hook will be called and the password will be hashed before saving to the database

    return res.status(200).json(
        new ApiResponse(200, "Password changed successfully", {})
    )
})

const getCurrentUser = asyncHandler(async (req, res) => {
    return res.status(200).json(
        new ApiResponse(200, "Current user fetched successfully", req.user)
    )
})

// design update account details later based on the requirments.

const updateUserAvatar = asyncHandler(async (req, res) => {
    try {
        const avatarLocalPath = req.file?.path || null;

        if (!avatarLocalPath) {
            throw new ApiError(400, "Avatar image is required", ["avatar"]);
        }

        const avatarUploadRes = await uploadFileOnCloudinary(avatarLocalPath);

        if (!avatarUploadRes?.secure_url) {
            throw new ApiError(500, "Failed to upload avatar image to Cloudinary");
        }

        const updatedUser = await User.findByIdAndUpdate(req.user?._id, {
            $set: { avatar: avatarUploadRes.secure_url }
        }, { new: true, }
        ).select("-password -refreshToken"); // return the updated user document without password and refreshToken

        if (!updatedUser) {
            throw new ApiError(500, "Failed to update user avatar");
        }

        const publicId = avatarUploadRes.secure_url.split("/").pop().split(".")[0]; // Extracting public ID from the new uploaded avatar URL

        const deleteprvAvatar = await deleteFileFromCloudinary(publicId);

        console.log("deleteprvAvatar", deleteprvAvatar); //check the response what it returns when the file is deleted successfully or not found or failed to delete. It will help to handle the error properly.

        if (deleteprvAvatar?.result !== "ok" && deleteprvAvatar?.result !== "not found") {
            throw new ApiError(500, "Failed to delete previous avatar image from Cloudinary");
        }

        return res.status(200).json(
            new ApiResponse(200, "User avatar updated successfully", updatedUser)
        );
    } catch (error) {
        throw new ApiError(500, "Failed to update user avatar", error?.message || ["avatar"]);
    }

})

const updateUserCoverImage = asyncHandler(async (req, res) => {
    try {
        const coverImageLocalPath = req.file?.path || null;

        if (!coverImageLocalPath) {
            throw new ApiError(400, "Cover image is required", ["coverImage"]);
        }

        const coverImageUploadRes = await uploadFileOnCloudinary(coverImageLocalPath);

        if (!coverImageUploadRes?.secure_url) {
            throw new ApiError(500, "Failed to upload cover image to Cloudinary");
        }

        const updatedUser = await User.findByIdAndUpdate(req.user?._id, {
            $set: { coverImage: coverImageUploadRes.secure_url }
        }, { new: true, }
        ).select("-password -refreshToken"); // return the updated user document without password and refreshToken

        if (!updatedUser) {
            throw new ApiError(500, "Failed to update user cover image");
        }

        const publicId = coverImageUploadRes.secure_url.split("/").pop().split(".")[0]; // Extracting public ID from the new uploaded avatar URL

        const deleteprvAvatar = await deleteFileFromCloudinary(publicId);

        console.log("deleteprvAvatar", deleteprvAvatar);

        if (deleteprvAvatar?.result !== "ok" && deleteprvAvatar?.result !== "not found") {
            throw new ApiError(500, "Failed to delete previous cover image from Cloudinary");
        }

        return res.status(200).json(
            new ApiResponse(200, "User cover image updated successfully", updatedUser)
        );
    } catch (error) {
        throw new ApiError(500, "Failed to update user cover image", error?.message || ["coverImage"]);
    }

})


const getUserChannelProfile = asyncHandler(async (req, res) => {
    const { username } = req.params;

    if (!username || username?.trim() === "") {
        throw new ApiError(400, "Username is required", ["username"]);
    }

    const channel = await User.aggregate([
        {
            $match: { username: username?.toLowerCase() }
        },
        {
            $lookup: {
                from: "subscriptions",
                localField: "_id",
                foreignField: "channel",
                as: "subscribers"
            }
        }, // in this we get list of all subscribers for the channel
        {
            $lookup: {
                from: "subscriptions",
                localField: "_id",
                foreignField: "subscriber",
                as: "subscribedTo"
            }
        }, // in this we get list of all channels to which the user is subscribed to
        {
            $addFields: {
                subscriberCount: { $size: "$subscribers" },
                subscribedToCount: { $size: "$subscribedTo" },
                isSubscribed: {
                    $cond: {
                        if: { $in: [req.user?._id, "$subscribers.subscriber"] },
                        then: true,
                        else: false
                    }
                }
            }
        },
        {
            $project: {
                username: 1,
                fullname: 1,
                subscriberCount: 1,
                subscribedToCount: 1,
                isSubscribed: 1,
                avatar: 1,
                coverImage: 1,
                email: 1,
                createdAt: 1,
            }
        }
    ])

    console.log("channel", channel);

    if (!channel?.length) {
        throw new ApiError(404, "Channel not found", ["username"]);
    }

    return res.status(200).json(
        new ApiResponse(200, "Channel profile fetched successfully", channel[0])
    )
})

const getWatchHistory = asyncHandler(async (req, res) => {
    const user = await User.aggregate([
        {
            $match: {
                _id: new mongoose.Types.ObjectId(req.user?._id) //we used mongoose.Types.ObjectId to convert the string id to ObjectId type
            }
        },
        {
            $lookup: {
                from: "videos",
                localField: "watchHistory",
                foreignField: "_id",
                as: "watchHistory",
                pipeline: [
                    {
                        $lookup: {
                            from: "users",
                            localField: "owner",
                            foreignField: "_id",
                            as: "owner",
                            pipeline: [
                                {
                                    $project: {
                                        username: 1,
                                        fullName: 1,
                                    }
                                }
                            ]
                        }
                    },
                    {
                        $addFields: {
                            owner: { $first: "$owner" } //we used $first to get the first element of the owner array because we know that there will be only one owner for each video
                        }
                    }
                ]

            }
        }
    ])

    if (!user?.length) {
        throw new ApiError(404, "User not found", ["userId"]);
    }

    return res.status(200).json(
        new ApiResponse(200, "Watch history fetched successfully", user[0].watchHistory)
    )
})

const deleteUserAccount = asyncHandler(async (req, res) => {
    const userId = req.user?._id;

    if (!userId) {
        throw new ApiError(400, "User ID is required", ["userId"]);
    }

    const accountDeleted = await User.findByIdAndDelete(userId);

    if (!accountDeleted) {
        throw new ApiError(500, "Failed to delete user account", ["userId"]);
    }

    return res.status(200).json(
        new ApiResponse(200, "User account deleted successfully", {})
    )
})

export {
    resetPasswordEmailGeneration,
    resetPasswordUsingOTP,
    resetPasswordUsingOldPassword,
    getCurrentUser,
    updateUserAvatar,
    updateUserCoverImage,
    getUserChannelProfile,
    getWatchHistory,
    deleteUserAccount
};