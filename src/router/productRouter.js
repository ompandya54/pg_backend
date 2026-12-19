import express from "express";
import * as productController from "../controller/productController.js";

const router = express.Router();

router.get("/", productController.listProducts);
router.get("/categories", productController.listCategories); // legacy: distinct product categories
router.get("/lookup", productController.findProductByCode);
router.post("/upsert", productController.upsertProduct);
router.post("/batch-upsert", productController.batchUpsert);
router.post("/delete", productController.deleteProducts);
router.post("/active", productController.setProductsActive);
router.post("/stock/adjust", productController.adjustStock);
router.get("/:productId/movements", productController.listStockMovements);
router.get("/:id", productController.getProduct);

export default router;
