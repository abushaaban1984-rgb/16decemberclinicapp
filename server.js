// The app's only entry file, used both locally (npm run dev / npm start) and
// by Vercel. It starts the Express app from app.js on PORT, or 3000.
const fs = require("node:fs");
const path = require("node:path");

// Local settings come from .env when it exists. On Vercel (or any server),
// set them as environment variables instead; those are never overwritten.
const envFile = path.join(__dirname, ".env");
if (fs.existsSync(envFile)) process.loadEnvFile(envFile);

let app;
try {
  app = require("./app");
} catch (error) {
  // A missing setting gets a one-line message; anything else, the full error.
  if (!/^(SESSION_SECRET|DATABASE_URL)\b/.test(error.message)) throw error;
  console.error(error.message);
  process.exit(1);
}

const port = process.env.PORT || 3000;
app.listen(port, () => {
  console.log(`Lakeside Medical Clinic is listening on http://localhost:${port}`);
});

// Vercel uses the exported app to answer requests.
module.exports = app;
