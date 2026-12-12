import { Router } from "express";
import { registerUser, logoutUser, loginUser, refreshAccessToken, getCurrentUser, updateUserAvatar, updateUserCoverImage, resetPasswordUsingOldPassword, resetPasswordEmail, resetPasswordUsingOTP, getUserChannelProfile, deleteUserAccount, getWatchHistory, resetPasswordEmailGeneration } from "../controllers/user.controller.js";
import { upload } from "../middlewares/multer.middleware.js";
import { verifyJWT } from "../middlewares/auth.middleware.js";
import { sendVerificationEmail, verifyUser } from "../controllers/userverification.controller.js";
 
const router = Router();


router.route("/register").post(
    upload.fields([
        { name: "avatar", maxCount: 1},
        { name: "coverImage", maxCount: 1}
    ]),
    registerUser
);

router.route("/login").post( loginUser );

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

router.route("/sendVerficationEmail").post(
    verifyJWT,
    sendVerificationEmail,
)

router.route("/verify").post(
    verifyJWT,
    verifyUser,
)

router.route("/logout").post(
    verifyJWT,
    logoutUser,
);

router.route("/refreshToken").post(
    refreshAccessToken,
)

 
router.route("/getCurrentUser").get(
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
