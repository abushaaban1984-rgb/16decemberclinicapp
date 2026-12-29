// Login sessions are kept in Neon with connect-pg-simple, on the app's shared
// Pool, so patients stay logged in across restarts and on every copy of the
// app. The "session" table is created in data/db.js, not by connect-pg-simple.

const session = require("express-session");
const connectPgSimple = require("connect-pg-simple");
const db = require("../data/db");

const PgStore = connectPgSimple(session);

function createSessionStore() {
  return new PgStore({
    pool: db.sessionPool, // the shared Pool, waiting until the tables exist
    tableName: "session",
    createTableIfMissing: false,
    pruneSessionInterval: 60 * 60, // remove expired sessions about once an hour
  });
}

module.exports = { createSessionStore };
