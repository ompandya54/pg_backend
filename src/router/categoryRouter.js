import express from "express";
import * as categoryController from "../controller/categoryController.js";

const router = express.Router();

router.get("/", categoryController.list);
router.post("/", categoryController.upsert);
router.delete("/sub/:categoryName/:name", categoryController.removeSub);
router.delete("/:name", categoryController.remove);

export default router;
