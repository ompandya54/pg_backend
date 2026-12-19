import express from "express";
import * as aggregatorController from "../controller/aggregatorController.js";
import authMiddleware from "../middleware/authMiddleware.js";
import licenseMiddleware from "../middleware/licenseMiddleware.js";
import { webhookLimiter } from "../middleware/rateLimit.js";

const router = express.Router();

// Public webhook (optional shared secret via URBANPIPER_WEBHOOK_SECRET). No license check.
router.post("/webhook/urbanpiper", webhookLimiter, aggregatorController.urbanPiperWebhook);

// Authenticated POS endpoints
const pos = [authMiddleware, licenseMiddleware];
router.get("/orders", pos, aggregatorController.listOrders);
router.post("/orders/:id/accept", pos, aggregatorController.acceptOrder);
router.post("/orders/:id/reject", pos, aggregatorController.rejectOrder);
router.post("/simulate", pos, aggregatorController.simulateOrder);

export default router;
