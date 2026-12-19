import express from "express";
import * as saleController from "../controller/saleController.js";

const router = express.Router();

router.post("/", saleController.createSale);
router.get("/", saleController.listSales);
// Bulk "clear sales history" — needs ?confirm=true (or body { confirm: true }).
router.delete("/", saleController.clearHistory);
router.get("/:id", saleController.getSale);
router.patch("/:id/payment", saleController.updateSalePayment);
router.delete("/:id", saleController.voidSale);

export default router;
