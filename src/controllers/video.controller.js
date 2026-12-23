import mongoose from "mongoose";
import { Video } from "../models/video.models.js";
import ApiError from "../utils/ApiError.js";
import { ApiResponse } from "../utils/ApiResponse.js";
import { asyncHandler } from "../utils/asynchandler.js";
import { deleteFileFromCloudinary, uploadFileOnCloudinary } from "../utils/coudinary.js";
import { View } from "../models/views.model.js";
import { Like } from "../models/likes.models.js";
import Jwt from "jsonwebtoken";
import { User } from "../models/user.models.js";


const uploadVideo = asyncHandler(async (req, res) => {
    try {
        const { title, description, duration, isPublic } = req.body;

        if (!title || !description || !duration || !isPublic) {
            res.status(400);
            throw new Error("Please provide all required fields");
        }

        const videoLocalPath = req.files?.video?.[0]?.path || null;
        const thumbnailLocalPath = req.files?.thumbnail?.[0]?.path || null;

        if (!videoLocalPath || !thumbnailLocalPath) {
            res.status(400);
            throw new Error("Please provide both video and thumbnail files");
        }

        const isVideoUploaded = await uploadFileOnCloudinary(videoLocalPath);

        if (!isVideoUploaded || !isVideoUploaded.secure_url) {
            res.status(500);
            throw new Error("Video upload failed");
        }

        const isThumbnailUploaded = await uploadFileOnCloudinary(thumbnailLocalPath);

        if (!isThumbnailUploaded || !isThumbnailUploaded.secure_url) {
            res.status(500);
            throw new Error("Thumbnail upload failed");
        }

        console.log("Video uploaded successfully:", isVideoUploaded.secure_url);
        console.log("Thumbnail uploaded successfully:", isThumbnailUploaded.secure_url);

        const video = await Video.create({
            title,
            description,
            duration,
            owner: req.user?._id,
            videoFile: isVideoUploaded.secure_url,
            thumbnail: isThumbnailUploaded.secure_url,
            isPublic: isPublic || true,
        })
        console.log("Video document created successfully:", video);

        if (!video) {
            res.status(500);
            throw new Error("Video upload failed");
        }

        res.status(201).json(
            new ApiResponse(201, "Video uploaded successfully", video)
        )

    } catch (error) {
        throw new ApiError(500, "Internal Server Error during video upload", error.message);
    }


})

const deleteVideo = asyncHandler(async (req, res) => {
    const { videoId } = req.params;

    if (!videoId) {
        res.status(400);
        throw new Error("Video ID is required");
    }

    const video = await Video.findById(videoId);

    if (!video) {
        res.status(404);
        throw new Error("Video not found");
    }

    const isOwner = video.owner.toString() === req.user?._id.toString();

    if (!isOwner) {
        res.status(403);
        throw new Error("You are not authorized to delete this video");
    }

    const videoCloudinaryId = video.videoFile.split("/").pop().split(".")[0]; // extract the public_id from the video URL

    const thumbnailCloudinaryId = video.thumbnail.split("/").pop().split(".")[0]; // extract the public_id from the thumbnail URL

    const isVideoDeleted = await video.deleteOne();

    if (!isVideoDeleted) {
        res.status(500);
        throw new Error("Failed to delete video");
    }

    await deleteFileFromCloudinary(videoCloudinaryId);
    await deleteFileFromCloudinary(thumbnailCloudinaryId);

    res.status(200).json(
        new ApiResponse(200, "Video deleted successfully", { videoId })
    )
})

