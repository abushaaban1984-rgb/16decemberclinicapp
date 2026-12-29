// The Neon Postgres connection: one shared Pool for the whole app.
// Only the files in services/ should require this file.
//
// Column names are in double quotes everywhere, because Postgres would
// otherwise turn appointmentDateTime into appointmentdatetime.

const { Pool } = require("pg");

if (!process.env.DATABASE_URL) {
  throw new Error(
    "DATABASE_URL is not set. Add your Neon connection string to .env (locally) or to the host's " +
      "environment variables, e.g. DATABASE_URL=postgresql://user:password@host/dbname?sslmode=require",
  );
}

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  max: 5, // Neon also pools connections on its side
  idleTimeoutMillis: 30000,
});

// A dropped idle connection must not crash the app; the Pool replaces it.
pool.on("error", (error) => console.error("Postgres pool error:", error.message));

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS "appointments" (
    "id"                  INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    "specialty"           TEXT NOT NULL,
    "doctor"              TEXT NOT NULL,
    "appointmentDateTime" TEXT NOT NULL, -- clinic (Dubai) local time as text, e.g. 2026-12-23T09:30
    "patientName"         TEXT NOT NULL,
    "patientPhone"        TEXT NOT NULL,
    "patientEmail"        TEXT NOT NULL,
    "status"              TEXT NOT NULL DEFAULT 'Booked',
    "createdAt"           TEXT NOT NULL DEFAULT to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
  );

  -- Columns added after the first release, only if missing.
  ALTER TABLE "appointments" ADD COLUMN IF NOT EXISTS "stripeSessionId" TEXT; -- the deposit's Checkout Session

  -- A doctor can't have two live bookings in the same slot. Every status
  -- holds the slot except Cancelled and Expired (deposit never paid).
  CREATE UNIQUE INDEX IF NOT EXISTS "appointments_slot_taken"
    ON "appointments" ("doctor", "appointmentDateTime")
    WHERE "status" NOT IN ('Cancelled', 'Expired');

  CREATE INDEX IF NOT EXISTS "appointments_by_email" ON "appointments" ("patientEmail");
  CREATE INDEX IF NOT EXISTS "appointments_by_date" ON "appointments" ("appointmentDateTime");

  CREATE UNIQUE INDEX IF NOT EXISTS "appointments_by_stripe_session"
    ON "appointments" ("stripeSessionId")
    WHERE "stripeSessionId" IS NOT NULL;

  -- Patient and admin accounts. Only a bcrypt hash of the password is stored.
  -- Emails are stored in lowercase, so each address can have one account.
  CREATE TABLE IF NOT EXISTS "users" (
    "id"           INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    "name"         TEXT NOT NULL,
    "email"        TEXT NOT NULL UNIQUE,
    "passwordHash" TEXT NOT NULL,
    "createdAt"    TEXT NOT NULL DEFAULT to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
  );

  ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "role" TEXT NOT NULL DEFAULT 'patient'; -- "patient" or "admin"

  -- Login sessions, in the layout connect-pg-simple expects.
  CREATE TABLE IF NOT EXISTS "session" (
    "sid"    VARCHAR NOT NULL COLLATE "default" PRIMARY KEY,
    "sess"   JSON NOT NULL,
    "expire" TIMESTAMP(6) NOT NULL
  );
  CREATE INDEX IF NOT EXISTS "IDX_session_expire" ON "session" ("expire");
`;

const SCHEMA_LOCK_ID = 7202612; // any fixed number, shared by every copy of the app

// Creates every missing table, column and index. It all runs in one
// transaction under an advisory lock, so two copies of the app starting at the
// same moment (as on Vercel) can't trip over each other.
async function createTables() {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock($1)", [SCHEMA_LOCK_ID]);
    await client.query(SCHEMA);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

// Resolves once the tables exist. Every query waits for it first.
const ready = createTables();
ready.catch((error) => console.error("Could not create the database tables:", error.message));

// Runs one query once the tables exist. Always pass values as $1, $2
// parameters, never joined into the SQL text.
async function query(text, params = []) {
  await ready;
  return pool.query(text, params);
}

// The same Pool for connect-pg-simple, but waiting for the tables first.
const sessionPool = { query: (text, params) => query(text, params) };

module.exports = { pool, query, ready, sessionPool };
