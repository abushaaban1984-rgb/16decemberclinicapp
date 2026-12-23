const express = require("express");
const appointmentService = require("../services/appointmentService");
const paymentService = require("../services/paymentService");
const { clinicNow, parseDate, formatDate, formatTime } = require("../lib/clinicTime");
const { cleanText, emailError, nameError } = require("../lib/validation");

const router = express.Router();

const OPENING_MINUTES = 9 * 60; // 9:00 am
const CLOSING_MINUTES = 21 * 60; // 9:00 pm: the last slot starts at 8:30 pm
const SLOT_MINUTES = 30;
const SUNDAY = 0;

const SPECIALTIES = [
  {
    id: "general-physician",
    name: "General Physician",
    icon: "bi-plus-square",
    description: "Everyday health support, check-ups, and care for common concerns.",
    doctors: [{ id: "sara-ahmed", name: "Dr. Sara Ahmed" }],
  },
  {
    id: "ent",
    name: "ENT",
    icon: "bi-ear",
    description: "Care for ear, nose, and throat concerns.",
    doctors: [{ id: "omar-khan", name: "Dr. Omar Khan" }],
  },
  {
    id: "dentist",
    name: "Dentist",
    icon: "bi-emoji-smile",
    description: "Gentle dental care to keep your smile healthy.",
    doctors: [{ id: "lina-haddad", name: "Dr. Lina Haddad" }],
  },
  {
    id: "cardiologist",
    name: "Cardiologist",
    icon: "bi-heart-pulse",
    description: "Expert heart health assessments and ongoing support.",
    doctors: [{ id: "raj-mehta", name: "Dr. Raj Mehta" }],
  },
];

// ---------- Dates and times ----------

function minutesToTime(minutes) {
  const hours = String(Math.floor(minutes / 60)).padStart(2, "0");
  return `${hours}:${String(minutes % 60).padStart(2, "0")}`;
}

// A doctor's live bookings on a date: Booked, or Pending while the deposit is paid.
function liveBookingsFor(date, doctor) {
  return appointmentService
    .getBookingsByDate(date)
    .filter((row) => row.doctor === doctor.name && appointmentService.LIVE_STATUSES.includes(row.status));
}

// The time slots still open with a doctor on a date: every 30 minutes from
// 9 am, the last one starting at 8:30 pm. Slots that have already started
// today, and slots the doctor already has booked, are left out.
function slotsFor(date, doctor) {
  const now = clinicNow();
  const taken = new Set(liveBookingsFor(date, doctor).map((row) => row.appointmentDateTime));
  const slots = [];
  for (let start = OPENING_MINUTES; start + SLOT_MINUTES <= CLOSING_MINUTES; start += SLOT_MINUTES) {
    if (date === now.date && start <= now.minutes) continue;
    const value = minutesToTime(start);
    if (taken.has(`${date}T${value}`)) continue;
    slots.push({ value, label: formatTime(value) });
  }
  return slots;
}

// Returns an error message, or null when patients can book on this date.
function dateError(date, doctor) {
  if (!date) return "Please choose a date.";
  const parsed = parseDate(date);
  if (!parsed) return "Please enter a valid date.";
  if (date < clinicNow().date) return "That date has passed. Please choose today or a later date.";
  if (parsed.getUTCDay() === SUNDAY) return "We’re closed on Sundays. Please choose another day.";
  if (slotsFor(date, doctor).length === 0)
    return `${doctor.name} has no times left on this day. Please choose another day.`;
  return null;
}

// ---------- Patient details ----------

function patientErrors(patient) {
  const errors = {};

  const nameProblem = nameError(patient.name, "the patient’s full name");
  if (nameProblem) errors.name = nameProblem;

  const phoneDigits = patient.phone.replace(/\D/g, "");
  if (!patient.phone) errors.phone = "Please enter a phone number.";
  else if (!/^\+?[\d\s()-]+$/.test(patient.phone) || phoneDigits.length < 7 || phoneDigits.length > 15)
    errors.phone = "Please enter a valid phone number, for example +971 50 123 4567.";

  const emailProblem = emailError(patient.email);
  if (emailProblem) errors.email = emailProblem;

  return errors;
}

// ---------- Reading the booking ----------

