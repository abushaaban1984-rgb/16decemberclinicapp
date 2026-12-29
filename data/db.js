const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");

// Only the files in services/ should require this file.

// DB_PATH wins when set. On Vercel the code folder is read-only, so the
// database goes in the temporary folder, which Vercel wipes from time to time:
// there, bookings and logins do not last.
function defaultDbPath() {
  if (process.env.VERCEL) return path.join(os.tmpdir(), "lakeside.db");
  return path.join(__dirname, "lakeside.db");
}

const dbPath = process.env.DB_PATH ? path.resolve(process.env.DB_PATH) : defaultDbPath();

if (dbPath !== ":memory:") fs.mkdirSync(path.dirname(dbPath), { recursive: true });

const db = new DatabaseSync(dbPath);

db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA busy_timeout = 5000;

  CREATE TABLE IF NOT EXISTS appointments (
    id                  INTEGER PRIMARY KEY AUTOINCREMENT,
    specialty           TEXT NOT NULL,
    doctor              TEXT NOT NULL,
    appointmentDateTime TEXT NOT NULL, -- clinic (Dubai) local time, e.g. 2026-12-23T09:30
    patientName         TEXT NOT NULL,
    patientPhone        TEXT NOT NULL,
    patientEmail        TEXT NOT NULL,
    status              TEXT NOT NULL DEFAULT 'Booked',
    createdAt           TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  );

  -- A doctor can't have two live bookings in the same slot. Booked and
  -- Pending (awaiting the deposit) hold the slot; Cancelled and Expired free it.
  -- This replaces an older index that only freed Cancelled slots.
  DROP INDEX IF EXISTS appointments_one_per_slot;
  CREATE UNIQUE INDEX IF NOT EXISTS appointments_one_live_per_slot
    ON appointments (doctor, appointmentDateTime)
    WHERE status IN ('Booked', 'Pending');

  CREATE INDEX IF NOT EXISTS appointments_by_email ON appointments (patientEmail);

  -- Patient accounts. Only a bcrypt hash of the password is stored. Emails
  -- are stored in lowercase, so each address can have one account.
  CREATE TABLE IF NOT EXISTS users (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    name         TEXT NOT NULL,
    email        TEXT NOT NULL UNIQUE,
    passwordHash TEXT NOT NULL,
    createdAt    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  );

  -- Login sessions, so patients stay logged in across restarts and redeploys.
  -- expiresAt is in milliseconds since 1970.
  CREATE TABLE IF NOT EXISTS sessions (
    sid       TEXT PRIMARY KEY,
    data      TEXT NOT NULL,
    expiresAt INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS sessions_by_expiry ON sessions (expiresAt);
`);

// Columns added after the first release. Each is added only if it is missing,
// so existing databases keep their bookings.
function addColumnIfMissing(table, column, definition) {
  const columns = db.prepare(`PRAGMA table_info(${table})`).all();
  if (!columns.some((c) => c.name === column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
}

// The Stripe Checkout Session for the booking's deposit.
addColumnIfMissing("appointments", "stripeSessionId", "TEXT");
db.exec(`
  CREATE UNIQUE INDEX IF NOT EXISTS appointments_by_stripe_session
    ON appointments (stripeSessionId)
    WHERE stripeSessionId IS NOT NULL;
`);

module.exports = db;
