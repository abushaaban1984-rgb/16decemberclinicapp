// Field checks shared by the booking and account forms.

// Trims and collapses runs of spaces; anything that isn't a string becomes "".
function cleanText(value) {
  return typeof value === "string" ? value.trim().replace(/\s+/g, " ") : "";
}

// Returns an error message, or null when the email address looks valid.
function emailError(email) {
  if (!email) return "Please enter an email address.";
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))
    return "Please enter a valid email address, for example name@example.com.";
  return null;
}

// Returns an error message, or null when the name looks valid. "what" names
// the field in the "please enter" message.
function nameError(name, what = "your full name") {
  if (!name) return `Please enter ${what}.`;
  if (name.length < 2 || name.length > 100) return "The name must be between 2 and 100 characters.";
  if (!/^[\p{L}\p{M}' .-]+$/u.test(name))
    return "The name can contain letters, spaces, hyphens, apostrophes and full stops only.";
  return null;
}

// bcrypt only uses the first 72 bytes of a password, so longer ones are refused
// rather than silently cut short.
const PASSWORD_MIN_LENGTH = 8;
const PASSWORD_MAX_BYTES = 72;

function passwordError(password) {
  if (typeof password !== "string" || password.length === 0) return "Please choose a password.";
  if (password.length < PASSWORD_MIN_LENGTH)
    return `Your password must be at least ${PASSWORD_MIN_LENGTH} characters long.`;
  if (Buffer.byteLength(password, "utf8") > PASSWORD_MAX_BYTES) return "Your password is too long. Please use up to 72 characters.";
  return null;
}

module.exports = { cleanText, emailError, nameError, passwordError, PASSWORD_MIN_LENGTH };
