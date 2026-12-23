// All database access for patient accounts lives here. Routes call these
// functions and never touch data/db.js.

const bcrypt = require("bcryptjs");
const db = require("../data/db");

const BCRYPT_COST = 12;
const SQLITE_CONSTRAINT_UNIQUE = 2067;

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

const statements = {
  insert: db.prepare(`
    INSERT INTO users (name, email, passwordHash)
    VALUES (?, ?, ?)
    RETURNING id, name, email, createdAt
  `),
  byEmail: db.prepare(`SELECT * FROM users WHERE email = ?`),
  byId: db.prepare(`SELECT id, name, email, createdAt FROM users WHERE id = ?`),
};

function normaliseEmail(email) {
  return String(email).trim().toLowerCase();
}

// Creates an account and returns it, without the password hash.
async function createUser({ name, email, password }) {
  const passwordHash = await bcrypt.hash(password, BCRYPT_COST);
  try {
    return { ...statements.insert.get(name, normaliseEmail(email), passwordHash) };
  } catch (error) {
    if (error.errcode === SQLITE_CONSTRAINT_UNIQUE) throw new EmailTakenError();
    throw error;
  }
}

// Returns the account, without the password hash, when the email and password
// match; otherwise null.
async function authenticate(email, password) {
  const row = statements.byEmail.get(normaliseEmail(email));
  const matches = await bcrypt.compare(String(password), row ? row.passwordHash : DUMMY_HASH);
  if (!row || !matches) return null;
  return { id: row.id, name: row.name, email: row.email, createdAt: row.createdAt };
}

function getUserById(id) {
  const row = statements.byId.get(id);
  return row ? { ...row } : null;
}

module.exports = { EmailTakenError, createUser, authenticate, getUserById };
