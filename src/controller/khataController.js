import { asyncHandler, sendSuccess } from "../utils/commonFun.js";
import * as khataService from "../service/khataService.js";

const summary = asyncHandler(async (req, res) => sendSuccess(res, await khataService.getSummary(req.shopId, req.query)));
const listEntries = asyncHandler(async (req, res) => sendSuccess(res, await khataService.listEntries(req.shopId, req.query)));
const addEntry = asyncHandler(async (req, res) => sendSuccess(res, await khataService.addEntry(req.shopId, req.body), "Entry saved", 201));
const updateEntry = asyncHandler(async (req, res) => sendSuccess(res, await khataService.updateEntry(req.shopId, req.params.id, req.body), "Entry updated"));
const deleteEntry = asyncHandler(async (req, res) => sendSuccess(res, await khataService.deleteEntry(req.shopId, req.params.id), "Entry deleted"));

export { summary, listEntries, addEntry, updateEntry, deleteEntry };
