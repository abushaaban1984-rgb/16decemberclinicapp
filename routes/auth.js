const express = require("express");
const userService = require("../services/userService");
const { safeNextPath } = require("../lib/auth");
const { cleanText, emailError, nameError, passwordError, PASSWORD_MIN_LENGTH } = require("../lib/validation");

const router = express.Router();

// Starts a fresh session for the patient. A new session id on every login
// stops anyone who knew the old id from riding along.
function logIn(req, user, done) {
  req.session.regenerate((error) => {
    if (error) return done(error);
    req.session.userId = user.id;
    req.session.save(done);
  });
}

function renderRegister(res, values = {}, errors = {}) {
  res.render("register", {
    values: { name: "", email: "", ...values },
    errors,
    next: values.next || "",
    passwordMinLength: PASSWORD_MIN_LENGTH,
  });
}

function renderLogin(res, values = {}, error = null) {
  res.render("login", { values: { email: "", ...values }, error, next: values.next || "" });
}

// ---------- Register ----------

router.get("/register", (req, res) => {
  if (req.user) return res.redirect("/my-appointments");
  renderRegister(res, { next: req.query.next });
});

router.post("/register", async (req, res, next) => {
  const values = {
    name: cleanText(req.body.name),
    email: cleanText(req.body.email).toLowerCase(),
    next: req.body.next,
  };
  const password = typeof req.body.password === "string" ? req.body.password : "";
  const confirm = typeof req.body.confirmPassword === "string" ? req.body.confirmPassword : "";

  const errors = {};
  const nameProblem = nameError(values.name);
  if (nameProblem) errors.name = nameProblem;
  const emailProblem = emailError(values.email);
  if (emailProblem) errors.email = emailProblem;
  const passwordProblem = passwordError(password);
  if (passwordProblem) errors.password = passwordProblem;
  else if (password !== confirm) errors.confirmPassword = "The passwords don’t match.";

  if (Object.keys(errors).length > 0) {
    res.status(400);
    return renderRegister(res, values, errors);
  }

  try {
    const user = await userService.createUser({ name: values.name, email: values.email, password });
    logIn(req, user, (error) => (error ? next(error) : res.redirect(safeNextPath(values.next))));
  } catch (error) {
    if (!(error instanceof userService.EmailTakenError)) return next(error);
    res.status(409);
    renderRegister(res, values, { email: "An account with this email already exists. Please log in instead." });
  }
});

// ---------- Log in ----------

router.get("/login", (req, res) => {
  if (req.user) {
    const fallback = req.user.role === "admin" ? "/admin" : "/my-appointments";
    return res.redirect(req.query.next ? safeNextPath(req.query.next) : fallback);
  }
  renderLogin(res, { next: req.query.next });
});

router.post("/login", async (req, res, next) => {
  const values = { email: cleanText(req.body.email).toLowerCase(), next: req.body.next };
  const password = typeof req.body.password === "string" ? req.body.password : "";

  if (!values.email || !password) {
    res.status(400);
    return renderLogin(res, values, "Please enter your email address and password.");
  }

  try {
    // On a fresh start the admin account may still be being created.
    await req.app.locals.adminReady();
    const user = await userService.authenticate(values.email, password);
    if (!user) {
      res.status(401);
      return renderLogin(res, values, "That email address and password don’t match. Please try again.");
    }
    // Without a page to return to, admins go to the dashboard.
    const destination = values.next ? safeNextPath(values.next) : user.role === "admin" ? "/admin" : "/my-appointments";
    logIn(req, user, (error) => (error ? next(error) : res.redirect(destination)));
  } catch (error) {
    next(error);
  }
});

// ---------- Log out ----------

// A POST, so another site can't log patients out with a link or an image.
router.post("/logout", (req, res, next) => {
  req.session.destroy((error) => {
    if (error) return next(error);
    res.clearCookie("lakeside.sid");
    res.redirect("/");
  });
});

module.exports = router;