const getVideoById = asyncHandler(async (req, res) => {
    const { videoId } = req.params;


    if (!videoId) {
        res.status(400);
        throw new Error("Video ID is required");
    }

    const accessToken = req.headers.authorization?.split(" ")[1]; // Extract the token from the Authorization header

    const decodedToken = accessToken ? Jwt.verify(accessToken, process.env.ACCESS_TOKEN_SECRET) : null;

    const user = decodedToken ? await User.findById(decodedToken._id).select("_id") : null;

    console.log("User from token:", user);

    const video = await Video.aggregate([
        {
            $match: { _id: new mongoose.Types.ObjectId(videoId) }
        },
        {
            $lookup: {
                from: "users",
                localField: "owner",
                foreignField: "_id",
                as: "ownerDetails",
                pipeline: [
                    {
                        $lookup: {
                            from: "subscriptions",
                            localField: "_id",
                            foreignField: "channel",
                            as: "subscribers",
                        }
                    },
                    {
                        $addFields: {
                            subscribersCount: { $size: "$subscribers" },
                            isSubscribed: user?._id
                                ? { $in: [user._id, "$subscribers.subscriber"] }
                                : false
                        }
                    },
                    {
                        $project: {
                            _id: 1,
                            username: 1,
                            avatar: 1,
                            subscribersCount: 1,
                            isSubscribed: 1
                        }
                    }
                ]
            }
        },
        {
            $addFields: {
                owner: { $first: "$ownerDetails" },
                subscribersCount: { $first: "$ownerDetails.subscribersCount" },
                isSubscribed: { $first: "$ownerDetails.isSubscribed" }
            }
        },
        {
            $project: {
                _id: 1,
                title: 1,
                description: 1,
                duration: 1,
                thumbnail: 1,
                videoFile: 1,
                owner: 1,
                subscribersCount: 1,
                isSubscribed: 1,
                views: 1,
                isPublic: 1,
            }
        }
    ])

    console.log("Video fetched successfully:", video);

    if (!video || video.length === 0) {
        res.status(404);
        throw new Error("Video not found");
    }

    if (!video[0].isPublic && video[0].owner._id.toString() !== req.user?._id.toString()) {
        res.status(403);
        throw new Error("You are not authorized to view this video");
    } // this cond. is to check if the video is private and the user is not the owner of the video, then throw an error


    const hasLiked = req.user?._id
        ? await Like.exists({ likeBy: req.user._id, targetId: videoId })
        : false;

    res.status(200).json(
        new ApiResponse(200, "Video fetched successfully", {
            video: video[0],
            hasLiked: !!hasLiked
        })
    );
})

// here we are getting video for any user based on their channel id
const getVideosByChannelId = asyncHandler(async (req, res) => {
    const { channelId } = req.params;
    const limit = parseInt(req.query?.limit) || 10; // default limit is 10
    const { lastId } = req.query;

    if (!channelId) {
        res.status(400);
        throw new Error("Channel ID is required");
    }

    const query = lastId ? { _id: { $lt: lastId } } : {};

    const videos = await Video.find({ owner: channelId, isPublic: true, ...query })
        .limit(limit)
        .sort({ _id: -1 })
        .select("-owner -description -isPublic -updatedAt");


    if (!videos || videos.length === 0) {
        res.status(404);
        throw new Error("No videos found");
    }

    const nextLastID = videos[videos.length - 1]._id; // get the last video id to be used as lastId in the next request

    res.status(200).json(
        new ApiResponse(200, "Videos fetched successfully", { videos, nextLastID })
    );
});

const getVideosByOwner = asyncHandler(async (req, res) => {
    const { lastId, limit } = req.query;

    const query = lastId ? { _id: { $lt: lastId } } : {};

    const videos = await Video.find({ owner: req.user?._id, ...query })
        .select("-owner -description -updatedAt").limit(parseInt(limit) || 10).sort({ _id: -1 });

    if (!videos || videos.length === 0) {
        res.status(404);
        throw new Error("No videos found");
    }

    return res.status(200).json(
        new ApiResponse(200, "Videos fetched successfully", { videos })
    );
})

