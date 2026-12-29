const express = require("express");
const appointmentService = require("../services/appointmentService");
const paymentService = require("../services/paymentService");
const { requireLogin } = require("../lib/auth");
const { clinicNow, formatDate, formatTime } = require("../lib/clinicTime");

const router = express.Router();

router.use(requireLogin);

// Pending bookings whose deposit was never paid are released before listing.
router.use(async (req, res, next) => {
  await paymentService.releaseUnpaidPending();
  next();
});

// An appointment can be cancelled while it is still booked and hasn't started.
function canCancel(appointment) {
  const now = clinicNow();
  const [date, time] = appointment.appointmentDateTime.split("T");
  const [hours, minutes] = time.split(":").map(Number);
  const isUpcoming = date > now.date || (date === now.date && hours * 60 + minutes > now.minutes);
  return appointment.status === "Booked" && isUpcoming;
}

// Only the logged-in patient's appointments, matched by their account email.
router.get("/", async (req, res) => {
  const appointments = (await appointmentService.getBookingsByEmail(req.user.email)).map((row) => {
    const [date, time] = row.appointmentDateTime.split("T");
    return { ...row, dateLabel: formatDate(date), timeLabel: formatTime(time), canCancel: canCancel(row) };
  });

  const notice = req.session.notice;
  delete req.session.notice;
  res.render("my-appointments", { appointments, notice });
});

router.post("/:id/cancel", async (req, res) => {
  const id = Number(req.params.id);
  // Looked up among the patient's own appointments only, so nobody can cancel
  // someone else's by changing the id in the form.
  const appointment = Number.isInteger(id)
    ? (await appointmentService.getBookingsByEmail(req.user.email)).find((row) => row.id === id)
    : null;

  if (!appointment) {
    req.session.notice = { type: "warning", text: "We couldn’t find that appointment in your account." };
  } else if (!canCancel(appointment)) {
    req.session.notice = {
      type: "warning",
      text: "That appointment can’t be cancelled online because it has already been cancelled or has passed.",
    };
  } else {
    await appointmentService.updateStatus(appointment.id, "Cancelled");
    const [date, time] = appointment.appointmentDateTime.split("T");
    req.session.notice = {
      type: "success",
      text:
        `Your appointment with ${appointment.doctor} on ${formatDate(date)} at ${formatTime(time)} has been cancelled.` +
        (appointment.stripeSessionId
          ? ` Please call us on ${req.app.locals.phone} to arrange the refund of your ${paymentService.DEPOSIT.label} deposit.`
          : ""),
    };
  }
  res.redirect("/my-appointments");
});

module.exports = router;
