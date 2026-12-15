import { Router } from "express";
import {
  listPlans,
  subscribe,
  cancelSubscription,
  capturePayment,
  payCharge,
} from "../controllers/billingController.js";

const router = Router();
router.get("/plans", listPlans);
router.post("/subscribe", subscribe);
router.post("/subscription/cancel", cancelSubscription);
router.post("/payments/:id/capture", capturePayment);
export default router;

/** Mounted at /api/charges — paying one is billing, not booking. */
export const chargeRouter = Router();
chargeRouter.post("/:id/pay", payCharge);
