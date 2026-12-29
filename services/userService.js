// All database access for patient and admin accounts lives here. Every
// function is async. Routes call these
// functions and never touch data/db.js.

const bcrypt = require("bcryptjs");
const db = require("../data/db");

const BCRYPT_COST = 12;
const PG_UNIQUE_VIOLATION = "23505";

// Compared against when no account has the email, so a wrong email takes as
// long to reject as a wrong password.
const DUMMY_HASH = bcrypt.hashSync("not-a-real-password", BCRYPT_COST);

// Thrown by createUser when an account already uses the email address.
class EmailTakenError extends Error {
  constructor() {
    super("An account with this email address already exists.");
    this.name = "EmailTakenError";
  }
}

// The columns returned for an account: never the password hash.
const PUBLIC_COLUMNS = `"id", "name", "email", "role", "createdAt"`;

async function findByEmail(email) {
  const { rows } = await db.query(`SELECT * FROM "users" WHERE "email" = $1`, [email]);
  return rows[0] || null;
}

async function insertUser(name, email, passwordHash, role) {
  const { rows } = await db.query(
    `INSERT INTO "users" ("name", "email", "passwordHash", "role")
     VALUES ($1, $2, $3, $4)
     RETURNING ${PUBLIC_COLUMNS}`,
    [name, email, passwordHash, role],
  );
  return { ...rows[0] };
}

function normaliseEmail(email) {
  return String(email).trim().toLowerCase();
}

// Creates an account and returns it, without the password hash.
async function createUser({ name, email, password }) {
  const passwordHash = await bcrypt.hash(password, BCRYPT_COST);
  try {
    return await insertUser(name, normaliseEmail(email), passwordHash, "patient");
  } catch (error) {
    if (error.code === PG_UNIQUE_VIOLATION) throw new EmailTakenError();
    throw error;
  }
}

// Returns the account, without the password hash, when the email and password
// match; otherwise null.
async function authenticate(email, password) {
  const row = await findByEmail(normaliseEmail(email));
  const matches = await bcrypt.compare(String(password), row ? row.passwordHash : DUMMY_HASH);
  if (!row || !matches) return null;
  return { id: row.id, name: row.name, email: row.email, role: row.role, createdAt: row.createdAt };
}

// Creates the admin account on startup if no account has the admin email yet.
// The password comes from ADMIN_PASSWORD and is stored only as a bcrypt hash.
// An existing account is never changed. Returns what happened, for the log.
async function ensureAdminUser({ email, password, name = "Clinic Admin" }) {
  const normalised = normaliseEmail(email);
  const existing = await findByEmail(normalised);
  if (existing) {
    return existing.role === "admin"
      ? "exists"
      : `an account with ${normalised} already exists as a ${existing.role}, so it was not made an admin`;
  }
  if (!password) return "ADMIN_PASSWORD is not set, so no admin account was created";
  const passwordHash = await bcrypt.hash(password, BCRYPT_COST);
  try {
    await insertUser(name, normalised, passwordHash, "admin");
    return "created";
  } catch (error) {
    // Another copy of the app created it at the same moment.
    if (error.code === PG_UNIQUE_VIOLATION) return "exists";
    throw error;
  }
}

async function getUserById(id) {
  if (!Number.isSafeInteger(id) || id <= 0 || id > 2147483647) return null;
  const { rows } = await db.query(`SELECT ${PUBLIC_COLUMNS} FROM "users" WHERE "id" = $1`, [id]);
  return rows[0] ? { ...rows[0] } : null;
}

module.exports = { EmailTakenError, createUser, authenticate, ensureAdminUser, getUserById };
