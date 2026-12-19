import { asyncHandler, sendSuccess } from "../utils/commonFun.js";
import * as authService from "../service/authService.js";

const register = asyncHandler(async (req, res) => sendSuccess(res, await authService.register(req.body), "Account created. Check your email for the OTP.", 201));
const login = asyncHandler(async (req, res) => sendSuccess(res, await authService.login(req.body), "Logged in"));
const verifyOtp = asyncHandler(async (req, res) => sendSuccess(res, await authService.verifyOtp(req.body), "Email verified"));
const resendOtp = asyncHandler(async (req, res) => sendSuccess(res, await authService.resendOtp(req.body), "OTP sent"));
const googleAuth = asyncHandler(async (req, res) => sendSuccess(res, await authService.googleAuth(req.body), "Signed in with Google"));
const forgotPassword = asyncHandler(async (req, res) =>
  sendSuccess(res, await authService.forgotPassword(req.body), "If an account exists for this email, a reset code has been sent")
);
const resetPassword = asyncHandler(async (req, res) => sendSuccess(res, await authService.resetPassword(req.body), "Password reset. Please sign in."));
const changePassword = asyncHandler(async (req, res) => sendSuccess(res, await authService.changePassword(req.user, req.body), "Password changed"));
const deleteAccount = asyncHandler(async (req, res) =>
  sendSuccess(res, await authService.deleteAccount(req.user, req.body), "Account and all shop data permanently deleted")
);
const me = asyncHandler(async (req, res) => sendSuccess(res, await authService.getMe(req.user)));

export { register, login, verifyOtp, resendOtp, googleAuth, forgotPassword, resetPassword, changePassword, deleteAccount, me };
