import express from "express";
import * as customerController from "../controller/customerController.js";

const router = express.Router();
router.get("/", customerController.listCustomers);

export default router;
