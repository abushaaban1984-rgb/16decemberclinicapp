// The Express app, without starting it: server.js starts it, and the tests
// load it directly. Settings come from process.env, so load .env (or set the
// environment) before requiring this file.

const path = require("node:path");
const express = require("express");
const session = require("express-session");

const { createSessionStore } = require("./services/sessionStore");
const userService = require("./services/userService");
const { loadCurrentUser } = require("./lib/auth");
const adminRouter = require("./routes/admin");
const authRouter = require("./routes/auth");
const bookingRouter = require("./routes/booking");
const myAppointmentsRouter = require("./routes/myAppointments");

if (!process.env.SESSION_SECRET || process.env.SESSION_SECRET.length < 32) {
  throw new Error("SESSION_SECRET must be set to a random value of at least 32 characters (in .env or the environment).");
}

const app = express();

// The admin account: created on startup if missing, with the password from
// ADMIN_PASSWORD (in .env locally, or the host's environment variables).
// If the database can't be reached, the next login tries again.
const ADMIN_EMAIL = process.env.ADMIN_EMAIL || "admin@lakeside.local";
let adminChecked = null;
function adminReady() {
  if (!adminChecked) {
    adminChecked = userService
      .ensureAdminUser({ email: ADMIN_EMAIL, password: process.env.ADMIN_PASSWORD })
      .then((result) => {
        if (result === "created") console.log(`Admin account created: ${ADMIN_EMAIL}`);
        else if (result !== "exists") console.warn(`Admin account: ${result}.`);
      })
      .catch((error) => {
        adminChecked = null;
        console.error("Could not create the admin account:", error.message);
      });
  }
  return adminChecked;
}
app.locals.adminReady = adminReady;
adminReady();

// Shown on every page.
app.locals.clinicName = "Lakeside Medical Clinic";
app.locals.area = "JLT, Dubai";
app.locals.address = "Cluster X, JLT, Dubai";
app.locals.phone = "+971 4 000 0000";

// On Vercel, its proxy sits in front of the app and handles HTTPS, so trust it
// and only send the login cookie over HTTPS. Elsewhere behind such a proxy,
// set TRUST_PROXY=1.
const onVercel = Boolean(process.env.VERCEL);
if (onVercel) app.set("trust proxy", 1);
else if (process.env.TRUST_PROXY) app.set("trust proxy", Number(process.env.TRUST_PROXY) || process.env.TRUST_PROXY);

app.set("view engine", "ejs");
app.set("views", path.join(__dirname, "views"));
app.use(express.static(path.join(__dirname, "public")));
app.use(express.urlencoded({ extended: false }));
app.use(
  session({
    name: "lakeside.sid",
    secret: process.env.SESSION_SECRET,
    store: createSessionStore(), // in Neon
    resave: false,
    saveUninitialized: false,
    cookie: {
      httpOnly: true,
      sameSite: "lax", // the cookie isn't sent with forms posted from other sites
      secure: onVercel ? true : "auto", // always on Vercel; locally, whenever the request came over HTTPS
      maxAge: 7 * 24 * 60 * 60 * 1000, // 7 days
    },
  }),
);
app.use(loadCurrentUser);

app.get("/", (req, res) => {
  res.render("index");
});

app.use("/", authRouter);
app.use("/booking", bookingRouter);
app.get("/booking-success", bookingRouter.bookingSuccess);
app.use("/my-appointments", myAppointmentsRouter);
app.use("/admin", adminRouter);

// ---------- Friendly error pages ----------

// No route matched.
app.use((req, res) => {
  res.status(404).render("error", { currentUser: res.locals.currentUser || null, notFound: true });
});

// Something went wrong. The real error is logged on the server only; visitors
// see a friendly page that never includes the error's details.
// eslint-disable-next-line no-unused-vars
app.use((error, req, res, next) => {
  const reference = Math.random().toString(36).slice(2, 8).toUpperCase();
  console.error(`[error ${reference}] ${req.method} ${req.originalUrl}`, error);
  if (res.headersSent) return;
  res.status(error.status >= 400 && error.status < 500 ? error.status : 500);
  res.render("error", { currentUser: res.locals.currentUser || null, notFound: false, reference }, (renderError, html) => {
    if (renderError) {
      console.error(`[error ${reference}] could not show the error page`, renderError);
      return res.type("text").send(`Sorry, something went wrong. Please try again. (Reference ${reference})`);
    }
    res.send(html);
  });
});

module.exports = app;
