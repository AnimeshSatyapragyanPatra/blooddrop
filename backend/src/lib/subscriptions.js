// Who is subscribed, and what that changes.
//
// A subscription changes exactly one thing: the rate of BloodDrop's own
// service fee on that account's bookings. It does not change the facility's
// processing charge, and it does not change matching — a subscriber's request
// reaches donors by the same distance and eligibility rules as anybody's.

import { supabase } from "./supabase.js";
import { PLATFORM_FEE_BPS } from "./fees.js";
import { planByCode } from "./plans.js";

/**
 * The caller's live subscription, or null.
 *
 * Expiry is decided by reading the period, not by a background job that may
 * not have run: a row whose period has passed is treated as expired here and
 * marked so on the way out, so the answer is right even on a cold start.
 */
export async function activeSubscription(userId) {
  const { data } = await supabase
    .from("subscriptions")
    .select("*")
    .eq("user_id", userId)
    .eq("status", "active")
    .maybeSingle();

  if (!data) return null;

  if (new Date(data.period_end).getTime() <= Date.now()) {
    await supabase
      .from("subscriptions")
      .update({ status: "expired" })
      .eq("id", data.id)
      .eq("status", "active");
    return null;
  }

  return data;
}

/** The service-fee rate to quote this account, in basis points. */
export async function feeBpsFor(userId) {
  const sub = await activeSubscription(userId);
  if (!sub) return PLATFORM_FEE_BPS;
  return sub.platform_fee_bps;
}

export function subscriptionView(sub) {
  if (!sub) {
    const payg = planByCode("payg");
    return {
      active: false,
      planCode: payg.code,
      planName: payg.name,
      platformFeeBps: PLATFORM_FEE_BPS,
      platformFeePercent: PLATFORM_FEE_BPS / 100,
      renewsOn: null,
      note: "No subscription. Our service fee is charged on each booking.",
    };
  }
  return {
    active: true,
    id: sub.id,
    planCode: sub.plan_code,
    planName: sub.plan_name,
    platformFeeBps: sub.platform_fee_bps,
    platformFeePercent: sub.platform_fee_bps / 100,
    startedOn: sub.period_start,
    renewsOn: sub.period_end,
    note:
      sub.platform_fee_bps === 0
        ? "No BloodDrop service fee on your bookings while this is active."
        : `BloodDrop's service fee is ${sub.platform_fee_bps / 100}% while this is active.`,
  };
}
