import { Router } from "express";
import { upload } from "../middlewares/multer.middleware.js";
import { loginUser, logoutUser, refreshAccessToken, registerUser, sendVerificationEmail, verifyUser } from "../controllers/auth.controller.js";
import { verifyJWT } from "../middlewares/auth.middleware.js";

const router = Router();

router.route("/register").post(
    upload.fields([
        { name: "avatar", maxCount: 1},
        { name: "coverImage", maxCount: 1}
    ]),
    registerUser
);

router.route("/login").post( loginUser );


// secured routes

router.route("/sendVerificationEmail").post(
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

export default router;