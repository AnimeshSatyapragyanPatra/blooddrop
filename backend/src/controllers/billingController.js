// Paying BloodDrop: a collection charge, or a subscription.
//
// Two rules shape every handler here.
//
// 1. The amount is the server's. It is computed from a stored charge or from
//    the plan catalogue, never read from the request body. A client that posts
//    an amount is ignored rather than trusted.
// 2. Paying is idempotent. The gateway's order id is unique in the database
//    and the capture is a conditional update on the row still being 'created',
//    so a replayed callback, a double-click or a refreshed return page cannot
//    collect twice.

import { supabase } from "../lib/supabase.js";
import { formatPaise } from "../lib/fees.js";
import { PLANS, purchasablePlan } from "../lib/plans.js";
import { gateway, isDemoGateway, PAYMENT_PROVIDER } from "../lib/payments.js";
import { balancePaise, redeemAgainstSubscription, refund } from "../lib/credits.js";
import { activeSubscription, subscriptionView } from "../lib/subscriptions.js";
import { notifyInApp } from "../lib/notify.js";

const DAY_MS = 24 * 60 * 60 * 1000;

function paymentView(row) {
  return {
    id: row.id,
    purpose: row.purpose,
    provider: row.provider,
    orderId: row.provider_order_id,
    paymentId: row.provider_payment_id,
    amount: formatPaise(row.amount_paise),
    amountPaise: row.amount_paise,
    creditApplied: formatPaise(row.credit_applied_paise),
    creditAppliedPaise: row.credit_applied_paise,
    status: row.status,
    failureReason: row.failure_reason,
    at: row.created_at,
    paidAt: row.paid_at,
  };
}

/** GET /api/billing/plans */
export async function listPlans(req, res) {
  const [balance, sub] = await Promise.all([balancePaise(req.user.id), activeSubscription(req.user.id)]);
  res.json({
    plans: PLANS.map((p) => ({
      code: p.code,
      name: p.name,
      price: formatPaise(p.pricePaise),
      pricePaise: p.pricePaise,
      platformFeePercent: p.platformFeeBps / 100,
      periodDays: p.periodDays,
      blurb: p.blurb,
      current: sub ? sub.plan_code === p.code : p.code === "payg",
    })),
    creditBalance: formatPaise(balance),
    creditBalancePaise: balance,
    subscription: subscriptionView(sub),
    gateway: {
      provider: PAYMENT_PROVIDER,
      demo: isDemoGateway(),
      note: isDemoGateway()
        ? "No account, no keys and no real money. Choose what the gateway should do at checkout."
        : null,
    },
    note: "A subscription buys the BloodDrop service. It does not buy blood, reserve units, or give priority in matching.",
  });
}

/** GET /api/me/subscription */
export async function mySubscription(req, res) {
  res.json({ subscription: subscriptionView(await activeSubscription(req.user.id)) });
}

/** GET /api/me/payments */
export async function myPayments(req, res) {
  const { data } = await supabase
    .from("payments")
    .select("*")
    .eq("user_id", req.user.id)
    .order("created_at", { ascending: false })
    .limit(25);
  res.json({ payments: (data || []).map(paymentView) });
}

/** GET /api/me/charges — what the caller has been billed, newest first. */
export async function myCharges(req, res) {
  const { data } = await supabase
    .from("charges")
    .select("*")
    .eq("payer_user_id", req.user.id)
    .order("created_at", { ascending: false })
    .limit(25);

  res.json({
    charges: (data || []).map((c) => ({
      id: c.id,
      status: c.status,
      units: c.units,
      processingFee: formatPaise(c.processing_fee_paise),
      processingFeePaise: c.processing_fee_paise,
      platformFee: formatPaise(c.platform_fee_paise),
      platformFeePaise: c.platform_fee_paise,
      creditApplied: formatPaise(c.credit_applied_paise || 0),
      total: formatPaise(c.total_paise),
      totalPaise: c.total_paise,
      settledAt: c.settled_at,
      at: c.created_at,
      note: "The processing fee is the blood bank's. No part of this is paid to a donor.",
    })),
  });
}

/**
 * POST /api/billing/subscribe  { planCode }
 *
 * Opens a subscription in 'pending' and an order with the gateway. Nothing is
 * active until the payment is captured: a subscription that went live on the
 * promise of a payment would be a free subscription for anyone who abandons
 * the checkout.
 */
