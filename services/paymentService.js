// All Stripe code lives here. It runs only on the server: the secret key is
// read from process.env.STRIPE_SECRET_KEY (set in .env locally) and never
// reaches the browser. Only Stripe sandbox keys (sk_test_) are accepted, so no
// real money can be taken.

const Stripe = require("stripe");
const appointmentService = require("./appointmentService");

const DEPOSIT = {
  amount: 10000, // in fils, the smallest unit: AED 100.00
  currency: "aed",
  label: "AED 100",
  name: "Refundable consultation deposit",
};

// Stripe lets a Checkout Session stay open for at least 30 minutes. A Pending
// booking holds its slot until then, and is released a little after.
const CHECKOUT_OPEN_MINUTES = 31;
const RELEASE_PENDING_AFTER_MINUTES = 35;

// Returns what is wrong with the payment settings, or null when Stripe can be
// used. The message never includes the key itself.
function configError() {
  const key = process.env.STRIPE_SECRET_KEY;
  if (!key) return "STRIPE_SECRET_KEY is not set.";
  if (!key.startsWith("sk_test_")) {
    return "STRIPE_SECRET_KEY is not a Stripe sandbox secret key (it must start with sk_test_). Only test payments are allowed.";
  }
  const baseUrl = siteBaseUrl();
  if (!baseUrl) return "BASE_URL is not set.";
  try {
    const url = new URL(baseUrl);
    if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error();
  } catch {
    return "BASE_URL must be a full address such as http://localhost:3000.";
  }
  return null;
}

let client = null;
let clientKey = null;
let testClient = null;

// For automatic tests only: use a fake Stripe object instead of the real API.
// Pass null to go back to the real one.
function useStripeClientForTests(fake) {
  testClient = fake;
}

function stripe() {
  const problem = configError();
  if (problem) throw new Error(`Stripe is not set up: ${problem}`);
  if (testClient) return testClient;
  if (!client || clientKey !== process.env.STRIPE_SECRET_KEY) {
    clientKey = process.env.STRIPE_SECRET_KEY;
    client = new Stripe(clientKey);
  }
  return client;
}

// The site's own address, for Stripe's return links: always BASE_URL, without
// a slash at the end (so "https://site/" and "https://site" both work).
function siteBaseUrl() {
  return (process.env.BASE_URL || "").trim().replace(/\/+$/, "");
}

// e.g. siteUrl("/booking") -> "https://site/booking". {CHECKOUT_SESSION_ID} is
// left exactly as written, for Stripe to fill in.
function siteUrl(pathAndQuery) {
  return `${siteBaseUrl()}${pathAndQuery}`;
}

// Creates the Stripe Checkout Session for a Pending appointment's deposit and
// returns it; the patient is sent to session.url.
async function createDepositCheckout(appointment, description) {
  return stripe().checkout.sessions.create(
    {
      mode: "payment",
      line_items: [
        {
          quantity: 1,
          price_data: {
            currency: DEPOSIT.currency,
            unit_amount: DEPOSIT.amount,
            product_data: { name: DEPOSIT.name, description },
          },
        },
      ],
      customer_email: appointment.patientEmail,
      client_reference_id: String(appointment.id),
      metadata: { appointmentId: String(appointment.id) },
      expires_at: Math.floor(Date.now() / 1000) + CHECKOUT_OPEN_MINUTES * 60,
      success_url: siteUrl("/booking-success?session_id={CHECKOUT_SESSION_ID}"),
      cancel_url: siteUrl("/booking?payment=cancelled"),
    },
    // Sending the same request twice can't create two Checkout Sessions. The
    // creation time is part of the key because ids start again at 1 in a new
    // database, and Stripe remembers keys for 24 hours across all of them.
    { idempotencyKey: `deposit-appointment-${appointment.id}-${appointment.createdAt}` },
  );
}