// Reads the choices made so far, from the query string (steps 1–3) or the
// posted form (step 4 onwards), and works out which step the patient is on.
// Every choice is checked again here, so a changed link or form can't skip a rule.
function readBooking(source) {
  const booking = { step: 1, error: null };

  booking.specialty = SPECIALTIES.find((s) => s.id === source.specialty);
  if (!booking.specialty) {
    if (source.specialty) booking.error = "Please choose one of our specialties.";
    return booking;
  }
  booking.step = 2;

  booking.doctor = booking.specialty.doctors.find((d) => d.id === source.doctor);
  if (!booking.doctor) {
    if (source.doctor) booking.error = "Please choose one of the doctors listed.";
    return booking;
  }
  booking.step = 3;

  booking.date = typeof source.date === "string" ? source.date : "";
  if (!booking.date) return booking;
  booking.dateError = dateError(booking.date, booking.doctor);
  if (booking.dateError) return booking;
  booking.dateLabel = formatDate(booking.date);
  booking.slots = slotsFor(booking.date, booking.doctor);

  const time = booking.slots.find((slot) => slot.value === source.time);
  if (!time) {
    if (source.time) booking.error = "That time isn’t available. Please choose another time.";
    return booking;
  }
  booking.time = time.value;
  booking.timeLabel = time.label;
  booking.step = 4;
  return booking;
}

function renderBooking(res, booking, extra = {}) {
  // A logged-in patient's name and email fill the details form to start with.
  const user = res.locals.currentUser;
  res.render("booking", {
    specialties: SPECIALTIES,
    booking,
    today: clinicNow().date,
    patient: { name: user ? user.name : "", phone: "", email: user ? user.email : "" },
    errors: {},
    view: "steps",
    deposit: paymentService.DEPOSIT,
    ...extra,
  });
}

// A posted booking whose date or time is no longer valid (the slot has passed,
// say): show the step to fix. A date problem is shown beside the date field.
function renderEarlierStep(res, booking, patient) {
  if (!booking.error && !booking.dateError) booking.error = "That time is no longer available. Please choose another.";
  res.status(400);
  renderBooking(res, booking, { patient });
}

// ---------- Routes ----------

// Free the slots of deposits that were never paid, before showing any times.
router.use(async (req, res, next) => {
  await paymentService.releaseUnpaidPending();
  next();
});

// Steps 1–4: each choice is carried in the query string.
router.get("/", (req, res) => {
  const booking = readBooking(req.query);
  // Back from Stripe's "back" link without paying.
  if (req.query.payment === "cancelled" && !booking.error) {
    booking.notice =
      `The deposit wasn’t paid, so your appointment isn’t confirmed. ` +
      `The time is held for up to ${paymentService.CHECKOUT_OPEN_MINUTES} minutes and then released. ` +
      `Choose “Confirm booking” again on the same details to return to the payment page.`;
  }
  renderBooking(res, booking);
});

// Step 4 submitted: check the details, then show the summary.
router.post("/", (req, res) => {
  const booking = readBooking(req.body);
  const patient = {
    name: cleanText(req.body.name),
    phone: cleanText(req.body.phone),
    email: cleanText(req.body.email).toLowerCase(),
  };

  // An earlier choice is no longer valid (the slot passed, say): go back to it.
  if (booking.step < 4) {
    return renderEarlierStep(res, booking, patient);
  }

  // "Edit details" on the summary: back to step 4 with the fields filled in.
  if (req.body.edit) return renderBooking(res, booking, { patient });

  const errors = patientErrors(patient);
  if (Object.keys(errors).length > 0) {
    res.status(400);
    return renderBooking(res, booking, { patient, errors });
  }

  renderBooking(res, booking, { patient, view: "summary" });
});

// Shows a saved appointment: confirmed, or with the deposit still to pay.
function renderSaved(res, saved, view, extra = {}) {
  const [date, time] = saved.appointmentDateTime.split("T");
  renderBooking(res, { step: 4, dateLabel: formatDate(date), timeLabel: formatTime(time) }, {
    view,
    saved,
    patient: { name: saved.patientName, phone: saved.patientPhone, email: saved.patientEmail },
    ...extra,
  });
}

// What the patient sees when payments can't be taken: the reason in
// development, a plain message on a live site. The key is never shown.
function paymentProblem(detail) {
  console.error(`Payment problem: ${detail}`);
  const shown = process.env.NODE_ENV === "production" ? "" : ` (Setup problem: ${detail})`;
  return `We can’t take the deposit online right now, so nothing has been booked. Please try again later or call us.${shown}`;
}

