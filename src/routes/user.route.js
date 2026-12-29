import { Router } from "express";
import {getCurrentUser, updateUserAvatar, updateUserCoverImage, resetPasswordUsingOldPassword, resetPasswordUsingOTP, getUserChannelProfile, deleteUserAccount, getWatchHistory, resetPasswordEmailGeneration } from "../controllers/user.controller.js";
import { upload } from "../middlewares/multer.middleware.js";
import { verifyJWT } from "../middlewares/auth.middleware.js";
 
const router = Router();

router.route("/sendresetPasswordEmail").post(
    resetPasswordEmailGeneration,
)

router.route("/resetPasswordUsingOTP").post(
    resetPasswordUsingOTP,
)

router.route("/resetPassword").post(
    resetPasswordUsingOldPassword,
)

// secured routes
 
router.route("/current-user").get(
    verifyJWT, 
    getCurrentUser,
)

router.route("/updateAvatar").post(
    verifyJWT,
    upload.single("avatar"),
    updateUserAvatar,
)

router.route("/updateCoverImage").post(
    verifyJWT,
    upload.single("coverImage"),
    updateUserCoverImage,
)

router.route("/getWatchHistory").get(
    verifyJWT,
    getWatchHistory,
)

router.route("/getUserChannelProfile/:username").get(
    verifyJWT,
    getUserChannelProfile,
)

router.route("/deleteUserAccount").delete(
    verifyJWT,
    deleteUserAccount,
)

export default router;
