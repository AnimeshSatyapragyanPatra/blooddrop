// The subscription catalogue.
//
// Plans live in code rather than in a table: they change by deployment, not
// by user action, and a table would need an admin screen to be worth having.
// What matters is that the fields are copied onto the subscription row at
// purchase and frozen there, so re-pricing a plan never rewrites what an
// existing subscriber bought.
//
// What a subscription buys is the BloodDrop service — a lower per-booking
// service fee. It does not buy blood, it does not reserve units, and it gives
// no priority in matching: a subscriber's request is ranked by the same
// distance and eligibility rules as anyone else's. Paying for priority access
// to a scarce clinical resource is not a product we are willing to sell.

import { PLATFORM_FEE_BPS } from "./fees.js";

export const PLANS = [
  {
    code: "payg",
    name: "Pay as you go",
    pricePaise: 0,
    platformFeeBps: PLATFORM_FEE_BPS,
    periodDays: 0,
    blurb: "No subscription. Our service fee is charged on each booking.",
  },
  {
    code: "care",
    name: "Care",
    pricePaise: 99900, // ₹999 a month
    platformFeeBps: 250,
    periodDays: 30,
    blurb: "For a small hospital or clinic. Halves our service fee on every booking.",
  },
  {
    code: "institution",
    name: "Institution",
    pricePaise: 499900, // ₹4,999 a month
    platformFeeBps: 0,
    periodDays: 30,
    blurb: "For a blood bank or a large hospital. No per-booking service fee at all.",
  },
];

export function planByCode(code) {
  return PLANS.find((p) => p.code === String(code || "").trim()) || null;
}

/** A plan that can actually be bought — the free tier is the absence of one. */
export function purchasablePlan(code) {
  const plan = planByCode(code);
  if (!plan || plan.pricePaise <= 0 || plan.periodDays <= 0) return null;
  return plan;
}
