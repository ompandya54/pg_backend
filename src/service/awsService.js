import path from "path";
import { S3Client, PutObjectCommand, GetObjectCommand, DeleteObjectCommand } from "@aws-sdk/client-s3";
import env from "../config/index.js";

function isS3Configured() {
  return Boolean(env.aws.bucket && env.aws.accessKeyId && env.aws.secretAccessKey);
}

const s3Client = isS3Configured()
  ? new S3Client({
      region: env.aws.region,
      credentials: { accessKeyId: env.aws.accessKeyId, secretAccessKey: env.aws.secretAccessKey },
    })
  : null;

const publicPrefix = () => `https://${env.aws.bucket}.s3.${env.aws.region}.amazonaws.com/`;

/** Uploads a multer-style file ({ buffer, mimetype, originalname }) and returns its public URL, or null without S3. */
async function uploadToS3(file, folder = "uploads", ext = null) {
  if (!s3Client) return null;
  const extension = ext || path.extname(file.originalname || "").toLowerCase() || ".png";
  const key = `${folder}/${Date.now()}-${Math.round(Math.random() * 1e9)}${extension}`;
  await s3Client.send(new PutObjectCommand({ Bucket: env.aws.bucket, Key: key, Body: file.buffer, ContentType: file.mimetype }));
  return `${publicPrefix()}${key}`;
}

async function deleteFromS3(fileUrl) {
  if (!s3Client || !fileUrl || !fileUrl.startsWith(publicPrefix())) return;
  await s3Client.send(new DeleteObjectCommand({ Bucket: env.aws.bucket, Key: fileUrl.slice(publicPrefix().length) }));
}

/* Private objects (backups): addressed by key, never public URLs. */

async function putPrivateObject(key, buffer, contentType = "application/gzip") {
  await s3Client.send(new PutObjectCommand({ Bucket: env.aws.bucket, Key: key, Body: buffer, ContentType: contentType }));
  return key;
}

async function getPrivateObject(key) {
  const res = await s3Client.send(new GetObjectCommand({ Bucket: env.aws.bucket, Key: key }));
  return Buffer.from(await res.Body.transformToByteArray());
}

async function deletePrivateObject(key) {
  await s3Client.send(new DeleteObjectCommand({ Bucket: env.aws.bucket, Key: key }));
}

export { isS3Configured, uploadToS3, deleteFromS3, putPrivateObject, getPrivateObject, deletePrivateObject };
