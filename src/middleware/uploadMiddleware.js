import multer from "multer";
import { AppError } from "../utils/commonFun.js";

export const UPLOAD_FOLDERS = ["products", "logos", "uploads"];
const ALLOWED_MIME = ["image/png", "image/jpeg", "image/jpg", "image/webp", "image/gif"];

/** Whitelists `?folder=products|logos|uploads` (default "uploads"). Runs before multer. */
export function uploadFolder(req, _res, next) {
  const folder = String(req.query.folder || req.get("x-upload-folder") || "uploads").toLowerCase();
  if (!UPLOAD_FOLDERS.includes(folder)) {
    return next(new AppError(400, "INVALID_FOLDER", `folder must be one of: ${UPLOAD_FOLDERS.join(", ")}`));
  }
  req.uploadFolder = folder;
  return next();
}

// Memory storage for both Cloudinary and local disk so magic bytes can be verified before anything is written.
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024, files: 1 },
  fileFilter(_req, file, cb) {
    if (!ALLOWED_MIME.includes(file.mimetype)) {
      return cb(new AppError(400, "INVALID_FILE", "Only PNG, JPG, WEBP or GIF images are allowed"));
    }
    return cb(null, true);
  },
});

export default upload;
