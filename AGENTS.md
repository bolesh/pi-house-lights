# Guide For AI Coding Tools (And People)

Pi House Lights runs holiday lights from a Raspberry Pi with a web app for phones. Read this before changing anything.

## Layout
1. `app/server/main.mjs` starts everything. `web.mjs` is the web server and its API (`/api/...`), `store.mjs` saves and checks everything in `data/app/app.json`, `director.mjs` decides what plays now (schedules, holidays, hand changes), `player.mjs` sends frames to the lights about 8 times a second.
2. `app/server/drivers/` has one driver per kind of light. Read `app/server/drivers/README.md` before adding or changing one. The kinds and their settings are listed in `app/shared/kinds.js`.
3. `app/shared/` is used by both the server and the page: `engine.js` (themes to colors), `schedule.js` (what plays when), `holidays.js`, `kinds.js`.
4. `app/web/` is the whole page: `index.html`, `app.css`, `app.js` (no build step, no framework). There is no built-in house: the viewer uploads a `house.json` (made-up examples in `examples/`) and traces each light's route on it (Where It Hangs).
5. `app/test/` has the tests (`node --test app/test/*.test.mjs`). `app/tools/` has small command-line tools (check a house drawing, reset the password).
6. `docs/` is for people setting up the app; `setup/` has the Pi install script.

## Rules
1. **No outside packages.** Plain Node.js 20+ only, so the app installs with one command. No build step for the page.
2. **Never change a real light without the person's OK.** Run with `--pretend` while developing (`node app/server/main.mjs --pretend --data <empty folder>`). Every action in a running app on real lights changes the real lights.
3. **Drivers send nothing until the app calls them**, and only to the light the person set up. Only a Find button may search the network.
4. **Run the tests** after every change: `node --test app/test/*.test.mjs`. Add tests for new behavior, with pretend lights or a pretend light protocol (see `app/test/drivers.test.mjs`).
5. **Home network only.** Keep the login on every API call, the home-address check and the fixed list of served files in `web.mjs`. Never add a way to reach the app from the internet.
6. **Writing on the page:** Title Case For Buttons And Headings, times like 5 PM - 11 PM, plain words a non-technical person understands, no em dashes.
7. **Keep data safe:** `store.mjs` checks everything before saving and keeps backups. A change to what is saved must still load older `app.json` files.
8. Secrets (like a Tuya Local Key) are never sent back to the page; see `forPage` in `app/shared/kinds.js`.

## Common Jobs
1. **A new kind of light:** follow `app/server/drivers/README.md` (driver file, `kinds.js` entry, one line in `drivers/index.mjs`, tests).
2. **A new starter theme:** add it to `app/server/starters.json` (fresh installs only).
3. **Someone's own house drawing:** see `docs/draw-your-house.md`; check it with `node app/tools/check-house.mjs <file>`.
