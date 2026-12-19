import express from "express";
import * as reportController from "../controller/reportController.js";

const router = express.Router();

router.get("/overview", reportController.overview);
router.get("/trend", reportController.trend);
router.get("/top-items", reportController.topItems);
router.get("/low-stock", reportController.lowStock);

export default router;
