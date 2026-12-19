import express from "express";
import * as heldOrderController from "../controller/heldOrderController.js";

const router = express.Router();

router.get("/", heldOrderController.list);
router.get("/:id", heldOrderController.get);
router.post("/", heldOrderController.save);
router.delete("/:id", heldOrderController.remove);

export default router;
