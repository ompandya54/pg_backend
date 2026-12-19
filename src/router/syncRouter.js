import express from "express";
import * as syncController from "../controller/syncController.js";

const router = express.Router();

router.post("/push", syncController.push);
router.get("/pull", syncController.pull);

export default router;
