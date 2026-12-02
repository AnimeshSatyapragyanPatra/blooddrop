import { useEffect, useState } from "react";
import { api } from "../services/api.js";
import { useAuth } from "../context/AuthContext.jsx";
import { formatDateTime } from "../lib/format.js";

/**
 * What a donor has earned by donating.
 *
 * Worth being exact about what this is, because the wording is the feature:
 * it is a waiver of BloodDrop's own service fee, not money and not a way to
 * buy blood. The blood bank's charge is never reduced by it.
 */
export default function CreditBalance() {
  const { token } = useAuth();
  const [data, setData] = useState(null);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    let alive = true;
    api("/api/me/credits", { token })
      .then((d) => alive && setData(d))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [token]);

  if (!data) return null;

  const earned = data.balancePaise > 0;

  return (
    <div className="card p-5">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h2 className="text-sm font-semibold uppercase tracking-wide text-stone-500 dark:text-stone-400">
            BloodDrop credit
          </h2>
          <p className="mt-1 text-3xl font-bold tabular-nums text-blood-700 dark:text-blood-300">
            {data.balance}
          </p>
          <p className="mt-1 text-sm text-stone-600 dark:text-stone-300">
            {earned
              ? "Goes against our service fee if you ever need to raise a request yourself."
              : `Earn ${data.perDonation} each time a blood bank confirms a donation.`}
          </p>
        </div>

        {data.entries.length > 0 && (
          <button
            type="button"
            onClick={() => setOpen((o) => !o)}
            className="text-xs font-semibold text-blood-700 dark:text-blood-300 hover:underline"
          >
            {open ? "Hide history" : `History (${data.entries.length})`}
          </button>
        )}
      </div>

      {open && (
        <ul className="mt-4 divide-y divide-stone-200/70 dark:divide-stone-700/60">
          {data.entries.map((e) => (
            <li key={e.id} className="flex items-baseline justify-between gap-3 py-2">
              <span className="min-w-0">
                <span className="block truncate text-sm text-stone-700 dark:text-stone-200">{e.label}</span>
                <span className="block text-xs text-stone-400 dark:text-stone-500">{formatDateTime(e.at)}</span>
              </span>
              <span
                className={`shrink-0 text-sm font-semibold tabular-nums ${
                  e.direction === "earned"
                    ? "text-emerald-700 dark:text-emerald-400"
                    : "text-stone-500 dark:text-stone-400"
                }`}
              >
                {e.direction === "earned" ? "+" : "−"}
                {e.amount}
              </span>
            </li>
          ))}
        </ul>
      )}

      <p className="hint mt-3">{data.note}</p>
    </div>
  );
}