// The patient's own live booking for the slot they posted, if they already
// have one: for when "Confirm booking" is sent twice (a double click, the
// browser's back button from Stripe, or reloading a page).
function existingBookingFor(booking, time, email) {
  if (!booking.doctor || !parseDate(booking.date)) return null;
  if (typeof time !== "string" || !email) return null;
  return liveBookingsFor(booking.date, booking.doctor).find(
    (row) => row.appointmentDateTime === `${booking.date}T${time}` && row.patientEmail === email,
  );
}

// Sends the patient on from a booking they already have: to Stripe while the
// checkout is open, otherwise to its result.
async function resumeExisting(res, existing) {
  if (existing.status === "Booked") return renderSaved(res, existing, "confirmed");
  if (existing.stripeSessionId && !paymentService.configError()) {
    const result = await paymentService.checkDeposit(existing);
    if (result.state === "open") return res.redirect(303, result.session.url);
    return res.redirect(303, `/booking-success?session_id=${encodeURIComponent(existing.stripeSessionId)}`);
  }
  return null;
}

// "Confirm booking": check everything again, save the appointment as Pending,
// then send the patient to Stripe to pay the deposit.
router.post("/confirm", async (req, res) => {
  const booking = readBooking(req.body);
  const patient = {
    name: cleanText(req.body.name),
    phone: cleanText(req.body.phone),
    email: cleanText(req.body.email).toLowerCase(),
  };

  if (booking.step < 4) {
    const existing = existingBookingFor(booking, req.body.time, patient.email);
    if (existing && (await resumeExisting(res, existing)) !== null) return;
    return renderEarlierStep(res, booking, patient);
  }

  const errors = patientErrors(patient);
  if (Object.keys(errors).length > 0) {
    res.status(400);
    return renderBooking(res, booking, { patient, errors });
  }

  // Checked before saving, so a bad setup never leaves a Pending booking behind.
  const setupProblem = paymentService.configError();
  if (setupProblem) {
    booking.error = paymentProblem(setupProblem);
    res.status(503);
    return renderBooking(res, booking, { patient, view: "summary" });
  }

  let saved;
  try {
    saved = appointmentService.createBooking({
      specialty: booking.specialty.name,
      doctor: booking.doctor.name,
      appointmentDateTime: `${booking.date}T${booking.time}`,
      patientName: patient.name,
      patientPhone: patient.phone,
      patientEmail: patient.email,
      status: "Pending",
    });
  } catch (error) {
    if (!(error instanceof appointmentService.SlotTakenError)) throw error;
    // Someone else booked this slot between the summary and now.
    const fresh = readBooking({ ...req.body, time: "" });
    fresh.error = `Sorry, ${booking.timeLabel} has just been booked by someone else. Please choose another time.`;
    res.status(409);
    return renderBooking(res, fresh, { patient });
  }

  let checkout;
  try {
    checkout = await paymentService.createDepositCheckout(
      saved,
      `${booking.doctor.name} (${booking.specialty.name}), ${booking.dateLabel} at ${booking.timeLabel}`,
    );
  } catch (error) {
    // No checkout, so release the slot again.
    appointmentService.updateStatus(saved.id, "Expired", "Pending");
    booking.error = paymentProblem(`Stripe refused the checkout: ${error.message}`);
    res.status(502);
    return renderBooking(res, booking, { patient, view: "summary" });
  }

  appointmentService.setStripeSessionId(saved.id, checkout.id);
  res.redirect(303, checkout.url);
});

// Stripe sends the patient here after paying. The redirect proves nothing on
// its own: the Checkout Session is fetched from Stripe on the server, and the
// appointment is only Booked when Stripe says payment_status is "paid".
async function bookingSuccess(req, res) {
  await paymentService.releaseUnpaidPending();

  const result = await paymentService.confirmDepositBySessionId(req.query.session_id);
  switch (result.state) {
    case "unknown":
      res.status(404);
      return renderBooking(res, { step: 1 }, { view: "payment-unknown" });
    case "setup-problem":
      res.status(503);
      return renderSaved(res, result.appointment, "payment-incomplete", { paymentError: paymentProblem(result.problem) });
    case "paid":
      return renderSaved(res, result.appointment, "confirmed", { depositPaid: true });
    case "slot-lost":
      return renderSaved(res, result.appointment, "payment-slot-lost");
    default: // "open" or "unpaid"
      return renderSaved(res, result.appointment, "payment-incomplete", {
        checkoutUrl: result.state === "open" ? result.session.url : null,
      });
  }
}

router.bookingSuccess = bookingSuccess;

module.exports = router;
