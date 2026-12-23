// Tests for the Stripe deposit check on /booking-success.
// They use a temporary database (through DB_PATH) and a fake Stripe object,
// so they never touch data/lakeside.db and never call the real Stripe.

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

// ---------- Settings, before any app code is loaded ----------

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "lakeside-tests-"));
process.env.DB_PATH = path.join(tempDir, "test.db");
process.env.SESSION_SECRET = "test-session-secret-that-is-at-least-32-characters";
process.env.STRIPE_SECRET_KEY = "sk_test_fake_key_used_only_by_automatic_tests";
process.env.BASE_URL = "http://localhost:3000";

const realDb = path.resolve(__dirname, "..", "data", "lakeside.db");
assert.notEqual(path.resolve(process.env.DB_PATH), realDb, "Tests must never use data/lakeside.db");

const appointmentService = require("../services/appointmentService");
const paymentService = require("../services/paymentService");
const db = require("../data/db");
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
  db.close();
  fs.rmSync(tempDir, { recursive: true, force: true });
});

let nextSlot = 0;

// A Pending appointment with a Checkout Session in the fake Stripe, as if the
// patient had just pressed "Confirm booking".
function pendingAppointmentWithSession({ paymentStatus }) {
  nextSlot += 1;
  const appointment = appointmentService.createBooking({
    specialty: "ENT",
    doctor: "Dr. Omar Khan",
    appointmentDateTime: `2030-01-0${nextSlot}T10:00`,
    patientName: "Test Patient",
    patientPhone: "+971 50 123 4567",
    patientEmail: `patient${nextSlot}@example.com`,
    status: "Pending",
  });
  const sessionId = `cs_test_fake${nextSlot}`;
  appointmentService.setStripeSessionId(appointment.id, sessionId);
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
  return db.prepare("SELECT id, status, stripeSessionId FROM appointments ORDER BY id").all().map((row) => ({ ...row }));
}

// ---------- The four cases ----------

test("a paid session becomes Booked", async () => {
  const { appointment, sessionId } = pendingAppointmentWithSession({ paymentStatus: "paid" });

  const response = await loadSuccessPage(sessionId);
  const page = await response.text();

  assert.equal(response.status, 200);
  assert.match(page, /Your appointment is booked/);
  assert.equal(appointmentService.getBookingByStripeSessionId(sessionId).status, "Booked");
  assert.ok(
    fakeStripe.calls.some(([name, id]) => name === "retrieve" && id === sessionId),
    "the server must fetch the Checkout Session from Stripe",
  );
  assert.equal(appointment.status, "Pending", "it was Pending before the check");
});

test("an unpaid session stays Pending", async () => {
  const { sessionId } = pendingAppointmentWithSession({ paymentStatus: "unpaid" });

  const response = await loadSuccessPage(sessionId);
  const page = await response.text();

  assert.equal(response.status, 200);
  assert.match(page, /Payment not completed/);
  assert.doesNotMatch(page, /Your appointment is booked/);
  assert.equal(appointmentService.getBookingByStripeSessionId(sessionId).status, "Pending");
});

test("an unknown session id changes nothing", async () => {
  pendingAppointmentWithSession({ paymentStatus: "paid" }); // a paid session that nobody asks about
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
  const { sessionId } = pendingAppointmentWithSession({ paymentStatus: "paid" });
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
