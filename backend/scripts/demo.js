// A narrated dry run of the whole project, start to finish.
//
// Two uses. Rehearse with it before a demo, so there are no surprises about
// what the app will say. And keep it open in a second terminal on the day: if
// the live click-through goes wrong, this is the same story told by the real
// API in thirty seconds, with real numbers, and nothing staged.
//
// It boots the real Express app on an ephemeral port against a throwaway copy
// of the demo data, so running it changes nothing you are about to present.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dataDir = mkdtempSync(join(tmpdir(), "blooddrop-demo-"));
process.env.MOCK_DATA_DIR = dataDir;
process.env.MOCK_DB = "1";

const { default: app } = await import("../src/app.js");
const server = app.listen(0);
await new Promise((r) => server.once("listening", r));
const base = `http://127.0.0.1:${server.address().port}`;

// The API logs dispatch and contact-reveal lines as it works, which is right
// for a server and wrong for a demo: they land in the middle of a sentence
// you are reading out. Filtered here rather than silenced in the app, so the
// logging a real deployment depends on is untouched.
const realLog = console.log.bind(console);
console.log = (...args) =>
  typeof args[0] === "string" && args[0].startsWith("[blooddrop]") ? undefined : realLog(...args);

// ---- presentation helpers --------------------------------------------------
const BOLD = "\x1b[1m";
const DIM = "\x1b[2m";
const RED = "\x1b[31m";
const GREEN = "\x1b[32m";
const OFF = "\x1b[0m";

let act = 0;
const scene = (title) => console.log(`\n${BOLD}${RED}ACT ${++act}${OFF}  ${BOLD}${title}${OFF}`);
const say = (line) => console.log(`        ${line}`);
const show = (label, value) => console.log(`        ${DIM}${label.padEnd(36)}${OFF}${GREEN}${value}${OFF}`);
const beat = (line) => console.log(`\n   ${DIM}› ${line}${OFF}`);

