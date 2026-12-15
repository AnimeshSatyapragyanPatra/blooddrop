// Booking a donation slot, and closing it out.
//
// A donor who accepts an alert is not sent to the patient — they are sent to a
// licensed facility at a specific time. The facility, not the requester, says
// whether the donation happened: they are the only party who witnessed it, and
// letting a requester self-report would make the reliability score worth
// nothing.
import { supabase } from "../lib/supabase.js";
import { isBookable, seatNumbers } from "../lib/slots.js";
import { eligibility } from "../lib/eligibility.js";
import { notifyInApp } from "../lib/notify.js";
import { maskName } from "../lib/privacy.js";
import { facilityView } from "./facilityController.js";
import { loadRequest } from "./requestController.js";
import { formatPaise, quote, quoteView } from "../lib/fees.js";
import { grantForDonation, redeemAgainstPlatformFee } from "../lib/credits.js";
import { feeBpsFor } from "../lib/subscriptions.js";
import { localDateString } from "../lib/eligibility.js";

async function facilityById(id) {
  const { data } = await supabase.from("facilities").select("*").eq("id", id).maybeSingle();
  return data || null;
}

function appointmentView(appointment, { facility, request, donor } = {}) {
  return {
    id: appointment.id,
    requestId: appointment.request_id,
    scheduledAt: appointment.scheduled_at,
    status: appointment.status,
    note: appointment.note,
    confirmedAt: appointment.confirmed_at,
    facility: facility ? facilityView(facility) : null,
    bloodGroup: request?.blood_group || donor?.blood_group || null,
    unitsNeeded: request?.units_needed ?? null,
  };
}

// ---- Donor books ------------------------------------------------------------

