const fs = require("node:fs");
const path = require("node:path");

// Local settings such as SESSION_SECRET and STRIPE_SECRET_KEY come from .env
// when it exists. On a server, set them as environment variables instead.
// Variables that are already set are not overwritten.
const envFile = path.join(__dirname, ".env");
if (fs.existsSync(envFile)) process.loadEnvFile(envFile);

let app;
try {
  app = require("./app");
} catch (error) {
  // A missing setting gets a one-line message; anything else, the full error.
  if (!error.message.startsWith("SESSION_SECRET")) throw error;
  console.error(error.message);
  process.exit(1);
}

const port = process.env.PORT || 3000;
app.listen(port, () => {
  console.log(`Lakeside Medical Clinic is listening on http://localhost:${port}`);
});
