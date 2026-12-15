// Donor credits: a waiver of our own fee, earned by donating.
//
// The whole module rests on one invariant, enforced in redeemAgainstPlatformFee
// below: credit can only ever reduce BloodDrop's service fee. It can never
// touch the facility's processing charge, which is the clinical cost of
// collecting and testing the blood and is owed to the blood bank.
//
// That is what keeps this a discount rather than a payment. Credit has no cash
// value, cannot be withdrawn or transferred, cannot buy blood, and expires.

import { supabase } from "./supabase.js";
import { formatPaise } from "./fees.js";

/** Granted when a facility confirms a donation. */
export const CREDIT_PER_DONATION_PAISE = intEnv("CREDIT_PER_DONATION_PAISE", 20000, 0, 200000);

/** Grants expire, so a balance cannot quietly become a cash-like asset. */
export const CREDIT_VALIDITY_DAYS = intEnv("CREDIT_VALIDITY_DAYS", 365, 1, 3650);

function intEnv(name, fallback, min, max) {
  const n = Number(process.env[name]);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(Math.max(Math.round(n), min), max);
}

/**
 * Spendable balance: grants that have not expired, less everything redeemed.
 *
 * Derived from the ledger rather than stored, so there is no balance column to
 * drift out of step with the rows that explain it.
 */
export async function balancePaise(userId) {
  const { data, error } = await supabase
    .from("donor_credits")
    .select("delta_paise, expires_at")
    .eq("user_id", userId);

  if (error || !data) return 0;

  const now = Date.now();
  const total = data.reduce((sum, row) => {
    // An expired grant is worth nothing; a redemption always counts.
    if (row.delta_paise > 0 && row.expires_at && new Date(row.expires_at).getTime() < now) return sum;
    return sum + row.delta_paise;
  }, 0);

  return Math.max(0, total);
}

/** Credit a confirmed donation. The unique index makes a second grant a no-op. */
export async function grantForDonation({ userId, appointmentId }) {
  if (CREDIT_PER_DONATION_PAISE <= 0) return { granted: 0 };

  const expires = new Date(Date.now() + CREDIT_VALIDITY_DAYS * 86400000).toISOString();
  const { error } = await supabase.from("donor_credits").insert({
    user_id: userId,
    delta_paise: CREDIT_PER_DONATION_PAISE,
    reason: "donation_confirmed",
    appointment_id: appointmentId,
    expires_at: expires,
  });

  // 23505 means this donation was already credited — correct, not an error.
  if (error && error.code !== "23505") {
    console.error(`[blooddrop] credit grant failed for ${userId}:`, error.message);
    return { granted: 0 };
  }
  return { granted: error ? 0 : CREDIT_PER_DONATION_PAISE, expiresAt: expires };
}

/**
 * Spend credit, up to a ceiling.
 *
 * The ceiling is the whole safety property of this module, so it is a
 * required argument rather than something a caller may omit: every caller has
 * to name the BloodDrop-owned amount it is reducing. Nothing here can see a
 * facility's processing charge, let alone reduce one.
 */
async function redeem({ userId, ceilingPaise, reason, chargeId = null, subscriptionId = null }) {
  const ceiling = Math.max(0, Math.round(Number(ceilingPaise) || 0));
  if (ceiling === 0) return { applied: 0 };

  const available = await balancePaise(userId);
  const applied = Math.min(available, ceiling);
  if (applied <= 0) return { applied: 0 };

  const { error } = await supabase.from("donor_credits").insert({
    user_id: userId,
    delta_paise: -applied,
    reason,
    charge_id: chargeId,
    subscription_id: subscriptionId,
  });

  if (error) {
    console.error(`[blooddrop] credit redemption failed for ${userId}:`, error.message);
    return { applied: 0 };
  }
  return { applied };
}

/**
 * Set a user's credit against the platform fee of one charge.
 *
 * `platformFeePaise` is the ceiling, deliberately: passing the total here
 * would let credit pay a blood bank, which is the thing this must never do.
 */
export async function redeemAgainstPlatformFee({ userId, platformFeePaise, chargeId }) {
  return redeem({
    userId,
    ceilingPaise: platformFeePaise,
    reason: "redeemed_against_platform_fee",
    chargeId: chargeId || null,
  });
}

/**
 * Set a user's credit against a subscription.
 *
 * A subscription is payment for the BloodDrop service and nothing else, so it
 * is as legitimate a target for credit as our per-booking fee: in both cases
 * the donor is getting our product cheaper, not being paid for their blood.
 */
export async function redeemAgainstSubscription({ userId, pricePaise, subscriptionId }) {
  return redeem({
    userId,
    ceilingPaise: pricePaise,
    reason: "redeemed_against_subscription",
    subscriptionId: subscriptionId || null,
  });
}

/** Put credit back when a payment it was applied to never completed. */
export async function refund({ userId, amountPaise, subscriptionId = null, chargeId = null }) {
  const amount = Math.max(0, Math.round(Number(amountPaise) || 0));
  if (amount === 0) return { refunded: 0 };

  const { error } = await supabase.from("donor_credits").insert({
    user_id: userId,
    delta_paise: amount,
    reason: "adjustment",
    charge_id: chargeId,
    subscription_id: subscriptionId,
    // A refund restores spending power that was already earned; it does not
    // mint a fresh grant, so it carries no new expiry.
    expires_at: null,
  });

  if (error) {
    console.error(`[blooddrop] credit refund failed for ${userId}:`, error.message);
    return { refunded: 0 };
  }
  return { refunded: amount };
}

/** The ledger as a user sees it, newest first. */
export async function statement(userId, limit = 20) {
  const { data } = await supabase
    .from("donor_credits")
    .select("*")
    .eq("user_id", userId)
    .order("created_at", { ascending: false })
    .limit(limit);

  const LABEL = {
    donation_confirmed: "Donation confirmed",
    redeemed_against_platform_fee: "Used against a BloodDrop service fee",
    redeemed_against_subscription: "Used against a BloodDrop subscription",
    expired: "Credit expired",
    adjustment: "Adjustment",
  };

  return (data || []).map((row) => ({
    id: row.id,
    amount: formatPaise(Math.abs(row.delta_paise)),
    amountPaise: row.delta_paise,
    direction: row.delta_paise > 0 ? "earned" : "used",
    label: LABEL[row.reason] || row.reason,
    expiresAt: row.expires_at,
    at: row.created_at,
  }));
}

/** What the client is told about a balance. */
export async function balanceView(userId) {
  const paise = await balancePaise(userId);
  return {
    balancePaise: paise,
    balance: formatPaise(paise),
    perDonation: formatPaise(CREDIT_PER_DONATION_PAISE),
    validityDays: CREDIT_VALIDITY_DAYS,
    note:
      "Earned by donating, and set against BloodDrop's service fee or subscription. " +
      "Credit has no cash value, cannot be transferred or withdrawn, and never reduces the " +
      "blood bank's own charge.",
  };
}
