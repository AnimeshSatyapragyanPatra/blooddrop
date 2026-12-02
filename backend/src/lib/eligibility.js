// Donation eligibility: the standard minimum gap between whole-blood donations.
// Configurable so a deployment can follow its own national guideline
// (India/WHO use 90 days for men and women alike for whole blood).

export const MIN_DONATION_GAP_DAYS = Number(process.env.DONATION_GAP_DAYS || 90);

const DAY_MS = 24 * 60 * 60 * 1000;

function startOfDay(date) {
  const d = new Date(date);
  d.setHours(0, 0, 0, 0);
  return d;
}

/**
 * A calendar date in the server's own timezone, as YYYY-MM-DD.
 *
 * Formatting through UTC is the obvious thing to reach for and is wrong here:
 * it converts first, so east of Greenwich every local time before the UTC
 * offset lands on the previous day. In IST that is every donation recorded
 * between midnight and 05:30, which made the 90-day gap come out as 89 and
 * moved the eligible-on date a day earlier.
 */
export function localDateString(date = new Date()) {
  const d = new Date(date);
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/**
 * Eligibility view for a donor, derived purely from their last donation date.
 * A donor who has never donated (or has no recorded date) is eligible.
 */
export function eligibility(lastDonationDate, now = new Date()) {
  if (!lastDonationDate) {
    return { eligible: true, eligibleOn: null, daysRemaining: 0, lastDonationDate: null };
  }

  const last = startOfDay(lastDonationDate);
  if (Number.isNaN(last.getTime())) {
    return { eligible: true, eligibleOn: null, daysRemaining: 0, lastDonationDate: null };
  }

  const eligibleOn = new Date(last.getTime() + MIN_DONATION_GAP_DAYS * DAY_MS);
  const daysRemaining = Math.ceil((eligibleOn - startOfDay(now)) / DAY_MS);

  return {
    eligible: daysRemaining <= 0,
    eligibleOn: localDateString(eligibleOn),
    daysRemaining: Math.max(0, daysRemaining),
    lastDonationDate: localDateString(last),
  };
}

/** A donor is alertable when they are past the gap AND have not paused themselves. */
export function isAlertable(donor, now = new Date()) {
  if (!donor || donor.paused) return false;
  return eligibility(donor.last_donation_date, now).eligible;
}
