// All database access for appointments lives here, so the database can be
// swapped later by rewriting this one file. Routes call these functions and
// never touch data/db.js.

const db = require("../data/db");

// Pending: saved, waiting for the deposit to be paid.
// Booked: confirmed (deposit paid, or booked before deposits were introduced).
// Expired: the deposit wasn't paid in time, so the slot was released.
const STATUSES = ["Pending", "Booked", "Cancelled", "Expired", "Completed"];
// Statuses that hold the doctor's time slot.
const LIVE_STATUSES = ["Booked", "Pending"];
const SQLITE_CONSTRAINT_UNIQUE = 2067;

// Thrown when the doctor already has a live booking in that slot.
class SlotTakenError extends Error {
  constructor() {
    super("That doctor already has a booking at that time.");
    this.name = "SlotTakenError";
  }
}

function copy(row) {
  return row ? { ...row } : null;
}

const statements = {
  insert: db.prepare(`
    INSERT INTO appointments
      (specialty, doctor, appointmentDateTime, patientName, patientPhone, patientEmail, status)
    VALUES
      (:specialty, :doctor, :appointmentDateTime, :patientName, :patientPhone, :patientEmail, :status)
    RETURNING *
  `),
  byEmail: db.prepare(`
    SELECT * FROM appointments
    WHERE patientEmail = ?
    ORDER BY appointmentDateTime DESC, id DESC
  `),
  // appointmentDateTime is "YYYY-MM-DDTHH:MM", so one day is a simple range.
  byDate: db.prepare(`
    SELECT * FROM appointments
    WHERE appointmentDateTime >= ? AND appointmentDateTime < ?
    ORDER BY appointmentDateTime, doctor
  `),
  byStripeSession: db.prepare(`SELECT * FROM appointments WHERE stripeSessionId = ?`),
  stalePending: db.prepare(`
    SELECT * FROM appointments
    WHERE status = 'Pending' AND createdAt < ?
    ORDER BY id
  `),
  updateStatus: db.prepare(`UPDATE appointments SET status = ? WHERE id = ?`),
  updateStatusIf: db.prepare(`UPDATE appointments SET status = ? WHERE id = ? AND status = ?`),
  setStripeSession: db.prepare(`UPDATE appointments SET stripeSessionId = ? WHERE id = ?`),
};

// Saves a booking and returns the saved row, with its id, status and createdAt.
// appointmentDateTime is clinic local time, "YYYY-MM-DDTHH:MM". status defaults
// to "Pending": only a paid deposit (see paymentService) makes a booking "Booked".
function createBooking({ specialty, doctor, appointmentDateTime, patientName, patientPhone, patientEmail, status = "Pending" }) {
  if (!STATUSES.includes(status)) throw new Error(`Unknown status "${status}".`);
  try {
    return copy(
      statements.insert.get({
        specialty,
        doctor,
        appointmentDateTime,
        patientName,
        patientPhone,
        patientEmail: patientEmail.toLowerCase(),
        status,
      }),
    );
  } catch (error) {
    if (error.errcode === SQLITE_CONSTRAINT_UNIQUE) throw new SlotTakenError();
    throw error;
  }
}

// A patient's bookings, latest appointment first, whatever their status.
function getBookingsByEmail(email) {
  return statements.byEmail.all(String(email).trim().toLowerCase()).map(copy);
}

// All bookings on a date ("YYYY-MM-DD"), whatever their status.
function getBookingsByDate(date) {
  return statements.byDate.all(`${date}T00:00`, `${date}T24:00`).map(copy);
}

function getBookingByStripeSessionId(sessionId) {
  return copy(statements.byStripeSession.get(String(sessionId)));
}

// Pending bookings saved before the given time (an ISO string, UTC).
function getStalePendingBookings(createdBefore) {
  return statements.stalePending.all(createdBefore).map(copy);
}

function setStripeSessionId(id, sessionId) {
  return statements.setStripeSession.run(sessionId, id).changes > 0;
}

// Returns true when the booking was found and updated. With expectedStatus,
// the change only happens if the booking still has that status, so two
// requests can't both act on the same booking.
function updateStatus(id, status, expectedStatus) {
  if (!STATUSES.includes(status)) {
    throw new Error(`Unknown status "${status}". Use one of: ${STATUSES.join(", ")}.`);
  }
  try {
    const result = expectedStatus
      ? statements.updateStatusIf.run(status, id, expectedStatus)
      : statements.updateStatus.run(status, id);
    return result.changes > 0;
  } catch (error) {
    // Bringing an Expired booking back to Booked when someone else has the slot.
    if (error.errcode === SQLITE_CONSTRAINT_UNIQUE) throw new SlotTakenError();
    throw error;
  }
}

module.exports = {
  STATUSES,
  LIVE_STATUSES,
  SlotTakenError,
  createBooking,
  getBookingsByEmail,
  getBookingsByDate,
  getBookingByStripeSessionId,
  getStalePendingBookings,
  setStripeSessionId,
  updateStatus,
};
