// The Express app, without starting it: server.js starts it, and the tests
// load it directly. Settings come from process.env, so load .env (or set the
// environment) before requiring this file.

const path = require("node:path");
const express = require("express");
const session = require("express-session");

const SqliteSessionStore = require("./services/sessionStore");
const { loadCurrentUser } = require("./lib/auth");
const authRouter = require("./routes/auth");
const bookingRouter = require("./routes/booking");
const myAppointmentsRouter = require("./routes/myAppointments");

if (!process.env.SESSION_SECRET || process.env.SESSION_SECRET.length < 32) {
  throw new Error("SESSION_SECRET must be set to a random value of at least 32 characters (in .env or the environment).");
}

const app = express();

// Shown on every page.
app.locals.clinicName = "Lakeside Medical Clinic";
app.locals.area = "JLT, Dubai";
app.locals.address = "Cluster X, JLT, Dubai";
app.locals.phone = "+971 4 000 0000";

// Behind a proxy that handles HTTPS, set TRUST_PROXY=1 so login cookies are
// marked secure.
// Vercel always sits in front of the app and handles HTTPS.
if (process.env.TRUST_PROXY) app.set("trust proxy", Number(process.env.TRUST_PROXY) || process.env.TRUST_PROXY);
else if (process.env.VERCEL) app.set("trust proxy", 1);

app.set("view engine", "ejs");
app.set("views", path.join(__dirname, "views"));
app.use(express.static(path.join(__dirname, "public")));
app.use(express.urlencoded({ extended: false }));
app.use(
  session({
    name: "lakeside.sid",
    secret: process.env.SESSION_SECRET,
    store: new SqliteSessionStore(),
    resave: false,
    saveUninitialized: false,
    cookie: {
      httpOnly: true,
      sameSite: "lax", // the cookie isn't sent with forms posted from other sites
      secure: "auto", // secure whenever the request came over HTTPS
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

module.exports = app;
