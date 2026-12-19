import fs from "fs/promises";
import path from "path";
import crypto from "crypto";
import config from "../config/index.js";
import { AppError } from "../utils/commonFun.js";
import { sniffImage } from "../utils/validate.js";
import logger from "../utils/logger.js";
import { isCloudinaryConfigured, uploadImage } from "./cloudinaryService.js";

/** Stores an uploaded image in Cloudinary (if configured) or /public/uploads/<folder>. */
export async function storeImage(file, folder = "uploads") {
  if (!file?.buffer?.length) throw new AppError(400, "MISSING_FILE", "No image file uploaded (field name: image)");
  const kind = sniffImage(file.buffer);
  if (!kind) throw new AppError(400, "INVALID_FILE", "File content is not a valid PNG, JPG, WEBP or GIF image");

  if (isCloudinaryConfigured()) {
    try {
      const up = await uploadImage(file.buffer, folder);
      return { path: up.url, storage: "cloudinary", publicId: up.publicId, folder, sizeBytes: file.size };
    } catch (err) {
      logger.error("Cloudinary image upload failed", err.message);
      throw new AppError(502, "UPLOAD_FAILED", "Image upload to cloud storage failed. Please try again.");
    }
  }

  const name = `${Date.now()}-${crypto.randomBytes(5).toString("hex")}${kind.ext}`;
  const dir = path.join(config.uploadDir, folder);
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, name), file.buffer);
  return { path: `/uploads/${folder}/${name}`, storage: "local", folder, sizeBytes: file.size };
}
