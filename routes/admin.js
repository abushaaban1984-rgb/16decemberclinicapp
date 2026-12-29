const express = require("express");
const appointmentService = require("../services/appointmentService");
const { requireAdmin } = require("../lib/auth");
const { DOCTORS } = require("../lib/clinicData");
const { clinicNow, parseDate, formatDate, formatTime } = require("../lib/clinicTime");

const router = express.Router();

// Every /admin page and button goes through this first.
router.use(requireAdmin);

// The status buttons staff can press, in the order they are shown.
const ADMIN_ACTIONS = ["Arrived", "Done", "No-show", "Cancelled"];

function withLabels(row) {
  const [date, time] = row.appointmentDateTime.split("T");
  return { ...row, date, time, dateLabel: formatDate(date), timeLabel: formatTime(time) };
}

// Reads the "All appointments" filters from the query string, keeping only
// values that make sense.
function readFilters(query) {
  const text = (value) => (typeof value === "string" ? value.trim() : "");
  const date = text(query.date);
  const doctor = text(query.doctor);
  const status = text(query.status);
  return {
    date: parseDate(date) ? date : "",
    doctor: DOCTORS.some((d) => d.name === doctor) ? doctor : "",
    status: appointmentService.STATUSES.includes(status) ? status : "",
    text: text(query.q).slice(0, 100),
  };
}

// Only /admin addresses may be returned to after pressing a button.
function safeAdminPath(value) {
  return typeof value === "string" && /^\/admin(?:[/?]|$)/.test(value) && !value.includes("\\") ? value : "/admin";
}

router.get("/", async (req, res) => {
  const now = clinicNow();

  // Today in Dubai, grouped by doctor in the clinic's doctor order. Bookings
  // whose deposit was never paid (Expired) are left out.
  const today = (await appointmentService.getBookingsByDate(now.date))
    .filter((row) => row.status !== "Expired")
    .map(withLabels);
  const todayByDoctor = DOCTORS.map((doctor) => ({
    doctor,
    appointments: today.filter((row) => row.doctor === doctor.name),
  })).filter((group) => group.appointments.length > 0);
  const todayActive = today.filter((row) => row.status !== "Cancelled").length;

  const filters = readFilters(req.query);
  const results = (await appointmentService.searchBookings(filters)).map(withLabels);

  const notice = req.session.adminNotice;
  delete req.session.adminNotice;

  res.render("admin", {
    todayLabel: formatDate(now.date),
    today,
    todayActive,
    todayByDoctor,
    filters,
    results,
    resultLimit: appointmentService.SEARCH_LIMIT,
    doctors: DOCTORS,
    statuses: appointmentService.STATUSES,
    actions: ADMIN_ACTIONS,
    notice,
    returnTo: req.originalUrl,
  });
});

// A status button: Arrived, Done, No-show or Cancelled.
router.post("/appointments/:id/status", async (req, res) => {
  const id = Number(req.params.id);
  const status = req.body.status;
  const appointment = Number.isInteger(id) ? await appointmentService.getBookingById(id) : null;

  if (!appointment) {
    req.session.adminNotice = { type: "warning", text: "That appointment doesn’t exist." };
  } else if (!ADMIN_ACTIONS.includes(status)) {
    req.session.adminNotice = { type: "warning", text: "That isn’t a status you can set here." };
  } else {
    try {
      await appointmentService.updateStatus(appointment.id, status);
      const { timeLabel, dateLabel } = withLabels(appointment);
      req.session.adminNotice = {
        type: "success",
        text: `#${appointment.id} ${appointment.patientName} (${appointment.doctor}, ${dateLabel} at ${timeLabel}) is now ${status}.`,
      };
    } catch (error) {
      if (!(error instanceof appointmentService.SlotTakenError)) throw error;
      // e.g. bringing back a cancelled appointment whose time was rebooked.
      req.session.adminNotice = {
        type: "warning",
        text: `#${appointment.id} can’t be set to ${status}: ${appointment.doctor} has another booking at that time.`,
      };
    }
  }
  res.redirect(303, safeAdminPath(req.body.returnTo));
});

module.exports = router;
