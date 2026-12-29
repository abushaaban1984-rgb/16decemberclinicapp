// Keeps express-session login sessions in the SQLite database instead of in
// memory, so patients stay logged in when the server restarts or redeploys.
// No extra package: it uses the same node:sqlite database as everything else.

const session = require("express-session");
const db = require("../data/db");

const ONE_DAY_MS = 24 * 60 * 60 * 1000;
const CLEANUP_EVERY_MS = 60 * 60 * 1000; // remove expired sessions hourly

const statements = {
  get: db.prepare(`SELECT data FROM sessions WHERE sid = ? AND expiresAt > ?`),
  set: db.prepare(`
    INSERT INTO sessions (sid, data, expiresAt) VALUES (?, ?, ?)
    ON CONFLICT (sid) DO UPDATE SET data = excluded.data, expiresAt = excluded.expiresAt
  `),
  touch: db.prepare(`UPDATE sessions SET expiresAt = ? WHERE sid = ?`),
  destroy: db.prepare(`DELETE FROM sessions WHERE sid = ?`),
  removeExpired: db.prepare(`DELETE FROM sessions WHERE expiresAt <= ?`),
};

// When the session's cookie runs out, or in a day if it has no end date.
function expiryOf(sess) {
  const expires = sess && sess.cookie && sess.cookie.expires;
  const time = expires ? new Date(expires).getTime() : NaN;
  return Number.isFinite(time) ? time : Date.now() + ONE_DAY_MS;
}

class SqliteSessionStore extends session.Store {
  constructor() {
    super();
    this.cleanup = setInterval(() => this.removeExpired(), CLEANUP_EVERY_MS);
    this.cleanup.unref(); // never keeps the process alive on its own
  }

  get(sid, callback) {
    try {
      const row = statements.get.get(sid, Date.now());
      callback(null, row ? JSON.parse(row.data) : null);
    } catch (error) {
      callback(error);
    }
  }

  set(sid, sess, callback = () => {}) {
    try {
      statements.set.run(sid, JSON.stringify(sess), expiryOf(sess));
      callback(null);
    } catch (error) {
      callback(error);
    }
  }

  touch(sid, sess, callback = () => {}) {
    try {
      statements.touch.run(expiryOf(sess), sid);
      callback(null);
    } catch (error) {
      callback(error);
    }
  }

  destroy(sid, callback = () => {}) {
    try {
      statements.destroy.run(sid);
      callback(null);
    } catch (error) {
      callback(error);
    }
  }

  removeExpired() {
    try {
      statements.removeExpired.run(Date.now());
    } catch (error) {
      console.error("Could not remove expired sessions:", error.message);
    }
  }
}

module.exports = SqliteSessionStore;
