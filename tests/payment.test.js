// Tests for the Stripe deposit check on /booking-success.
// They use a fake in-memory database in place of data/db.js and a fake Stripe
// object, so they never connect to Neon and never call the real Stripe.

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { createFakeDatabase } = require("./fakeDatabase");

// ---------- Settings and the fake database, before any app code loads ----------

// With no DATABASE_URL, the real data/db.js refuses to load, so if the fake
// below were ever bypassed the tests would fail instead of reaching Neon.
delete process.env.DATABASE_URL;
delete process.env.ADMIN_PASSWORD;
process.env.SESSION_SECRET = "test-session-secret-that-is-at-least-32-characters";
process.env.STRIPE_SECRET_KEY = "sk_test_fake_key_used_only_by_automatic_tests";
process.env.BASE_URL = "http://localhost:3000";

const fakeDb = createFakeDatabase();
const dbPath = require.resolve("../data/db");
require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: fakeDb };

const appointmentService = require("../services/appointmentService");
const paymentService = require("../services/paymentService");
const app = require("../app");

// ---------- A fake Stripe ----------

// Holds Checkout Sessions in memory and records every call, so the tests can
// check exactly what the app asked Stripe.
function createFakeStripe() {
  const sessions = new Map();
  const calls = [];
  return {
    sessions,
    calls,
    checkout: {
      sessions: {
        async retrieve(id) {
          calls.push(["retrieve", id]);
          if (!sessions.has(id)) {
            const error = new Error(`No such checkout.session: '${id}'`);
            error.type = "StripeInvalidRequestError";
            throw error;
          }
          return { ...sessions.get(id) };
        },
        async create() {
          throw new Error("These tests should not create Checkout Sessions.");
        },
        async expire(id) {
          calls.push(["expire", id]);
        },
      },
    },
  };
}

const fakeStripe = createFakeStripe();

// ---------- Helpers ----------

let server;
let baseUrl;

before(async () => {
  paymentService.useStripeClientForTests(fakeStripe);
  server = app.listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  paymentService.useStripeClientForTests(null);
  await new Promise((resolve) => server.close(resolve));
});

let nextSlot = 0;

// A Pending appointment with a Checkout Session in the fake Stripe, as if the
// patient had just pressed "Confirm booking".
async function pendingAppointmentWithSession({ paymentStatus }) {
  nextSlot += 1;
  const appointment = await appointmentService.createBooking({
    specialty: "ENT",
    doctor: "Dr. Omar Khan",
    appointmentDateTime: `2030-01-0${nextSlot}T10:00`,
    patientName: "Test Patient",
    patientPhone: "+971 50 123 4567",
    patientEmail: `patient${nextSlot}@example.com`,
    status: "Pending",
  });
  const sessionId = `cs_test_fake${nextSlot}`;
  await appointmentService.setStripeSessionId(appointment.id, sessionId);
  fakeStripe.sessions.set(sessionId, {
    id: sessionId,
    url: `https://checkout.stripe.com/c/pay/${sessionId}`,
    client_reference_id: String(appointment.id),
    amount_total: 10000,
    currency: "aed",
    payment_status: paymentStatus,
    status: paymentStatus === "paid" ? "complete" : "open",
  });
  return { appointment, sessionId };
}

function loadSuccessPage(sessionId) {
  return fetch(`${baseUrl}/booking-success?session_id=${encodeURIComponent(sessionId)}`);
}

function allAppointments() {
  return fakeDb.tables.appointments.map(({ id, status, stripeSessionId }) => ({ id, status, stripeSessionId }));
}

async function statusOf(sessionId) {
  return (await appointmentService.getBookingByStripeSessionId(sessionId)).status;
}

// ---------- The four cases ----------

test("a paid session becomes Booked", async () => {
  const { appointment, sessionId } = await pendingAppointmentWithSession({ paymentStatus: "paid" });

  const response = await loadSuccessPage(sessionId);
  const page = await response.text();

  assert.equal(response.status, 200);
  assert.match(page, /Your appointment is booked/);
  assert.equal(await statusOf(sessionId), "Booked");
  assert.ok(
    fakeStripe.calls.some(([name, id]) => name === "retrieve" && id === sessionId),
    "the server must fetch the Checkout Session from Stripe",
  );
  assert.equal(appointment.status, "Pending", "it was Pending before the check");
});

test("an unpaid session stays Pending", async () => {
  const { sessionId } = await pendingAppointmentWithSession({ paymentStatus: "unpaid" });

  const response = await loadSuccessPage(sessionId);
  const page = await response.text();

  assert.equal(response.status, 200);
  assert.match(page, /Payment not completed/);
  assert.doesNotMatch(page, /Your appointment is booked/);
  assert.equal(await statusOf(sessionId), "Pending");
});

test("an unknown session id changes nothing", async () => {
  await pendingAppointmentWithSession({ paymentStatus: "paid" }); // a paid session that nobody asks about
  const before = allAppointments();
  const callsBefore = fakeStripe.calls.length;

  const response = await loadSuccessPage("cs_test_doesnotexist");
  const page = await response.text();

  assert.equal(response.status, 404);
  assert.match(page, /couldn’t find that payment/);
  assert.deepEqual(allAppointments(), before, "no appointment may change");
  assert.equal(fakeStripe.calls.length, callsBefore, "Stripe is not asked about a session we don't have");
});

test("loading the success page twice still leaves one Booked appointment", async () => {
  const { sessionId } = await pendingAppointmentWithSession({ paymentStatus: "paid" });
  const countBefore = allAppointments().length;

  const first = await loadSuccessPage(sessionId);
  await first.text();
  const second = await loadSuccessPage(sessionId);
  const secondPage = await second.text();

  assert.equal(first.status, 200);
  assert.equal(second.status, 200);
  assert.match(secondPage, /Your appointment is booked/);
  const matching = allAppointments().filter((row) => row.stripeSessionId === sessionId);
  assert.equal(matching.length, 1, "exactly one appointment has this session");
  assert.equal(matching[0].status, "Booked");
  assert.equal(allAppointments().length, countBefore, "no appointment was added");
});
