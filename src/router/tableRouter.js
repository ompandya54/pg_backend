import express from "express";
import * as tableController from "../controller/tableController.js";

const router = express.Router();

router.get("/", tableController.list);
router.post("/seed-defaults", tableController.seedDefaults);
router.post("/merge", tableController.merge);
router.post("/", tableController.create);
router.get("/:id", tableController.get);
router.put("/:id", tableController.update);
router.delete("/:id", tableController.remove);
router.post("/:id/kot", tableController.kot);
router.post("/:id/settle", tableController.settle);

export default router;
