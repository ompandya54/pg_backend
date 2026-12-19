import express from "express";
import * as khataController from "../controller/khataController.js";

const router = express.Router();

router.get("/summary", khataController.summary);
router.get("/entries", khataController.listEntries);
router.post("/entries", khataController.addEntry);
router.put("/entries/:id", khataController.updateEntry);
router.delete("/entries/:id", khataController.deleteEntry);

export default router;
