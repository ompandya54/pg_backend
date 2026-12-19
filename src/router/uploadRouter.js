import express from "express";
import * as uploadController from "../controller/uploadController.js";
import upload, { uploadFolder } from "../middleware/uploadMiddleware.js";

const router = express.Router();

// POST /upload/image?folder=products|logos|uploads  (multipart field: "image")
router.post("/image", uploadFolder, upload.single("image"), uploadController.uploadImage);

export default router;
