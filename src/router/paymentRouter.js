import express from "express";
import * as paymentController from "../controller/paymentController.js";
import authMiddleware from "../middleware/authMiddleware.js";
import { paymentLimiter } from "../middleware/rateLimit.js";

const router = express.Router();
router.use(authMiddleware);

router.post("/requests", paymentLimiter, paymentController.createRequest);
router.get("/requests/latest", paymentController.latest);
router.get("/requests/me", paymentController.mine);

export default router;
