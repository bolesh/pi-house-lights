// Forgot the password: run on the Pi, then restart the app and create a new one. Themes and schedules are not touched.
// node app/tools/reset-password.mjs <data folder>
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
const dir = process.argv[2];
if (!dir || !existsSync(join(dir, "login.json"))) { console.error("No login.json in that folder."); process.exit(1); }
rmSync(join(dir, "login.json"));
console.log("Password removed. Restart the app, open it, and create a new one right away.");