/** POST /api/requests/:id/book — one booking per accepted response. */
export async function bookSlot(req, res) {
  const request = await loadRequest(req.params.id);
  if (!request) return res.status(404).json({ error: "Request not found" });
  if (request.status !== "open") return res.status(400).json({ error: "This request is no longer open" });

  const { data: response } = await supabase
    .from("responses")
    .select("*")
    .eq("request_id", request.id)
    .eq("donor_user_id", req.user.id)
    .maybeSingle();

  if (!response || response.status !== "available") {
    return res.status(403).json({ error: "Accept the request first, then book a slot." });
  }

  const { data: donor } = await supabase.from("donors").select("*").eq("user_id", req.user.id).maybeSingle();
  if (!donor) return res.status(400).json({ error: "Register as a donor first" });

  const elig = eligibility(donor.last_donation_date);
  if (!elig.eligible) {
    return res.status(400).json({
      error: `You are not eligible to donate yet — ${elig.daysRemaining} day(s) of the gap remain.`,
    });
  }

  const facilityId = req.body?.facilityId || request.facility_id;
  if (!facilityId) return res.status(400).json({ error: "Choose a facility to donate at" });

  const facility = await facilityById(facilityId);
  if (!facility) return res.status(404).json({ error: "Facility not found" });
  if (!facility.verified) {
    return res.status(400).json({ error: "That facility is not verified, so it cannot take bookings." });
  }

  const { data: existing } = await supabase
    .from("appointments")
    .select("*")
    .eq("response_id", response.id)
    .maybeSingle();

  const { data: taken } = await supabase
    .from("appointments")
    .select("id, scheduled_at, status")
    .eq("facility_id", facility.id);

  // A donor's own booking must not count against them: re-booking into the
  // same slot would otherwise be refused as full by their own place in it.
  const others = (taken || []).filter((a) => a.id !== existing?.id);
  const check = isBookable(facility, req.body?.scheduledAt, others);
  if (!check.ok) return res.status(400).json({ error: check.reason });

  const payload = {
    request_id: request.id,
    response_id: response.id,
    donor_user_id: req.user.id,
    facility_id: facility.id,
    scheduled_at: new Date(req.body.scheduledAt).toISOString(),
    status: "booked",
  };

  // The capacity check above decides the error message; it cannot decide the
  // outcome. Two donors booking the last place both read a slot with one left
  // and both pass it — only the database sees both writes. So claim a seat and
  // let the unique index on (facility, slot, seat) arbitrate: a 23505 means
  // somebody else took that seat in the meantime, so try the next one. Running
  // out of seats is the honest answer that the slot filled up mid-booking.
  let saved;
  for (const seat of seatNumbers(facility)) {
    const row = { ...payload, seat_no: seat };
    const { data, error } = existing
      ? await supabase.from("appointments").update(row).eq("id", existing.id).select("*").single()
      : await supabase.from("appointments").insert(row).select("*").single();

    if (!error) {
      saved = data;
      break;
    }
    if (error.code !== "23505") return res.status(500).json({ error: error.message });
  }

  if (!saved) {
    return res.status(409).json({
      error: "That slot filled up while you were booking it. Please pick another time.",
    });
  }

  // Price the collection and attach it to the booking. The payer is the
  // requester — never the donor, who is not paid and is not billed.
  // The payer's own rate, which their subscription may have lowered. Read at
  // booking and frozen onto the charge, like every other figure on it.
  const priced = quote({
    processingFeePaise: facility.processing_fee_paise || 0,
    units: request.units_needed,
    bps: await feeBpsFor(request.requester_id),
  });

  const chargeRow = {
    appointment_id: saved.id,
    request_id: request.id,
    facility_id: facility.id,
    payer_user_id: request.requester_id,
    units: priced.units,
    processing_fee_paise: priced.processingFeePaise,
    platform_fee_paise: priced.platformFeePaise,
    total_paise: priced.totalPaise,
    platform_fee_bps: priced.platformFeeBps,
    status: priced.totalPaise === 0 ? "waived" : "pending",
    waived_reason: priced.totalPaise === 0 ? "Facility makes no processing charge" : null,
  };

  const { data: priorCharge } = await supabase
    .from("charges")
    .select("id")
    .eq("appointment_id", saved.id)
    .maybeSingle();

  // The payer may be a past donor. Their credit comes off our service fee and
  // only our service fee — the facility is paid in full either way.
  let creditApplied = 0;
  if (!priorCharge && priced.platformFeePaise > 0) {
    ({ applied: creditApplied } = await redeemAgainstPlatformFee({
      userId: request.requester_id,
      platformFeePaise: priced.platformFeePaise,
    }));
    chargeRow.credit_applied_paise = creditApplied;
    chargeRow.total_paise = priced.totalPaise - creditApplied;
  }

  // Re-booking the same response moves the slot; it must not raise a second
  // charge for one donation.
  const { error: chargeError } = priorCharge
    ? await supabase.from("charges").update(chargeRow).eq("id", priorCharge.id)
    : await supabase.from("charges").insert(chargeRow);

  if (chargeError) {
    console.error(`[blooddrop] could not record charge for appointment ${saved.id}:`, chargeError.message);
  }

  const when = new Date(saved.scheduled_at).toLocaleString();
  await notifyInApp({
    userId: request.requester_id,
    type: "response",
    title: "A donor booked a donation slot",
    body:
      `${maskName(req.user.name)} is booked at ${facility.name} on ${when} for your ` +
      `${request.blood_group} request. ${facility.name} charges ${formatPaise(priced.processingFeePaise)} ` +
      `for ${priced.units} unit(s), plus a ${formatPaise(priced.platformFeePaise)} BloodDrop service fee.`,
    requestId: request.id,
  });

  res.status(201).json({
    appointment: appointmentView(saved, { facility, request }),
    charge: {
      ...quoteView(priced),
      creditAppliedPaise: creditApplied,
      creditApplied: formatPaise(creditApplied),
      payableTotalPaise: priced.totalPaise - creditApplied,
      payableTotal: formatPaise(priced.totalPaise - creditApplied),
    },
  });
}

/** Donor cancels their own booking. */
export async function cancelAppointment(req, res) {
  const { data: appointment } = await supabase
    .from("appointments")
    .select("*")
    .eq("id", req.params.id)
    .maybeSingle();

  if (!appointment) return res.status(404).json({ error: "Booking not found" });
  if (appointment.donor_user_id !== req.user.id) {
    return res.status(403).json({ error: "That is not your booking" });
  }
  if (appointment.status !== "booked") {
    return res.status(400).json({ error: "This booking has already been closed out" });
  }

  await supabase.from("appointments").update({ status: "cancelled" }).eq("id", appointment.id);

  const request = await loadRequest(appointment.request_id);
  if (request) {
    await notifyInApp({
      userId: request.requester_id,
      type: "status",
      title: "A donor cancelled their slot",
      body: `A booked donation for your ${request.blood_group} request was cancelled. The donor can rebook.`,
      requestId: request.id,
    });
  }

  res.json({ ok: true, status: "cancelled" });
}

/** GET /api/me/appointments */
export async function listMyAppointments(req, res) {
  const { data } = await supabase
    .from("appointments")
    .select("*")
    .eq("donor_user_id", req.user.id)
    .order("scheduled_at", { ascending: true });

  const rows = [];
  for (const appointment of data || []) {
    rows.push(
      appointmentView(appointment, {
        facility: await facilityById(appointment.facility_id),
        request: await loadRequest(appointment.request_id),
      })
    );
  }
  res.json({ appointments: rows });
}

// ---- Facility closes out ----------------------------------------------------

