import express from "express";
import * as licenseController from "../controller/licenseController.js";
import authMiddleware from "../middleware/authMiddleware.js";

const router = express.Router();
router.use(authMiddleware);

router.get("/me", licenseController.getMine);
router.post("/ping", licenseController.ping);
router.put("/profile", licenseController.updateProfile);
router.post("/deletion-request", licenseController.requestDeletion);
router.post("/deletion-cancel", licenseController.cancelDeletion);

export default router;
