import express from "express";
import * as adminController from "../controller/adminController.js";
import authMiddleware from "../middleware/authMiddleware.js";
import adminMiddleware from "../middleware/adminMiddleware.js";

const router = express.Router();
router.use(authMiddleware, adminMiddleware);

router.get("/stats", adminController.stats);
router.get("/users", adminController.listUsers);
router.get("/users/:userId", adminController.getUser);
router.patch("/users/:userId/license", adminController.updateLicense);
router.post("/users/:userId/purge", adminController.purgeUser);
router.get("/payments", adminController.listPayments);
router.post("/payments/:id/approve", adminController.approvePayment);
router.post("/payments/:id/reject", adminController.rejectPayment);
router.put("/config/app-control", adminController.updateAppControl);
router.get("/deletions", adminController.listDeletions);

export default router;
