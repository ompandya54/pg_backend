import express from "express";
import mongoose from "mongoose";
import authMiddleware from "../middleware/authMiddleware.js";
import licenseMiddleware from "../middleware/licenseMiddleware.js";
import authRouter from "./authRouter.js";
import configRouter from "./configRouter.js";
import licenseRouter from "./licenseRouter.js";
import paymentRouter from "./paymentRouter.js";
import adminRouter from "./adminRouter.js";
import shopRouter from "./shopRouter.js";
import categoryRouter from "./categoryRouter.js";
import productRouter from "./productRouter.js";
import saleRouter from "./saleRouter.js";
import khataRouter from "./khataRouter.js";
import customerRouter from "./customerRouter.js";
import tableRouter from "./tableRouter.js";
import heldOrderRouter from "./heldOrderRouter.js";
import backupRouter from "./backupRouter.js";
import syncRouter from "./syncRouter.js";
import reportRouter from "./reportRouter.js";
import uploadRouter from "./uploadRouter.js";
import aggregatorRouter from "./aggregatorRouter.js";

const router = express.Router();

router.get("/health", (_req, res) => {
  const db = mongoose.connection.readyState === 1 ? "up" : "down";
  res.status(db === "up" ? 200 : 503).json({
    success: db === "up",
    message: "Printigo API is healthy",
    data: { db, uptime: Math.round(process.uptime()), serverTime: new Date().toISOString() },
  });
});

// Never license-gated
router.use("/auth", authRouter);
router.use("/config", configRouter);
router.use("/license", licenseRouter);
router.use("/payments", paymentRouter);
router.use("/admin", adminRouter);
router.use("/aggregator", aggregatorRouter); // webhook public, POS routes gated inside

// POS routes: auth + active license
const pos = [authMiddleware, licenseMiddleware];
router.use("/shop", pos, shopRouter);
router.use("/categories", pos, categoryRouter);
router.use("/products", pos, productRouter);
router.use("/sales", pos, saleRouter);
router.use("/khata", pos, khataRouter);
router.use("/customers", pos, customerRouter);
router.use("/tables", pos, tableRouter);
router.use("/held-orders", pos, heldOrderRouter);
router.use("/sync", pos, syncRouter);
router.use("/reports", pos, reportRouter);
router.use("/upload", pos, uploadRouter);
router.use("/backup", authMiddleware, backupRouter); // license gate applied per-route inside

export default router;
