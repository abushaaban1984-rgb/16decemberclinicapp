// All database access for appointments lives here, so the database can be
// swapped later by rewriting this one file. Routes call these functions and
// never touch data/db.js. Every function is async and returns plain objects.
// Values are always passed as $1, $2 parameters, never joined into the SQL.

const db = require("../data/db");

// Pending: saved, waiting for the deposit to be paid.
// Booked: confirmed (deposit paid, or booked before deposits were introduced).
// Expired: the deposit wasn't paid in time, so the slot was released.
// Arrived, Done, No-show: set by clinic staff on the day (admin dashboard).
const STATUSES = ["Pending", "Booked", "Arrived", "Done", "No-show", "Cancelled", "Expired", "Completed"];
// Statuses that hold the doctor's time slot (all but Cancelled and Expired).
const LIVE_STATUSES = STATUSES.filter((status) => status !== "Cancelled" && status !== "Expired");
// Statuses that mean the deposit was paid and the booking went ahead.
const CONFIRMED_STATUSES = ["Booked", "Arrived", "Done", "No-show", "Completed"];
// How many rows searchBookings returns at most.
const SEARCH_LIMIT = 200;
const PG_UNIQUE_VIOLATION = "23505";

// Thrown when the doctor already has a live booking in that slot.
class SlotTakenError extends Error {
  constructor() {
    super("That doctor already has a booking at that time.");
    this.name = "SlotTakenError";
  }
}

// The ids in the database are 32-bit integers; anything else matches nothing.
function isValidId(id) {
  return Number.isSafeInteger(id) && id > 0 && id <= 2147483647;
}

async function one(text, params) {
  const { rows } = await db.query(text, params);
  return rows[0] ? { ...rows[0] } : null;
}

async function many(text, params) {
  const { rows } = await db.query(text, params);
  return rows.map((row) => ({ ...row }));
}

// Saves a booking and returns the saved row, with its id, status and createdAt.
// appointmentDateTime is clinic local time, "YYYY-MM-DDTHH:MM", kept as text so
// it never shifts with time zones. status defaults to "Pending": only a paid
// deposit (see paymentService) makes a booking "Booked".
async function createBooking({ specialty, doctor, appointmentDateTime, patientName, patientPhone, patientEmail, status = "Pending" }) {
  if (!STATUSES.includes(status)) throw new Error(`Unknown status "${status}".`);
  try {
    return await one(
      `INSERT INTO "appointments"
         ("specialty", "doctor", "appointmentDateTime", "patientName", "patientPhone", "patientEmail", "status")
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING *`,
      [specialty, doctor, appointmentDateTime, patientName, patientPhone, patientEmail.toLowerCase(), status],
    );
  } catch (error) {
    if (error.code === PG_UNIQUE_VIOLATION) throw new SlotTakenError();
    throw error;
  }
}

// A patient's bookings, latest appointment first, whatever their status.
async function getBookingsByEmail(email) {
  return many(
    `SELECT * FROM "appointments"
     WHERE "patientEmail" = $1
     ORDER BY "appointmentDateTime" DESC, "id" DESC`,
    [String(email).trim().toLowerCase()],
  );
}

// All bookings on a date ("YYYY-MM-DD"), whatever their status.
// appointmentDateTime is "YYYY-MM-DDTHH:MM", so one day is a simple text range.
async function getBookingsByDate(date) {
  return many(
    `SELECT * FROM "appointments"
     WHERE "appointmentDateTime" >= $1 AND "appointmentDateTime" < $2
     ORDER BY "appointmentDateTime", "doctor"`,
    [`${date}T00:00`, `${date}T24:00`],
  );
}

async function getBookingById(id) {
  if (!isValidId(id)) return null;
  return one(`SELECT * FROM "appointments" WHERE "id" = $1`, [id]);
}

// Appointments matching the filters, latest appointment first, at most
// SEARCH_LIMIT of them. Every filter is optional. date is "YYYY-MM-DD"; text
// matches the patient's name (any case), or their phone number ignoring
// spaces, dashes, brackets and "+".
async function searchBookings({ date = "", doctor = "", status = "", text = "" } = {}) {
  const cleanText = String(text).trim();
  const escaped = cleanText.replace(/[\\%_]/g, (c) => `\\${c}`);
  const digits = cleanText.replace(/\D/g, "");
  return many(
    `SELECT * FROM "appointments"
     WHERE ($1 = '' OR ("appointmentDateTime" >= $1 || 'T00:00' AND "appointmentDateTime" < $1 || 'T24:00'))
       AND ($2 = '' OR "doctor" = $2)
       AND ($3 = '' OR "status" = $3)
       AND ($4 = ''
            OR "patientName" ILIKE $5 ESCAPE '\\'
            OR ($6 <> '' AND regexp_replace("patientPhone", '[[:space:]()+-]', '', 'g') LIKE '%' || $6 || '%'))
     ORDER BY "appointmentDateTime" DESC, "id" DESC
     LIMIT $7`,
    [date, doctor, status, cleanText, `%${escaped}%`, digits.length >= 3 ? digits : "", SEARCH_LIMIT],
  );
}

async function getBookingByStripeSessionId(sessionId) {
  return one(`SELECT * FROM "appointments" WHERE "stripeSessionId" = $1`, [String(sessionId)]);
}

// Pending bookings saved before the given time (an ISO string, UTC).
async function getStalePendingBookings(createdBefore) {
  return many(
    `SELECT * FROM "appointments"
     WHERE "status" = 'Pending' AND "createdAt" < $1
     ORDER BY "id"`,
    [createdBefore],
  );
}

async function setStripeSessionId(id, sessionId) {
  if (!isValidId(id)) return false;
  const result = await db.query(`UPDATE "appointments" SET "stripeSessionId" = $1 WHERE "id" = $2`, [sessionId, id]);
  return result.rowCount > 0;
}

// Returns true when the booking was found and updated. With expectedStatus,
// the change only happens if the booking still has that status, so two
// requests can't both act on the same booking.
async function updateStatus(id, status, expectedStatus) {
  if (!STATUSES.includes(status)) {
    throw new Error(`Unknown status "${status}". Use one of: ${STATUSES.join(", ")}.`);
  }
  if (!isValidId(id)) return false;
  try {
    const result = expectedStatus
      ? await db.query(`UPDATE "appointments" SET "status" = $1 WHERE "id" = $2 AND "status" = $3`, [status, id, expectedStatus])
      : await db.query(`UPDATE "appointments" SET "status" = $1 WHERE "id" = $2`, [status, id]);
    return result.rowCount > 0;
  } catch (error) {
    // e.g. bringing an Expired booking back when someone else has the slot.
    if (error.code === PG_UNIQUE_VIOLATION) throw new SlotTakenError();
    throw error;
  }
}

module.exports = {
  STATUSES,
  LIVE_STATUSES,
  CONFIRMED_STATUSES,
  SEARCH_LIMIT,
  SlotTakenError,
  createBooking,
  getBookingsByEmail,
  getBookingsByDate,
  getBookingById,
  searchBookings,
  getBookingByStripeSessionId,
  getStalePendingBookings,
  setStripeSessionId,
  updateStatus,
};
