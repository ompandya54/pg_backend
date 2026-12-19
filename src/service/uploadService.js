import fs from "fs/promises";
import path from "path";
import crypto from "crypto";
import config from "../config/index.js";
import { AppError } from "../utils/commonFun.js";
import { sniffImage } from "../utils/validate.js";
import { uploadToS3 } from "./awsService.js";

/** Stores an uploaded image in S3 (if configured) or /public/uploads/<folder>. */
export async function storeImage(file, folder = "uploads") {
  if (!file?.buffer?.length) throw new AppError(400, "MISSING_FILE", "No image file uploaded (field name: image)");
  const kind = sniffImage(file.buffer);
  if (!kind) throw new AppError(400, "INVALID_FILE", "File content is not a valid PNG, JPG, WEBP or GIF image");

  const s3Url = await uploadToS3({ ...file, mimetype: kind.mime }, folder, kind.ext);
  if (s3Url) return { path: s3Url, storage: "s3", folder, sizeBytes: file.size };

  const name = `${Date.now()}-${crypto.randomBytes(5).toString("hex")}${kind.ext}`;
  const dir = path.join(config.uploadDir, folder);
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, name), file.buffer);
  return { path: `/uploads/${folder}/${name}`, storage: "local", folder, sizeBytes: file.size };
}
