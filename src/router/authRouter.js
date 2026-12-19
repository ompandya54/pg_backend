import express from "express";
import * as authController from "../controller/authController.js";
import authMiddleware from "../middleware/authMiddleware.js";
import { authLimiter } from "../middleware/rateLimit.js";

const router = express.Router();

router.post("/register", authLimiter, authController.register);
router.post("/login", authLimiter, authController.login);
router.post("/verify-otp", authLimiter, authController.verifyOtp);
router.post("/resend-otp", authLimiter, authController.resendOtp);
router.post("/google", authLimiter, authController.googleAuth);
router.post("/forgot-password", authLimiter, authController.forgotPassword);
router.post("/reset-password", authLimiter, authController.resetPassword);
router.post("/change-password", authLimiter, authMiddleware, authController.changePassword);
router.get("/me", authMiddleware, authController.me);
// Permanent self-deletion. POST alias for clients/proxies that drop DELETE bodies.
router.delete("/account", authLimiter, authMiddleware, authController.deleteAccount);
router.post("/account/delete", authLimiter, authMiddleware, authController.deleteAccount);

export default router;