/** GET /api/facility/appointments — the staff's own queue. */
export async function listFacilityAppointments(req, res) {
  if (!req.user.facilityId) {
    return res.status(403).json({ error: "Your account is not linked to a facility" });
  }

  const status = ["booked", "completed", "no_show", "cancelled"].includes(req.query.status)
    ? req.query.status
    : "booked";

  const { data } = await supabase
    .from("appointments")
    .select("*")
    .eq("facility_id", req.user.facilityId)
    .eq("status", status)
    .order("scheduled_at", { ascending: true });

  const rows = [];
  for (const appointment of data || []) {
    const { data: profile } = await supabase
      .from("profiles")
      .select("name, phone")
      .eq("user_id", appointment.donor_user_id)
      .maybeSingle();
    const { data: donor } = await supabase
      .from("donors")
      .select("blood_group, last_donation_date")
      .eq("user_id", appointment.donor_user_id)
      .maybeSingle();
    const request = await loadRequest(appointment.request_id);

    rows.push({
      ...appointmentView(appointment, { request, donor }),
      // Staff need the real name and number: the donor is attending in person
      // and has to be identified against the booking.
      donorName: profile?.name || "Donor",
      donorPhone: profile?.phone || null,
      donorBloodGroup: donor?.blood_group || null,
      eligibility: eligibility(donor?.last_donation_date),
      forPatientAt: request?.hospital_name || null,
    });
  }

  res.json({ status, appointments: rows });
}

/**
 * POST /api/appointments/:id/confirm — the facility records what happened.
 * A completed donation resets the donor's eligibility clock and credits their
 * reliability; a no-show counts against it.
 */
export async function confirmAppointment(req, res) {
  const outcome = req.body?.outcome;
  if (!["completed", "no_show"].includes(outcome)) {
    return res.status(400).json({ error: "Outcome must be 'completed' or 'no_show'" });
  }

  const { data: appointment } = await supabase
    .from("appointments")
    .select("*")
    .eq("id", req.params.id)
    .maybeSingle();

  if (!appointment) return res.status(404).json({ error: "Booking not found" });

  const isStaffHere = req.user.role === "facility" && req.user.facilityId === appointment.facility_id;
  if (!isStaffHere && req.user.role !== "admin") {
    return res.status(403).json({ error: "Only staff at this facility can confirm a donation" });
  }
  if (appointment.status !== "booked") {
    return res.status(400).json({ error: "This booking has already been closed out" });
  }

  await supabase
    .from("appointments")
    .update({
      status: outcome,
      confirmed_by: req.user.id,
      confirmed_at: new Date().toISOString(),
      note: String(req.body?.note || "").trim() || null,
    })
    .eq("id", appointment.id);

  const { data: donor } = await supabase
    .from("donors")
    .select("*")
    .eq("user_id", appointment.donor_user_id)
    .maybeSingle();

  if (donor) {
    const update =
      outcome === "completed"
        ? {
            donations_confirmed: (donor.donations_confirmed || 0) + 1,
            last_donation_date: localDateString(),
          }
        : { no_shows: (donor.no_shows || 0) + 1 };
    await supabase.from("donors").update(update).eq("user_id", donor.user_id);
  }

  // Credit the donor for a donation the facility actually witnessed. Granted
  // here rather than at booking, so a booking nobody turned up to earns
  // nothing. The credit is a waiver of our own fee, never a payment.
  let granted = 0;
  if (outcome === "completed") {
    ({ granted } = await grantForDonation({
      userId: appointment.donor_user_id,
      appointmentId: appointment.id,
    }));
  }

  // Mirror onto the response so the requester's board stays truthful.
  await supabase
    .from("responses")
    .update({ outcome: outcome === "completed" ? "donated" : "no_show" })
    .eq("id", appointment.response_id);

  const request = await loadRequest(appointment.request_id);

  await notifyInApp({
    userId: appointment.donor_user_id,
    type: outcome === "completed" ? "thanks" : "status",
    title: outcome === "completed" ? "Donation recorded — thank you" : "Marked as a no-show",
    body:
      outcome === "completed"
        ? "The blood bank confirmed your donation. Your eligibility clock has been reset to today." +
          (granted
            ? ` You have earned ${formatPaise(granted)} of BloodDrop credit, which goes against our service fee if you ever need to raise a request yourself.`
            : "")
        : "The blood bank recorded that you did not attend your slot. If this is wrong, report it from the request.",
    requestId: appointment.request_id,
  });

  if (request && outcome === "completed") {
    await notifyInApp({
      userId: request.requester_id,
      type: "response",
      title: "A unit was donated for your request",
      body: `A donation for your ${request.blood_group} request was completed and recorded by the blood bank.`,
      requestId: request.id,
    });
  }

  res.json({ ok: true, status: outcome, creditGrantedPaise: granted });
}
