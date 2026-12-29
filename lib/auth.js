const userService = require("../services/userService");

// Puts the logged-in patient (or null) on req.user and res.locals.currentUser,
// so every view can show the right navbar links.
async function loadCurrentUser(req, res, next) {
  const userId = req.session && req.session.userId;
  req.user = userId ? await userService.getUserById(userId) : null;
  // The account was removed while the patient was logged in.
  if (userId && !req.user) delete req.session.userId;
  res.locals.currentUser = req.user;
  next();
}

// Sends visitors who aren't logged in to the login page, then back here.
function requireLogin(req, res, next) {
  if (req.user) return next();
  res.redirect(`/login?next=${encodeURIComponent(req.originalUrl)}`);
}

// Lets only logged-in admins through. Used on every /admin page and button,
// so the check always happens on the server.
function requireAdmin(req, res, next) {
  if (!req.user) return res.redirect(`/login?next=${encodeURIComponent(req.originalUrl)}`);
  if (req.user.role === "admin") return next();
  res.status(403).render("forbidden");
}

// Only paths on this site may be used as a "next" redirect, never another site.
function safeNextPath(value) {
  if (typeof value !== "string" || !value.startsWith("/") || value.startsWith("//") || value.includes("\\")) {
    return "/my-appointments";
  }
  return value;
}

module.exports = { loadCurrentUser, requireLogin, requireAdmin, safeNextPath };
