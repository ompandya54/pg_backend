import crypto from "crypto";
import { v2 as cloudinary } from "cloudinary";
import config from "../config/index.js";

/**
 * Cloudinary storage (replaces AWS S3).
 * - Images (product photos, logos): public, delivered from Cloudinary's CDN.
 * - Backup files: `raw` resources with type `private` — never publicly reachable;
 *   read back through a short-lived signed download URL.
 * When Cloudinary is not configured, callers fall back to local disk.
 */
const c = config.cloudinary;

export const isCloudinaryConfigured = () => Boolean(c.cloudName && c.apiKey && c.apiSecret);

if (isCloudinaryConfigured()) {
  cloudinary.config({
    cloud_name: c.cloudName,
    api_key: c.apiKey,
    api_secret: c.apiSecret,
    secure: true,
    ...(c.uploadPrefix ? { upload_prefix: c.uploadPrefix } : {}),
  });
}

/** The SDK rejects with plain objects ({ message, http_code }); normalise to Error. */
function toError(err, fallback) {
  if (err instanceof Error) return err;
  const e = new Error(err?.message || fallback);
  e.httpCode = err?.http_code;
  return e;
}

function uploadBuffer(buffer, options) {
  return new Promise((resolve, reject) => {
    const stream = cloudinary.uploader.upload_stream(options, (err, result) =>
      err ? reject(toError(err, "Cloudinary upload failed")) : resolve(result)
    );
    stream.end(buffer);
  });
}

const randomName = () => `${Date.now()}-${crypto.randomBytes(5).toString("hex")}`;

/* ------------------------------- images ------------------------------- */

/** Uploads an already-validated image buffer into `<CLOUDINARY_FOLDER>/<folder>`. */
export async function uploadImage(buffer, folder) {
  const res = await uploadBuffer(buffer, {
    resource_type: "image",
    folder: `${c.folder}/${folder}`,
    public_id: randomName(),
    overwrite: false,
  });
  return { url: res.secure_url, publicId: res.public_id, bytes: res.bytes ?? buffer.length };
}

export async function deleteImage(publicId) {
  try {
    await cloudinary.uploader.destroy(publicId, { resource_type: "image", invalidate: true });
  } catch (err) {
    throw toError(err, "Cloudinary delete failed");
  }
}

/* --------------------------- private raw files --------------------------- */

/** Stores a private file (backups). `key` becomes the public_id under the root folder. */
export async function putPrivateFile(key, buffer) {
  const res = await uploadBuffer(buffer, {
    resource_type: "raw",
    type: "private",
    public_id: `${c.folder}/${key}`,
    overwrite: true,
  });
  return res.public_id;
}

/** Downloads a private file through a signed URL that expires in 5 minutes. */
export async function getPrivateFile(publicId) {
  const url = cloudinary.utils.private_download_url(publicId, undefined, {
    resource_type: "raw",
    type: "private",
    expires_at: Math.floor(Date.now() / 1000) + 300,
  });
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Cloudinary download failed (HTTP ${res.status})`);
  return Buffer.from(await res.arrayBuffer());
}

export async function deletePrivateFile(publicId) {
  let res;
  try {
    res = await cloudinary.uploader.destroy(publicId, { resource_type: "raw", type: "private", invalidate: true });
  } catch (err) {
    throw toError(err, "Cloudinary delete failed");
  }
  if (res?.result && res.result !== "ok" && res.result !== "not found") {
    throw new Error(`Cloudinary delete failed: ${res.result}`);
  }
}