export async function subscribe(req, res) {
  const plan = purchasablePlan(req.body?.planCode);
  if (!plan) return res.status(400).json({ error: "Choose one of the paid plans" });

  const existing = await activeSubscription(req.user.id);
  if (existing) {
    return res.status(409).json({
      error: `You are already on ${existing.plan_name} until ${new Date(existing.period_end).toLocaleDateString()}.`,
    });
  }

  // A checkout already open is resumed, not duplicated. Without this, two
  // abandoned attempts could both be captured and the second activation would
  // hit the one-active-subscription index after the money had been taken.
  const { data: pending } = await supabase
    .from("payments")
    .select("*")
    .eq("user_id", req.user.id)
    .eq("purpose", "subscription")
    .eq("status", "created")
    .maybeSingle();

  if (pending) {
    return res.status(409).json({
      error: "You already have a subscription checkout open. Finish or cancel that one first.",
      payment: paymentView(pending),
      checkout: gateway().checkoutFor({
        orderId: pending.provider_order_id,
        amountPaise: pending.amount_paise,
        purpose: "subscription",
        reference: pending.subscription_id,
      }),
    });
  }

  const start = new Date();
  const { data: sub, error: subError } = await supabase
    .from("subscriptions")
    .insert({
      user_id: req.user.id,
      plan_code: plan.code,
      plan_name: plan.name,
      // Copied from the catalogue and frozen here: re-pricing the plan later
      // must not change what this subscriber bought.
      price_paise: plan.pricePaise,
      platform_fee_bps: plan.platformFeeBps,
      period_start: start.toISOString(),
      period_end: new Date(start.getTime() + plan.periodDays * DAY_MS).toISOString(),
      status: "pending",
    })
    .select("*")
    .single();

  if (subError) return res.status(500).json({ error: subError.message });

  // Credit comes off first, so the gateway is only ever asked for what is
  // actually payable. It is released again if the payment does not complete.
  const { applied } = await redeemAgainstSubscription({
    userId: req.user.id,
    pricePaise: plan.pricePaise,
    subscriptionId: sub.id,
  });
  const payable = plan.pricePaise - applied;

  const order = await gateway().createOrder({
    amountPaise: payable,
    purpose: "subscription",
    reference: sub.id,
  });

  const { data: payment, error: payError } = await supabase
    .from("payments")
    .insert({
      user_id: req.user.id,
      provider: gateway().name,
      provider_order_id: order.orderId,
      purpose: "subscription",
      subscription_id: sub.id,
      amount_paise: payable,
      credit_applied_paise: applied,
      status: "created",
    })
    .select("*")
    .single();

  if (payError) return res.status(500).json({ error: payError.message });

  res.status(201).json({
    payment: paymentView(payment),
    checkout: order.checkout,
    plan: { code: plan.code, name: plan.name, price: formatPaise(plan.pricePaise) },
    creditApplied: formatPaise(applied),
    payable: formatPaise(payable),
  });
}

/**
 * POST /api/charges/:id/pay
 *
 * Opens an order for a collection charge the caller owes. The amount is the
 * stored total, which already has any credit taken off it at booking.
 */
export async function payCharge(req, res) {
  const { data: charge } = await supabase
    .from("charges")
    .select("*")
    .eq("id", req.params.id)
    .maybeSingle();

  if (!charge) return res.status(404).json({ error: "Charge not found" });
  if (charge.payer_user_id !== req.user.id) {
    return res.status(403).json({ error: "That charge is not yours to pay" });
  }
  if (charge.status !== "pending") {
    return res.status(400).json({ error: `This charge is already ${charge.status}.` });
  }

  const { data: open } = await supabase
    .from("payments")
    .select("*")
    .eq("charge_id", charge.id)
    .eq("status", "created")
    .maybeSingle();

  // Re-opening the checkout must reuse the order, or one charge grows a
  // second payable order every time the page is refreshed.
  if (open) {
    return res.json({
      payment: paymentView(open),
      checkout: gateway().checkoutFor({
        orderId: open.provider_order_id,
        amountPaise: open.amount_paise,
        purpose: "collection_charge",
        reference: charge.id,
      }),
      reused: true,
      note: "An order was already open for this charge.",
    });
  }

  const order = await gateway().createOrder({
    amountPaise: charge.total_paise,
    purpose: "collection_charge",
    reference: charge.id,
  });

  const { data: payment, error } = await supabase
    .from("payments")
    .insert({
      user_id: req.user.id,
      provider: gateway().name,
      provider_order_id: order.orderId,
      purpose: "collection_charge",
      charge_id: charge.id,
      amount_paise: charge.total_paise,
      credit_applied_paise: charge.credit_applied_paise || 0,
      status: "created",
    })
    .select("*")
    .single();

  if (error) return res.status(500).json({ error: error.message });

  res.status(201).json({ payment: paymentView(payment), checkout: order.checkout });
}