// Asks Stripe (never the browser) whether the appointment's deposit was paid,
// and brings the appointment up to date. Returns { appointment, session, state }:
//   "paid"      the deposit is paid and the appointment is Booked
//   "open"      the patient can still pay at session.url
//   "unpaid"    the checkout expired or ended without payment
//   "slot-lost" paid, but only after the slot had been released and rebooked
async function checkDeposit(appointment) {
  const session = await stripe().checkout.sessions.retrieve(appointment.stripeSessionId);

  // The session must be this appointment's AED 100 deposit.
  const matches =
    session.id === appointment.stripeSessionId &&
    session.client_reference_id === String(appointment.id) &&
    session.amount_total === DEPOSIT.amount &&
    session.currency === DEPOSIT.currency;
  if (!matches) throw new Error(`Checkout Session ${session.id} does not match appointment ${appointment.id}.`);

  if (session.payment_status === "paid") {
    if (appointment.status === "Pending" || appointment.status === "Expired") {
      try {
        await appointmentService.updateStatus(appointment.id, "Booked", appointment.status);
      } catch (error) {
        if (!(error instanceof appointmentService.SlotTakenError)) throw error;
        return { appointment, session, state: "slot-lost" };
      }
    }
    const updated = await appointmentService.getBookingByStripeSessionId(session.id);
    const confirmed = appointmentService.CONFIRMED_STATUSES.includes(updated.status);
    return { appointment: updated, session, state: confirmed ? "paid" : "unpaid" };
  }

  return { appointment, session, state: session.status === "open" ? "open" : "unpaid" };
}

// For the page Stripe sends the patient back to. The redirect alone proves
// nothing: the appointment is found by its Checkout Session id, the session is
// fetched from Stripe on the server, and only payment_status "paid" makes it
// Booked. Returns { state, appointment, session, problem }, where state is
// "unknown" (no appointment has that session id; nothing is changed),
// "setup-problem", or one of the states from checkDeposit.
async function confirmDepositBySessionId(sessionId) {
  const appointment =
    typeof sessionId === "string" && /^cs_test_[A-Za-z0-9_]+$/.test(sessionId)
      ? await appointmentService.getBookingByStripeSessionId(sessionId)
      : null;
  if (!appointment) return { state: "unknown", appointment: null };

  const problem = configError();
  if (problem) return { state: "setup-problem", appointment, problem };

  return checkDeposit(appointment);
}

// Stops a checkout that hasn't been paid, so it can't be paid later.
async function expireCheckout(sessionId) {
  try {
    await stripe().checkout.sessions.expire(sessionId);
  } catch (error) {
    // Already expired or completed: nothing to stop.
    if (error.type !== "StripeInvalidRequestError") throw error;
  }
}

// Releases the slots of Pending bookings whose deposit was never paid. Each one
// is checked with Stripe first, so a deposit paid without the patient coming
// back to /booking-success still confirms the booking. Runs at most once a
// minute, and never throws: a failure is logged and tried again later.
let lastRelease = 0;
async function releaseUnpaidPending() {
  if (Date.now() - lastRelease < 60 * 1000) return;
  lastRelease = Date.now();

  const cutoff = new Date(Date.now() - RELEASE_PENDING_AFTER_MINUTES * 60 * 1000).toISOString();
  for (const appointment of await appointmentService.getStalePendingBookings(cutoff)) {
    try {
      if (!appointment.stripeSessionId) {
        // Saved, but the checkout was never created.
        await appointmentService.updateStatus(appointment.id, "Expired", "Pending");
        continue;
      }
      if (configError()) continue; // can't ask Stripe, so don't guess
      let { state, session } = await checkDeposit(appointment);
      if (state === "open") {
        await expireCheckout(session.id);
        // Check again, in case the patient paid just before it was stopped.
        ({ state } = await checkDeposit(appointment));
      }
      if (state === "open" || state === "unpaid") {
        await appointmentService.updateStatus(appointment.id, "Expired", "Pending");
      }
      if (state === "slot-lost") {
        console.error(`Appointment ${appointment.id}: deposit paid after its slot was rebooked. Refund needed.`);
      }
    } catch (error) {
      console.error(`Could not settle Pending appointment ${appointment.id}:`, error.message);
    }
  }
}

module.exports = {
  DEPOSIT,
  CHECKOUT_OPEN_MINUTES,
  configError,
  createDepositCheckout,
  checkDeposit,
  confirmDepositBySessionId,
  expireCheckout,
  releaseUnpaidPending,
  useStripeClientForTests,
};
