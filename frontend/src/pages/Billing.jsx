import { useCallback, useEffect, useState } from "react";
import { api } from "../services/api.js";
import { useAuth } from "../context/AuthContext.jsx";
import { ErrorBanner, Notice, PageHeader, Spinner } from "../components/ui.jsx";
import { formatDateTime } from "../lib/format.js";

/**
 * Billing: what you owe, and the plan you are on.
 *
 * The checkout is the demo gateway, and the page says so rather than
 * pretending otherwise — including letting you choose to fail, because a
 * payment screen that can only succeed has not been tested.
 */
export default function Billing() {
  const { token } = useAuth();
  const [data, setData] = useState(null);
  const [charges, setCharges] = useState([]);
  const [payments, setPayments] = useState([]);
  const [checkout, setCheckout] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(null);

  const load = useCallback(async () => {
    const [plans, owed, paid] = await Promise.all([
      api("/api/billing/plans", { token }),
      api("/api/me/charges", { token }),
      api("/api/me/payments", { token }),
    ]);
    setData(plans);
    setCharges(owed.charges);
    setPayments(paid.payments);
  }, [token]);

  useEffect(() => {
    load().catch(setError);
  }, [load]);

  async function startSubscription(code) {
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      const started = await api("/api/billing/subscribe", { method: "POST", token, body: { planCode: code } });
      setCheckout({ ...started.checkout, paymentId: started.payment.id, label: started.plan.name });
    } catch (err) {
      setError(err);
      // A checkout already open comes back on the error; offer to finish it.
      if (err.data?.checkout) {
        setCheckout({
          ...err.data.checkout,
          paymentId: err.data.payment.id,
          label: "the subscription you started earlier",
        });
      }
    } finally {
      setBusy(false);
    }
  }

  async function startChargePayment(charge) {
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      const opened = await api(`/api/charges/${charge.id}/pay`, { method: "POST", token });
      setCheckout({ ...opened.checkout, paymentId: opened.payment.id, label: `collection charge ${charge.total}` });
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  async function pay(instrument) {
    setBusy(true);
    setError(null);
    try {
      const result = await api(`/api/billing/payments/${checkout.paymentId}/capture`, {
        method: "POST",
        token,
        body: { instrument, signature: checkout.signature },
      });
      setCheckout(null);
      setDone(result.subscription ? `${result.subscription.planName} is active.` : "Payment received. Thank you.");
      await load();
    } catch (err) {
      setError(err);
      // A decline (402) ends that order: the row is 'failed' and cannot be
      // captured again, so the checkout goes away and the plan can be chosen
      // afresh. A report we could not verify (400) changes nothing, so the
      // checkout stays open and payable.
      if (err.status !== 400) setCheckout(null);
      await load();
    } finally {
      setBusy(false);
    }
  }

  async function cancel() {
    setBusy(true);
    try {
      await api("/api/billing/subscription/cancel", { method: "POST", token });
      await load();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  if (!data) return <Spinner label="Loading billing" />;

  const outstanding = charges.filter((c) => c.status === "pending");

  return (
    <div className="mx-auto max-w-4xl">
      <PageHeader
        title="Billing"
        subtitle="What you owe for collections, and the plan that sets our service fee."
      />

      <ErrorBanner error={error} onDismiss={() => setError(null)} />
      {done && <Notice tone="good">{done}</Notice>}

      {data.gateway.demo && (
        <Notice tone="warn">
          <strong>Demo gateway.</strong> {data.gateway.note} No card details are collected anywhere in this
          build, and no real money moves.
        </Notice>
      )}

      {/* ---- current plan ---------------------------------------------- */}
      <div className="card mb-6 p-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h2 className="text-sm font-semibold uppercase tracking-wide text-stone-500 dark:text-stone-400">
              Current plan
            </h2>
            <p className="mt-1 text-2xl font-bold text-blood-700 dark:text-blood-300">
              {data.subscription.planName}
            </p>
            <p className="mt-1 text-sm text-stone-600 dark:text-stone-300">{data.subscription.note}</p>
            {data.subscription.renewsOn && (
              <p className="hint mt-1">Renews {formatDateTime(data.subscription.renewsOn)}</p>
            )}
          </div>
          {data.subscription.active && (
            <button type="button" className="btn-ghost" onClick={cancel} disabled={busy}>
              Cancel plan
            </button>
          )}
        </div>
        <p className="hint mt-3">
          Credit balance {data.creditBalance} — earned by donating, spendable on our fee or a plan, never on the
          blood bank's charge.
        </p>
      </div>

      {/* ---- outstanding charges ---------------------------------------- */}
      <h2 className="mb-2 text-sm font-semibold uppercase tracking-wide text-stone-500 dark:text-stone-400">
        Outstanding charges
      </h2>
      {outstanding.length === 0 ? (
        <p className="hint mb-6">Nothing outstanding.</p>
      ) : (
        <ul className="mb-6 space-y-3">
          {outstanding.map((c) => (
            <li key={c.id} className="card flex flex-wrap items-center justify-between gap-3 p-4">
              <div>
                <p className="text-sm font-semibold text-stone-800 dark:text-stone-100">
                  {c.total} · {c.units} unit{c.units === 1 ? "" : "s"}
                </p>
                <p className="hint">
                  Blood bank {c.processingFee} + BloodDrop {c.platformFee}
                  {c.creditAppliedPaise > 0 ? ` − credit ${c.creditApplied}` : ""}
                </p>
              </div>
              <button type="button" className="btn-primary" disabled={busy} onClick={() => startChargePayment(c)}>
                Pay {c.total}
              </button>
            </li>
          ))}
        </ul>
      )}

      {/* ---- plans ------------------------------------------------------ */}
      <h2 className="mb-2 text-sm font-semibold uppercase tracking-wide text-stone-500 dark:text-stone-400">
        Plans
      </h2>
      <div className="mb-6 grid gap-3 sm:grid-cols-3">
        {data.plans.map((p) => (
          <div
            key={p.code}
            className={`card p-4 ${p.current ? "ring-2 ring-blood-600/60" : ""}`}
          >
            <p className="text-sm font-semibold text-stone-800 dark:text-stone-100">{p.name}</p>
            <p className="mt-1 text-xl font-bold tabular-nums text-blood-700 dark:text-blood-300">
              {p.pricePaise === 0 ? "Free" : p.price}
              {p.periodDays > 0 && <span className="text-xs font-normal text-stone-500"> /{p.periodDays} days</span>}
            </p>
            <p className="hint mt-1">{p.blurb}</p>
            <p className="hint mt-1">Service fee {p.platformFeePercent}%</p>
            {p.current ? (
              <p className="mt-3 text-xs font-semibold text-emerald-700 dark:text-emerald-400">Current plan</p>
            ) : (
              p.pricePaise > 0 && (
                <button
                  type="button"
                  className="btn-secondary mt-3 w-full"
                  disabled={busy}
                  onClick={() => startSubscription(p.code)}
                >
                  Choose {p.name}
                </button>
              )
            )}
          </div>
        ))}
      </div>
      <p className="hint mb-6">{data.note}</p>

      {/* ---- the demo checkout ------------------------------------------ */}
      {checkout && (
        <div className="card mb-6 border-2 border-blood-600/40 p-5">
          <h2 className="text-sm font-semibold uppercase tracking-wide text-stone-500 dark:text-stone-400">
            Demo checkout
          </h2>
          <p className="mt-1 text-lg font-bold tabular-nums text-stone-800 dark:text-stone-100">
            ₹{(checkout.amountPaise / 100).toLocaleString("en-IN", { minimumFractionDigits: 2 })} for {checkout.label}
          </p>
          <p className="hint mt-1">
            Order {checkout.orderId}. Pick what the gateway should do — the failure paths are here on purpose.
          </p>
          <div className="mt-3 flex flex-wrap gap-2">
            {checkout.instruments.map((i) => (
              <button
                key={i.token}
                type="button"
                disabled={busy}
                className={i.token === "demo-success" ? "btn-primary" : "btn-ghost"}
                onClick={() => pay(i.token)}
              >
                {i.label}
              </button>
            ))}
            <button type="button" className="btn-ghost" disabled={busy} onClick={() => setCheckout(null)}>
              Abandon
            </button>
          </div>
        </div>
      )}

      {/* ---- history ----------------------------------------------------- */}
      {payments.length > 0 && (
        <>
          <h2 className="mb-2 text-sm font-semibold uppercase tracking-wide text-stone-500 dark:text-stone-400">
            Payment history
          </h2>
          <ul className="divide-y divide-stone-200/70 dark:divide-stone-700/60">
            {payments.map((pmt) => (
              <li key={pmt.id} className="flex items-baseline justify-between gap-3 py-2">
                <span className="min-w-0">
                  <span className="block truncate text-sm text-stone-700 dark:text-stone-200">
                    {pmt.purpose === "subscription" ? "Subscription" : "Collection charge"}
                    {pmt.creditAppliedPaise > 0 ? ` (credit ${pmt.creditApplied})` : ""}
                  </span>
                  <span className="block text-xs text-stone-400 dark:text-stone-500">
                    {formatDateTime(pmt.at)} · {pmt.orderId}
                    {pmt.failureReason ? ` · ${pmt.failureReason}` : ""}
                  </span>
                </span>
                <span
                  className={`shrink-0 text-sm font-semibold tabular-nums ${
                    pmt.status === "paid"
                      ? "text-emerald-700 dark:text-emerald-400"
                      : "text-stone-500 dark:text-stone-400"
                  }`}
                >
                  {pmt.amount}
                </span>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