/**
 * POST /api/billing/payments/:id/capture  { instrument, signature }
 *
 * What the gateway reports back. With a real provider this is the webhook or
 * the signed redirect; with the demo gateway the browser posts it. Either way
 * the server verifies before it believes, and claims the row conditionally so
 * the same report twice settles once.
 */
export async function capturePayment(req, res) {
  const { data: payment } = await supabase
    .from("payments")
    .select("*")
    .eq("id", req.params.id)
    .maybeSingle();

  if (!payment) return res.status(404).json({ error: "Payment not found" });
  if (payment.user_id !== req.user.id) {
    return res.status(403).json({ error: "That payment is not yours" });
  }
  if (payment.status !== "created") {
    // Not an error: a replayed callback should find the work already done.
    return res.json({ payment: paymentView(payment), alreadySettled: true });
  }

  const verdict = await gateway().capture({
    orderId: payment.provider_order_id,
    amountPaise: payment.amount_paise,
    instrument: req.body?.instrument,
    signature: req.body?.signature,
  });

  // An unverifiable report is discarded, not acted on. The payment stays open
  // so the real gateway (or the user retrying) can still settle it.
  if (!verdict.verified) {
    return res.status(400).json({ error: verdict.reason, payment: paymentView(payment) });
  }

  if (!verdict.ok) {
    const { data: failed } = await supabase
      .from("payments")
      .update({ status: "failed", failure_reason: verdict.reason })
      .eq("id", payment.id)
      .eq("status", "created")
      .select("*");

    // A failed subscription payment must not strand the credit it consumed.
    if (failed?.length && payment.purpose === "subscription") {
      await supabase
        .from("subscriptions")
        .update({ status: "cancelled" })
        .eq("id", payment.subscription_id)
        .eq("status", "pending");
      await refund({
        userId: payment.user_id,
        amountPaise: payment.credit_applied_paise,
        subscriptionId: payment.subscription_id,
      });
    }

    return res.status(402).json({
      error: verdict.reason || "The payment did not go through.",
      payment: paymentView(failed?.[0] || payment),
    });
  }

  // Claim the payment conditionally. Two reports arriving together can only
  // settle it once; the loser matches no rows and is told it is already done.
  const { data: claimed } = await supabase
    .from("payments")
    .update({
      status: "paid",
      provider_payment_id: verdict.providerPaymentId,
      paid_at: new Date().toISOString(),
    })
    .eq("id", payment.id)
    .eq("status", "created")
    .select("*");

  if (!claimed?.length) {
    const { data: current } = await supabase.from("payments").select("*").eq("id", payment.id).maybeSingle();
    return res.json({ payment: paymentView(current), alreadySettled: true });
  }

  const settled = claimed[0];

  if (settled.purpose === "subscription") {
    const { error: activateError } = await supabase
      .from("subscriptions")
      .update({ status: "active" })
      .eq("id", settled.subscription_id)
      .eq("status", "pending");

    // The one-active-subscription index is the backstop here. If it refuses,
    // the money is taken but the plan is not live, which must be said rather
    // than swallowed.
    if (activateError) {
      console.error(`[blooddrop] could not activate ${settled.subscription_id}:`, activateError.message);
      return res.status(409).json({
        error: "The payment went through but the subscription could not be activated. Contact support.",
        payment: paymentView(settled),
      });
    }

    const sub = await activeSubscription(req.user.id);
    await notifyInApp({
      userId: req.user.id,
      type: "status",
      title: `${sub?.plan_name || "Subscription"} is active`,
      body: `Your subscription is active until ${new Date(sub.period_end).toLocaleDateString()}. ${
        sub.platform_fee_bps === 0
          ? "BloodDrop charges no service fee on your bookings."
          : `BloodDrop's service fee is now ${sub.platform_fee_bps / 100}% on your bookings.`
      }`,
    });

    return res.json({ payment: paymentView(settled), subscription: subscriptionView(sub) });
  }

  await supabase
    .from("charges")
    .update({ status: "paid", settled_at: new Date().toISOString() })
    .eq("id", settled.charge_id)
    .eq("status", "pending");

  res.json({ payment: paymentView(settled), charge: { id: settled.charge_id, status: "paid" } });
}

/** POST /api/billing/subscription/cancel */
export async function cancelSubscription(req, res) {
  const sub = await activeSubscription(req.user.id);
  if (!sub) return res.status(404).json({ error: "You have no active subscription" });

  await supabase.from("subscriptions").update({ status: "cancelled" }).eq("id", sub.id).eq("status", "active");

  res.json({
    ok: true,
    subscription: subscriptionView(null),
    // Said plainly rather than buried: this demo does not prorate.
    note: "Cancelled. The remaining days of the period are not refunded in this build.",
  });
}
