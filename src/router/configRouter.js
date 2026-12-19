import express from "express";
import * as configController from "../controller/configController.js";

const router = express.Router();
router.get("/app-control", configController.getAppControl);

export default router;
