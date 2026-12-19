import express from "express";
import config from "../config/index.js";
import * as backupController from "../controller/backupController.js";
import licenseMiddleware from "../middleware/licenseMiddleware.js";

const router = express.Router();

// Reading/exporting your own data stays available even with an expired plan (data portability).
router.get("/export", backupController.exportBackup);
router.get("/snapshots", backupController.listSnapshots);
router.get("/snapshots/:id/download", backupController.download);

// Raw body (gzip or JSON) with a dedicated size limit; the global JSON parser skips this route.
router.post(
  "/snapshots",
  licenseMiddleware,
  express.raw({ type: () => true, limit: config.backupUploadLimit }),
  backupController.uploadSnapshot
);
router.patch("/snapshots/:id/pin", licenseMiddleware, backupController.pin);
router.post("/snapshots/:id/restore", licenseMiddleware, backupController.restore);
router.delete("/snapshots/:id", licenseMiddleware, backupController.remove);

export default router;
