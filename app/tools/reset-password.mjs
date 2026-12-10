// Forgot the password: run on the Pi, then restart the app and create a new one with the new setup code. Themes and schedules are not touched.
// node app/tools/reset-password.mjs <data folder>
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
const dir = process.argv[2];
if (!dir || !existsSync(join(dir, "login.json"))) { console.error("No login.json in that folder."); process.exit(1); }
rmSync(join(dir, "login.json"));
console.log("Password removed. Restart the app (sudo systemctl restart pi-house-lights), then open it and create a new one.\nIt asks for the setup code: after the restart, see it with: cat " + join(dir, "setup-code.txt"));
