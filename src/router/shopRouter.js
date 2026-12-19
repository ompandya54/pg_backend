import express from "express";
import * as shopController from "../controller/shopController.js";

const router = express.Router();

router.get("/profile", shopController.getProfile);
router.put("/profile", shopController.saveProfile);

export default router;
