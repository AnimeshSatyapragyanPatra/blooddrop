// The payment gateway, as a driver.
//
// Same shape as notify.js: one interface, a driver chosen by environment, and
// a default that needs no account, no keys and no network. That default is a
// demo gateway, so the whole billing flow can be run, demonstrated and tested
// on a fresh clone.
//
// What is faked here is the *provider*, not the *flow*. The parts that make a
// payment integration correct are real:
//
//   - the amount is computed on the server and never read from the request
//     body, so a client cannot choose what it owes;
//   - the order id is the idempotency key, so a replayed callback or a
//     refreshed return page cannot pay twice;
//   - the gateway's report is verified against a signature before anything is
//     marked paid, rather than being believed.
//
// The demo gateway necessarily knows its own signing secret, so its signature
// proves nothing about an attacker — that is in the nature of a stand-in. The
// point is that the verification path exists and is exercised, so moving to a
// real provider changes this file and nothing else.

import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";

export const PAYMENT_PROVIDER = String(process.env.PAYMENT_PROVIDER || "demo").toLowerCase();

const DEMO_SECRET = process.env.PAYMENT_DEMO_SECRET || "blooddrop-demo-gateway-secret";

/** What the demo checkout accepts in place of a card. No real instrument is handled. */
export const DEMO_INSTRUMENTS = {
  "demo-success": { ok: true, label: "Succeeds immediately" },
  "demo-failure": { ok: false, label: "Declined by the issuer", reason: "Declined by the issuer" },
  "demo-insufficient": { ok: false, label: "Insufficient funds", reason: "Insufficient funds" },
};

function signature(orderId, amountPaise) {
  return createHmac("sha256", DEMO_SECRET).update(`${orderId}|${amountPaise}`).digest("hex");
}

function sameSignature(a, b) {
  const left = Buffer.from(String(a || ""), "utf8");
  const right = Buffer.from(String(b || ""), "utf8");
  // Length is compared first because timingSafeEqual throws on a mismatch;
  // the length of a signature is not a secret.
  return left.length === right.length && timingSafeEqual(left, right);
}

const demoGateway = {
  name: "demo",

  /** Open an order with the gateway for an amount the server decided. */
  async createOrder({ amountPaise, purpose, reference }) {
    const orderId = `demo_order_${randomUUID().replace(/-/g, "").slice(0, 20)}`;
    return { orderId, amountPaise, checkout: this.checkoutFor({ orderId, amountPaise, purpose, reference }) };
  },

  /**
   * The checkout payload for an order that already exists, so re-opening a
   * payment page reuses the order instead of growing a second payable one.
   */
  checkoutFor({ orderId, amountPaise, purpose, reference }) {
    return {
      provider: "demo",
      orderId,
      amountPaise,
      purpose,
      reference: reference || null,
      // A real provider would hand the browser a key id and render its own
      // sheet here. The demo hands back the instruments it accepts.
      instruments: Object.entries(DEMO_INSTRUMENTS).map(([token, i]) => ({ token, label: i.label })),
      signature: signature(orderId, amountPaise),
    };
  },

  /**
   * The gateway's verdict on an attempt. A real driver would verify a webhook
   * or a redirect signature here; the demo decides from the chosen instrument
   * so both the success and the failure path can be tested.
   *
   * `verified` and `ok` are separate answers to separate questions, and
   * conflating them is a bug worth naming: "this report did not come from the
   * gateway" is not the same as "the gateway declined the card". The first
   * must leave the payment exactly as it was, still payable — otherwise
   * anyone who can reach the endpoint can kill somebody else's checkout by
   * posting rubbish at it.
   */
  async capture({ orderId, amountPaise, instrument, signature: provided }) {
    if (!sameSignature(provided, signature(orderId, amountPaise))) {
      return {
        ok: false,
        verified: false,
        reason: "This payment result could not be verified, so it was ignored. Nothing has been charged.",
      };
    }
    const choice = DEMO_INSTRUMENTS[String(instrument || "demo-success")];
    if (!choice) return { ok: false, verified: true, reason: "Unknown payment instrument." };
    if (!choice.ok) return { ok: false, verified: true, reason: choice.reason };
    return { ok: true, verified: true, providerPaymentId: `demo_pay_${randomUUID().replace(/-/g, "").slice(0, 20)}` };
  },
};

// A real provider is a seam, not a pretence: it fails loudly rather than
// quietly behaving like the demo and taking nobody's money.
const unimplemented = (name, vars) => ({
  name,
  async createOrder() {
    throw new Error(
      `PAYMENT_PROVIDER=${name} is a seam, not an integration. Implement createOrder/capture in ` +
        `backend/src/lib/payments.js and set ${vars}.`,
    );
  },
  async capture() {
    throw new Error(`PAYMENT_PROVIDER=${name} is not implemented.`);
  },
  checkoutFor() {
    throw new Error(`PAYMENT_PROVIDER=${name} is not implemented.`);
  },
});

const DRIVERS = {
  demo: demoGateway,
  razorpay: unimplemented("razorpay", "RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET"),
  stripe: unimplemented("stripe", "STRIPE_SECRET_KEY"),
};

export function gateway() {
  return DRIVERS[PAYMENT_PROVIDER] || demoGateway;
}

export const isDemoGateway = () => gateway().name === "demo";
