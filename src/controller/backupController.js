import { asyncHandler, sendSuccess } from "../utils/commonFun.js";
import { parseBool } from "../utils/queryHelper.js";
import logger from "../utils/logger.js";
import * as backupService from "../service/backupService.js";

const exportBackup = asyncHandler(async (req, res) => {
  const gzip = parseBool(req.query.gzip);
  const name = backupService.backupFileName();
  res.status(200);
  res.set("Cache-Control", "no-store");
  if (gzip) {
    res.set("Content-Type", "application/gzip");
    res.set("Content-Disposition", `attachment; filename="${name}"`);
  } else {
    res.set("Content-Type", "application/json; charset=utf-8");
    res.set("Content-Disposition", `attachment; filename="${name.replace(".printigobackup", ".json")}"`);
  }
  try {
    await backupService.streamBackup(req.shopId, res, { gzip });
  } catch (err) {
    // Headers are already sent: abort the stream so the client sees a broken download, not a bad file.
    logger.error("Backup export failed", err.message);
    res.destroy(err);
  }
});

const uploadSnapshot = asyncHandler(async (req, res) => {
  const result = await backupService.uploadSnapshot(req.shopId, req.body, req.query);
  return sendSuccess(res, result, result.skipped ? "Backup unchanged — skipped" : "Backup stored", result.skipped ? 200 : 201);
});
const listSnapshots = asyncHandler(async (req, res) => sendSuccess(res, await backupService.listSnapshots(req.shopId, req.query)));
const pin = asyncHandler(async (req, res) => sendSuccess(res, await backupService.setPinned(req.shopId, req.params.id, req.body), "Snapshot updated"));
const restore = asyncHandler(async (req, res) => sendSuccess(res, await backupService.restoreSnapshot(req.shopId, req.params.id), "Backup restored"));
const remove = asyncHandler(async (req, res) => sendSuccess(res, await backupService.deleteSnapshot(req.shopId, req.params.id), "Snapshot deleted"));

const download = asyncHandler(async (req, res) => {
  const file = await backupService.getSnapshotFile(req.shopId, req.params.id, { format: req.query.format });
  res.set({
    "Content-Type": file.contentType,
    "Content-Disposition": `attachment; filename="${file.fileName}"`,
    "Content-Length": String(file.buffer.length),
    "Cache-Control": "no-store",
  });
  return res.status(200).end(file.buffer);
});

export { exportBackup, uploadSnapshot, listSnapshots, download, pin, restore, remove };