// here we are using cursur based pagination to fetch videos, so that we can fetch videos in chunks and not all at once, which will be helpful in case of large number of videos
const getVideos = asyncHandler(async (req, res) => {
    console.log("Fetching videos with query params:", req.query);
    const limit = parseInt(req.query?.limit) || 10; 
    const { lastId } = req.query; 

    const query = lastId ? { _id: { $lt: new mongoose.Types.ObjectId(lastId) } } : {};

    const videos = await Video.aggregate([
        {
            $match: query
        },
        {
            $sort: { _id: -1 } 
        },
        {
            $limit: limit + 1 
        },
        {
            $lookup: {
                from: "users",
                localField: "owner",
                foreignField: "_id",
                as: "ownerDetails",
                pipeline: [{
                    $project: {
                        username: 1,
                        avatar: 1,
                    }
                }]
            }
        },
        {
            $addFields: {
                owner: { $first: "$ownerDetails" }
            }
        },
        {
            $project: {
                _id: 1,
                title: 1,
                views: 1,
                duration: 1,
                thumbnail: 1,
                createdAt: 1,
                videoFile: 1,
                owner: 1,
            }
        }
    ]);

    // 3. Handle empty state without throwing an error, returning an empty array and null for nextLastID
    if (!videos || videos.length === 0) {
        return res.status(200).json(
            new ApiResponse(200, "No more videos found", { videos: [], nextLastID: null })
        );
    }

    // 4. Determine if there is a next page based on "limit + 1" check
    let hasNextPage = videos.length > limit;
    let nextLastID = null;

    if (hasNextPage) {
        // Remove the extra 11th item so the frontend only receives the requested amount
        videos.pop();
        // The new cursor is the ID of the last item in our cleaned array
        nextLastID = videos[videos.length - 1]._id;
    } else {
        // If we fetched <= limit, we are on the very last page!
        nextLastID = null;
    }

    res.status(200).json(
        new ApiResponse(200, "Videos fetched successfully", { videos, nextLastID })
    );
});


const increaseViewsByOne = asyncHandler(async (req, res) => {
    const { videoId } = req.params;

    const viewLog = await View.findOneAndUpdate(
        { video: videoId, user: req.user?._id },
        { $setOnInsert: { video: videoId, user: req.user?._id } },
        { upsert: true, returnDocument: "before" } // new: false gives us the state BEFORE the operation
    );

    if(viewLog) {
        return res.status(200).json(
            new ApiResponse(200, "View already logged for this user", { videoId })
        )
    }
    const video = await Video.findByIdAndUpdate(videoId, {
        $inc: { views: 1 }
    }, { returnDocument: "after" });

    if (!video) {
        res.status(404);
        throw new Error("Video not found");
    }

    return res.status(200).json(
        new ApiResponse(200, "Video views increased successfully", { video })
    )
})

const togglePublicStatus = asyncHandler(async (req, res) => {
    const { videoId } = req.params;

    const video = await Video.findById(videoId);

    if (!video) {
        res.status(404);
        throw new Error("Video not found");
    }

    if (video.owner.toString() !== req.user?._id.toString()) {
        res.status(403);
        throw new Error("You are not authorized to toggle the public status of this video");
    }

    video.isPublic = !video.isPublic;
    await video.save();

    return res.status(200).json(
        new ApiResponse(200, "Video public status toggled successfully", { video })
    )
})

const updateVideoDetails = asyncHandler(async (req, res) => {
    const { videoId } = req.params;
    const { title, description, isPublic } = req.body;

    const thumbnailLocalPath = req.files?.thumbnail?.[0]?.path || null;

    const video = await Video.findById(videoId);

    if (!video) {
        res.status(404);
        throw new Error("Video not found");
    }

    if (video.owner.toString() !== req.user?._id.toString()) {
        res.status(403);
        throw new Error("You are not authorized to update this video");
    }

    video.title = title || video.title;
    video.description = description || video.description;
    video.isPublic = isPublic !== undefined ? isPublic : video.isPublic;

    if(thumbnailLocalPath) {
        const isThumbnailUploaded = await uploadFileOnCloudinary(thumbnailLocalPath);

        if (!isThumbnailUploaded || !isThumbnailUploaded.secure_url) {
            res.status(500);
            throw new Error("Thumbnail upload failed");
        }

        const thumbnailCloudinaryId = video.thumbnail.split("/").pop().split(".")[0]; // extract the public_id from the thumbnail URL of the existing video

        await deleteFileFromCloudinary(thumbnailCloudinaryId); // delete the existing thumbnail from cloudinary

        video.thumbnail = isThumbnailUploaded.secure_url; // update the thumbnail URL in the video document
    }

    await video.save();

    return res.status(200).json(
        new ApiResponse(200, "Video details updated successfully", { video })
    )
})

export {
    uploadVideo,
    getVideoById,
    getVideos,
    getVideosByChannelId,
    deleteVideo,
    getVideosByOwner,
    increaseViewsByOne,
    togglePublicStatus,
    updateVideoDetails
}