async function call(path, { method = "GET", body, token, expect = 200 } = {}) {
  const res = await fetch(base + path, {
    method,
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => ({}));
  if (expect && res.status !== expect) {
    throw new Error(`${method} ${path} -> ${res.status} (wanted ${expect}): ${JSON.stringify(json)}`);
  }
  return json;
}

const login = async (email, password) =>
  (await call("/api/auth/mock-login", { method: "POST", body: { email, password } })).session.access_token;

try {
  console.log(`\n${BOLD}BloodDrop — dry run${OFF}`);
  console.log(`${DIM}The real API, the real rules, a throwaway copy of the demo data.${OFF}`);

  const hospital = await login("hospital@blooddrop.test", "Hospital123!");
  const donor = await login("donor@blooddrop.test", "Donor123!");
  const bank = await login("bloodbank@blooddrop.test", "Bank123!");

  // ------------------------------------------------------------------ act 1
  scene("A hospital needs blood tonight");

  const preview = await call("/api/donors/search?bloodGroup=A%2B&lat=23.5204&lng=87.3119&radiusKm=15", {
    token: hospital,
  });
  const groups = [...new Set(preview.donors.map((d) => d.bloodGroup))].sort();
  say("Durgapur Mission Hospital posts: A+, 2 units, critical.");
  show("donors in range", `${preview.donors.length}`);
  show("groups alerted", groups.join(", "));
  beat("Not just A+. Red-cell compatibility, so O- and O+ and A- all count.");
  show("nearest donor", `${preview.donors[0].distanceKm} km`);
  show("their number shows as", preview.donors[0].maskedPhone || "hidden until they accept");

  const request = await call("/api/requests", {
    method: "POST", token: hospital, expect: 201,
    body: {
      bloodGroup: "A+", unitsNeeded: 2, hospitalName: "Durgapur Mission Hospital",
      lat: 23.5204, lng: 87.3119, urgency: "critical", radiusKm: 15, dispatch: true,
      patientName: "Not shown to donors",
    },
  });
  show("alerts sent", `${request.dispatch.alerted}`);

  // ------------------------------------------------------------------ act 2
  scene("A donor answers");

  const feed = await call("/api/requests/nearby?radiusKm=20", { token: donor });
  const seen = feed.requests.find((r) => r.id === request.request.id);
  say("The donor opens the alert.");
  show("they see", `${seen.bloodGroup}, ${seen.unitsNeeded} units, ${seen.hospitalName}`);
  show("patient name", seen.patientName === null ? "hidden" : String(seen.patientName));

  await call(`/api/requests/${request.request.id}/respond`, {
    method: "POST", token: donor, body: { status: "available" },
  });
  const contact = await call(`/api/requests/${request.request.id}/contact`, { token: donor });
  say("They tap Available.");
  show("contact now unlocked", contact.contact.phone);
  beat("Only now, only between these two, and the hospital is told who looked.");

  const board = await call(`/api/requests/${request.request.id}`, { token: hospital });
  show("the hospital's board", `${board.board.summary.available} available, ${board.board.summary.awaiting} awaiting`);

  // ------------------------------------------------------------------ act 3
  scene("Where to go, and what it costs");

  const facilities = await call("/api/facilities?lat=23.5204&lng=87.3119", { token: donor });
  const site = facilities.facilities.find((f) => f.recommended) || facilities.facilities[0];
  show("recommended", `${site.name}`);
  show("why", site.reasons.join("; "));

  const slot = (await call(`/api/facilities/${site.id}/slots`, { token: donor }))
    .days.flatMap((d) => d.slots).find((s) => !s.full);
  const booking = await call(`/api/requests/${request.request.id}/book`, {
    method: "POST", token: donor, expect: 201,
    body: { scheduledAt: slot.at, facilityId: site.id },
  });
  say("The donor books a slot. The price is settled before anyone travels.");
  show("blood bank's charge", booking.charge.processingFee);
  show("BloodDrop's fee", booking.charge.platformFee);
  show("paid to the donor", booking.charge.donorReceives);
  beat("Paying a donor for blood is illegal in India. There is no column for it.");

  // ------------------------------------------------------------------ act 4
  scene("The blood bank confirms it happened");

  const appointment = (await call("/api/me/appointments", { token: donor })).appointments[0];
  const confirmed = await call(`/api/appointments/${appointment.id}/confirm`, {
    method: "POST", token: bank, body: { outcome: "completed" },
  });
  say("Not the hospital, and not the donor. The people who were in the room.");
  show("recorded", confirmed.status);

  const after = await call("/api/me", { token: donor });
  show("next eligible", `${after.donor.eligibility.daysRemaining} days`);
  show("drops out of matching", after.donor.eligibility.eligible ? "no" : "yes, automatically");

  const credits = await call("/api/me/credits", { token: donor });
  show("credit earned", credits.balance);

  // ------------------------------------------------------------------ act 5
  scene("Months later, the donor needs blood themselves");

  const theirReq = await call("/api/requests", {
    method: "POST", token: donor, expect: 201,
    body: {
      bloodGroup: "B+", unitsNeeded: 1, hospitalName: site.name, facilityId: site.id,
      lat: 23.5204, lng: 87.3119, urgency: "urgent", radiusKm: 15, dispatch: false,
    },
  });
  const helper = await login("keerthana@blooddrop.test", "Keerthana123!");
  await call(`/api/requests/${theirReq.request.id}/respond`, {
    method: "POST", token: helper, body: { status: "available" },
  });
  const nextSlot = (await call(`/api/facilities/${site.id}/slots`, { token: helper }))
    .days.flatMap((d) => d.slots).find((s) => !s.full);
  const theirBooking = await call(`/api/requests/${theirReq.request.id}/book`, {
    method: "POST", token: helper, expect: 201,
    body: { scheduledAt: nextSlot.at, facilityId: site.id },
  });
  show("blood bank's charge", theirBooking.charge.processingFee);
  show("BloodDrop's fee", theirBooking.charge.platformFee);
  show("their credit covers", theirBooking.charge.creditApplied);
  show("they pay", theirBooking.charge.payableTotal);
  beat("The credit touched our fee and nothing else. The blood bank is paid in full.");

  // ------------------------------------------------------------------ act 6
  scene("Billing, on a demo gateway");

  const plans = await call("/api/billing/plans", { token: hospital });
  show("gateway", `${plans.gateway.provider}${plans.gateway.demo ? " (no keys, no real money)" : ""}`);
  show("current plan", plans.subscription.planName);

  const checkout = await call("/api/billing/subscribe", {
    method: "POST", token: hospital, expect: 201, body: { planCode: "institution" },
  });
  say("The hospital subscribes. First, on purpose, it fails.");
  const declined = await call(`/api/billing/payments/${checkout.payment.id}/capture`, {
    method: "POST", token: hospital, expect: 402,
    body: { instrument: "demo-failure", signature: checkout.checkout.signature },
  });
  show("gateway says", declined.error);
  show("plan after a decline", (await call("/api/me/subscription", { token: hospital })).subscription.planName);

  const retry = await call("/api/billing/subscribe", {
    method: "POST", token: hospital, expect: 201, body: { planCode: "institution" },
  });
  const paid = await call(`/api/billing/payments/${retry.payment.id}/capture`, {
    method: "POST", token: hospital,
    body: { instrument: "demo-success", signature: retry.checkout.signature },
  });
  say("Then it succeeds.");
  show("paid", paid.payment.amount);
  show("plan", paid.subscription.planName);
  show("our fee now", `${paid.subscription.platformFeePercent}%`);

  const replay = await call(`/api/billing/payments/${retry.payment.id}/capture`, {
    method: "POST", token: hospital,
    body: { instrument: "demo-success", signature: retry.checkout.signature },
  });
  const taken = (await call("/api/me/payments", { token: hospital })).payments.filter((p) => p.status === "paid");
  say("Send the gateway's report a second time, the way a flaky network would.");
  show("already settled", String(replay.alreadySettled === true));
  show("payments actually taken", `${taken.length}`);
  beat("The order id is unique in the database. A replay cannot collect twice.");

  // ------------------------------------------------------------------ act 7
  scene("What stops it being misused");

  const masked = await call("/api/requests/nearby?radiusKm=20", { token: helper });
  const leaked = JSON.stringify(masked).match(/\+91 9\d{4} \d{5}/);
  show("raw numbers in the feed", leaked ? `LEAK: ${leaked[0]}` : "none — masked server-side");

  await call(`/api/requests/${request.request.id}/respond`, {
    method: "POST", token: hospital, expect: 400, body: { status: "available" },
  });
  show("answering your own request", "refused");

  const board2 = await call(`/api/requests/${request.request.id}`, { token: hospital });
  const row = board2.board.rows.find((r) => r.status === "available");
  await call(`/api/responses/${row.responseId}/outcome`, {
    method: "POST", token: hospital, expect: 409, body: { outcome: "donated" },
  });
  show("hospital self-reporting a donation", "refused — the blood bank witnessed it");

  console.log(`\n${BOLD}${GREEN}Dry run complete.${OFF} ${DIM}Nothing above was staged: every figure came back from the API.${OFF}`);
  console.log(`${DIM}Full assertion suite: npm run smoke --prefix backend${OFF}\n`);
} catch (err) {
  console.error(`\n${RED}Dry run stopped:${OFF} ${err.message}\n`);
  process.exitCode = 1;
} finally {
  server.close();
  rmSync(dataDir, { recursive: true, force: true });
}
