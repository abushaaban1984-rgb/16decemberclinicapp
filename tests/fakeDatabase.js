// A fake stand-in for data/db.js, for the automatic tests. It keeps rows in
// memory and answers only the queries the tested code sends, matched by their
// SQL text. Any other query fails the test loudly, so a changed query can't
// slip through untested. It never connects to Neon.

const PG_UNIQUE_VIOLATION = "23505";

function uniqueViolation() {
  const error = new Error("duplicate key value violates unique constraint (fake database)");
  error.code = PG_UNIQUE_VIOLATION;
  return error;
}

function createFakeDatabase() {
  const tables = { appointments: [], users: [] };
  const nextId = { appointments: 1, users: 1 };
  const log = [];

  // The same rule as the real unique index: one live booking per doctor and slot.
  const holdsSlot = (row) => row.status !== "Cancelled" && row.status !== "Expired";
  const slotTaken = (candidate) =>
    holdsSlot(candidate) &&
    tables.appointments.some(
      (row) =>
        row.id !== candidate.id &&
        holdsSlot(row) &&
        row.doctor === candidate.doctor &&
        row.appointmentDateTime === candidate.appointmentDateTime,
    );

  const result = (rows, rowCount = rows.length) => ({ rows: rows.map((row) => ({ ...row })), rowCount });

  const handlers = [
    [
      /^INSERT INTO "appointments" \("specialty", "doctor", "appointmentDateTime", "patientName", "patientPhone", "patientEmail", "status"\) VALUES \(\$1, \$2, \$3, \$4, \$5, \$6, \$7\) RETURNING \*$/,
      ([specialty, doctor, appointmentDateTime, patientName, patientPhone, patientEmail, status]) => {
        const row = {
          id: nextId.appointments,
          specialty,
          doctor,
          appointmentDateTime,
          patientName,
          patientPhone,
          patientEmail,
          status,
          createdAt: new Date().toISOString(),
          stripeSessionId: null,
        };
        if (slotTaken(row)) throw uniqueViolation();
        nextId.appointments += 1;
        tables.appointments.push(row);
        return result([row]);
      },
    ],
    [
      /^SELECT \* FROM "appointments" WHERE "stripeSessionId" = \$1$/,
      ([sessionId]) => result(tables.appointments.filter((row) => row.stripeSessionId === sessionId)),
    ],
    [
      /^SELECT \* FROM "appointments" WHERE "status" = 'Pending' AND "createdAt" < \$1 ORDER BY "id"$/,
      ([before]) => result(tables.appointments.filter((row) => row.status === "Pending" && row.createdAt < before)),
    ],
    [
      /^UPDATE "appointments" SET "stripeSessionId" = \$1 WHERE "id" = \$2$/,
      ([sessionId, id]) => {
        const row = tables.appointments.find((r) => r.id === id);
        if (row) row.stripeSessionId = sessionId;
        return result([], row ? 1 : 0);
      },
    ],
    [
      /^UPDATE "appointments" SET "status" = \$1 WHERE "id" = \$2( AND "status" = \$3)?$/,
      ([status, id, expected]) => {
        const row = tables.appointments.find((r) => r.id === id && (expected === undefined || r.status === expected));
        if (!row) return result([], 0);
        if (slotTaken({ ...row, status })) throw uniqueViolation();
        row.status = status;
        return result([], 1);
      },
    ],
    // Startup: looking for the admin account (ADMIN_PASSWORD isn't set in tests).
    [/^SELECT \* FROM "users" WHERE "email" = \$1$/, ([email]) => result(tables.users.filter((u) => u.email === email))],
  ];

  async function query(text, params = []) {
    const sql = text.replace(/\s+/g, " ").replace(/\( /g, "(").replace(/ \)/g, ")").trim();
    log.push({ sql, params });
    for (const [pattern, handle] of handlers) {
      if (pattern.test(sql)) return handle(params);
    }
    throw new Error(`The fake database doesn't support this query: ${sql}`);
  }

  return {
    // The same shape as data/db.js
    pool: null,
    query,
    ready: () => Promise.resolve(),
    sessionPool: { query },
    // For the tests
    tables,
    log,
  };
}

module.exports = { createFakeDatabase };
