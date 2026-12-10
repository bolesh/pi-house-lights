# QA Audit 001: Remediation Report

Response to "Pi House Lights: Independent QA Audit #001". Each finding was checked against the code before anything was changed. This report is in the same commit as the changes it describes.

**This is not a production-ready claim.** Every change was tested on a Windows PC (Node.js 26) with pretend lights and hand-made protocol messages only. Nothing was run on a Raspberry Pi, a WLED controller or a Tuya light. The hardware checklist is in [docs/hardware-acceptance-tests.md](../hardware-acceptance-tests.md), and every item there is Not Run.

## Summary

| ID | Finding | Verdict | Status |
|---|---|---|---|
| SEC-001 | Network isolation | Partially confirmed | FIXED; HARDWARE TEST REQUIRED |
| SEC-002 | Initial password creation | Confirmed | FIXED |
| SEC-003 | HTTP credentials, long sessions | Partially confirmed | PARTIALLY FIXED (expiry fixed; HTTPS not added, documented) |
| SEC-004 | Unauthenticated house.json | Confirmed | FIXED |
| SEC-005 | Outbound device connections | Confirmed (WLED, Tuya); not applicable to Govee | FIXED |
| SEC-006 | Secrets in backups | Confirmed | FIXED |
| PI-001 | Secondary listener limits | Confirmed | FIXED |
| PI-002 | systemd hardening | Confirmed | FIXED; HARDWARE TEST REQUIRED |
| PI-003 | systemd argument escaping | Confirmed | FIXED; HARDWARE TEST REQUIRED |
| PI-004 | Installer reports success too early | Confirmed | FIXED; HARDWARE TEST REQUIRED |
| PI-005 | Update rollback | Confirmed | FIXED; HARDWARE TEST REQUIRED |
| WLED-001 | UDP delivery is unconfirmed | Confirmed | FIXED; HARDWARE TEST REQUIRED |
| WLED-002 | Realtime mode and power off | Partially confirmed | FIXED; HARDWARE TEST REQUIRED |
| WLED-003 | Controller configuration | Partially confirmed | PARTIALLY FIXED (documented); HARDWARE TEST REQUIRED |
| WLED-004 | Unbounded HTTP response | Confirmed | FIXED |
| TUYA-001 | Invalid responses treated as success | Confirmed | FIXED; HARDWARE TEST REQUIRED |
| TUYA-002 | Incomplete integrity checks | Confirmed | FIXED |
| TUYA-003 | Socket lifecycle races | Confirmed | FIXED |
| TUYA-004 | Black shows as dim | Confirmed | FIXED; HARDWARE TEST REQUIRED |
| TUYA-005 | Fixed data-point mapping | Confirmed | PARTIALLY FIXED (detected and refused plainly; not configurable) |
| TUYA-006 | No status query | Confirmed | FIXED; HARDWARE TEST REQUIRED |

## Tests

1. `node --test app/test/`: **153 tests, 153 passed, 0 failed, 0 skipped** (before: 122). Node.js 26.13.1 on Windows 11.
2. New files: `app/test/network.test.mjs` (5), `app/test/install.test.mjs` (4), `app/test/web-security.test.mjs` (8), `app/test/drivers-safety.test.mjs` (14).
3. Browser walk-throughs with pretend lights (Playwright, Edge): round 1, test kit and light kinds checks all pass, including creating the password with the setup code.
4. **Changed existing tests**, and why:
   1. `web.test.mjs` and `saving.test.mjs`: password creation now sends the setup code (a new required input). What they check is unchanged.
   2. `web.test.mjs`: "the first password can only be created in the first hour" was **replaced** by "the first password needs the setup code from the Pi, at any time after starting". The one-hour window was removed on purpose (see SEC-002), so the old test described behavior that no longer exists.
   3. `drivers.test.mjs`: the pretend WLED reply now has `status` and `text()` like a real fetch reply (the driver reads the body with a size limit). The pretend Tuya light now answers data-point queries. The Tuya tests use the home address `192.168.1.60` instead of `x`, because a light's address is now checked.
5. Independent fixtures: the Tuya regression tests build the light's messages by hand from the protocol layout with Node's crypto (AES-ECB, AES-GCM, HMAC-SHA256) and Node's own `zlib.crc32` when present. They do not use the driver's `pack()`. The CRC32 is also checked against the standard check value (`123456789` gives `cbf43926`).
6. Not possible here: anything on a Raspberry Pi, systemd (`systemd-analyze verify` runs in the installer, not in the tests), real WLED or Tuya devices, phones on a real network. A check that ran the new tests against the old code failed at import (the old files lack the new pieces), so it does not show per-test which bugs each one catches; the tests were written from the old code's failure modes listed below.

## Findings

### SEC-001: Network isolation (partially confirmed; FIXED; HARDWARE TEST REQUIRED)
1. **Root cause:** any private address (10/8, 172.16/12, 192.168/16) was treated as home, so a routed private network or VPN was trusted. The rest of the finding did not hold: public addresses (port forwarding) and IPv6 were already refused, and the Host header check already blocked DNS rebinding (only IPv4 home addresses and one-word or `.local` names are accepted).
2. **Changes:** `app/server/network.mjs` `homeCheck`: only this computer and devices on the same networks as the Pi's own network connections (read from the system, refreshed every 30 seconds so a new DHCP address works without a restart). `--allow <cidr>` adds other private networks by hand; public ones are refused at startup. `X-Forwarded-For` is never trusted: a proxy on the Pi counts as the Pi (documented). The Host and cross-origin checks are unchanged.
3. **Files:** `app/server/network.mjs` (new), `app/server/web.mjs`, `app/server/main.mjs`, `repo-root/README.md`.
4. **Tests:** network.test.mjs (own networks, routed / VPN / public / IPv6 refused, `--allow`, DHCP change); web-security.test.mjs (a refused device gets nothing, cannot create the password, no light touched; rebinding names refused with 421 on GET and POST; cross-origin refused).
5. **Remaining:** a phone on a second home network the Pi is not on (some mesh systems) is now refused until it is added with `--allow`. Hardware: P5, P6.

### SEC-002: Initial password creation (confirmed; FIXED)
1. **Root cause:** for the first hour after any start, anyone allowed to reach the page could create the password; restarting reopened the hour.
2. **Changes:** a one-time setup code (8 characters from a 32-letter alphabet, about 40 bits, `crypto.randomInt`) is made when there is no password, saved in `data/app/setup-code.txt` (mode 0600), logged to the journal and printed by the installer. Creating the password needs it; wrong codes count toward the same 5-tries / 1-minute wait as passwords. It survives restarts (same code), and is deleted once the password exists. The one-hour window is gone (the code replaces it). `reset-password.mjs` leads to a new code on the next start. The create screen has a Setup Code box.
3. **Files:** `app/server/auth.mjs`, `app/server/web.mjs`, `app/server/main.mjs`, `app/web/app.js`, `app/tools/reset-password.mjs`, `setup/install.sh`, `repo-root/README.md`.
4. **Tests:** web-security.test.mjs SEC-002 (2 tests); web.test.mjs replaced test (see Tests 4.2).
5. **Remaining:** anyone who can read the Pi's journal or the data folder can read the code; that is the local authority intended.

### SEC-003: Plain HTTP and long sessions (partially confirmed; PARTIALLY FIXED)
1. **Root cause:** session tokens never expired on the server; the cookie was 400 days and renewed on each visit.
2. **Changes:** each login records when it was last used; a device unused for 180 days is logged out by the server, whatever its cookie says. "Last used" is saved at most once a day (to spare the SD card). Expired logins are dropped from `login.json`. The cookie is now 180 days. Hashing (scrypt) and cookie flags (HttpOnly, SameSite=Strict) are unchanged.
3. **HTTPS: not added.** Phones only trust a certificate for a real domain name from a public authority, which needs a domain and an outside service (against "no required cloud services"). A self-signed certificate shows a warning on every phone and teaches people to click through warnings. HTTP remains, and the README states plainly what that means (credentials readable by anyone who can watch the home Wi-Fi) and what to do (a Wi-Fi password, no guest networks, a unique password).
4. **Files:** `app/server/auth.mjs`, `app/server/web.mjs`, `repo-root/README.md`.
5. **Tests:** web-security.test.mjs SEC-003 (used devices stay in, unused ones are out after 180 days, file pruned, cookie age).

### SEC-004: house.json before login (confirmed; FIXED)
1. **Root cause:** `/house.json` was served before the login check.
2. **Changes:** before login it returns the example house (the login screen still draws a house, so it looks the same); your own house only after login (the page fetches it again after logging in). `Cache-Control: no-store, private` and `Vary: Cookie`. Note: the house file is a drawing (shapes and coordinates); the app never stores photos.
3. **Files:** `app/server/web.mjs`, `app/server/main.mjs`, `app/web/app.js`.
4. **Tests:** web-security.test.mjs SEC-004.

### SEC-005: Outbound device connections (confirmed; FIXED)
1. **Root cause:** WLED and Tuya addresses were checked for format only, names were resolved by the system at connect time, and WLED's `fetch` followed redirects.
2. **Changes:** `lightAddress()` resolves the name once, refuses anything that is not a private home address (public, loopback, link-local, carrier-grade NAT), and the driver connects to that checked IP, not the name, so the name cannot change between check and use. WLED looks the name up again every minute (and after a failure), checking each answer. WLED requests use `redirect: "manual"` and treat any 3xx as an error. Govee: not affected; it sends commands only to addresses that answered its scan from the Pi's own subnet (`govee-finder.mjs` already ignores replies from other networks).
3. **Files:** `app/server/network.mjs`, `app/server/drivers/wled.mjs`, `app/server/drivers/tuya.mjs`.
4. **Tests:** network.test.mjs (public, loopback, link-local, CGNAT, names pointing outside, a name that changes later); drivers-safety.test.mjs (WLED never contacts a public host, connects to the checked IP, refuses after the name moves; Tuya never connects to a public host; redirect refused).
5. **Remaining:** a light on a routed private network the Pi is not on is still allowed (it is a private address); refusing it would break people with lights on a separate IoT network.

### SEC-006: Secrets in backups (confirmed; FIXED)
1. **Root cause:** `/api/backup` returned the whole store, including Tuya Local Keys.
2. **Changes:** the download leaves secret fields out (`noSecrets` in `kinds.js`), and the Backup row in Settings says so. There is no restore feature in the app (the finding assumed one); the Pi's own daily backups in `data/app/backups` stay complete (keys included) and are readable only by the service user. Also checked: secrets are not in `/api/state` (forPage, unchanged), not in error messages (the device form's error tested), and not logged (the drivers never log the key).
3. **Files:** `app/shared/kinds.js`, `app/server/web.mjs`, `app/web/app.js`, `repo-root/README.md`.
4. **Tests:** web-security.test.mjs SEC-006.
5. **Deviation:** no "full backup with keys" download. Restoring a light from the download means typing its Local Key again.

### PI-001: Secondary listener limits (confirmed; FIXED)
1. **Root cause:** extra ports were plain `createServer` without the timeouts, header size and connection limits.
2. **Changes:** `makeServer` returns `server.another()`, which makes a server with the same `HTTP_LIMITS` and `maxConnections` and the same request handler (same logins, same checks). `main.mjs` uses it for every extra port.
3. **Files:** `app/server/web.mjs`, `app/server/main.mjs`.
4. **Tests:** web-security.test.mjs PI-001 (both servers have the same limits; login works across ports; Host check and the 431 header limit on the second port).

### PI-002: systemd hardening (confirmed; FIXED; HARDWARE TEST REQUIRED)
1. **Root cause:** the service ran with the user's full rights and only an added capability.
2. **Changes:** `NoNewPrivileges`, `RestrictSUIDSGID`, `CapabilityBoundingSet=CAP_NET_BIND_SERVICE`, `ProtectSystem=strict`, `ProtectHome=read-only` with `ReadWritePaths` for the data folder only, `PrivateTmp`, `PrivateDevices`, `ProtectKernelTunables / Modules / Logs`, `ProtectControlGroups`, `ProtectClock`, `ProtectHostname`, `RestrictRealtime`, `RestrictNamespaces`, `LockPersonality`, `RestrictAddressFamilies=AF_INET AF_INET6 AF_UNIX AF_NETLINK` (netlink lists network connections), `UMask=0077`.
3. **Left out on purpose:** `MemoryDenyWriteExecute` (breaks Node.js's JIT), `SystemCallArchitectures=native` (32-bit Raspberry Pi OS runs on a 64-bit kernel, so it would block 32-bit Node.js), `PrivateNetwork` / `IPAddressDeny` (the lights are on the network).
4. **Dedicated account: not done.** The app and its data live in the installing user's clone (`git pull` updates it). A separate account would need the repository moved or shared, file ownership managed on every update, and a different reset-password and update flow, which is a larger change than this audit asks for. The filesystem protections above limit what the service can touch to its own data folder; the rest of the home folder is read-only to it. It never runs as root (the generator refuses `root`).
5. **Files:** `setup/service.mjs` (new), `setup/install.sh`.
6. **Tests:** install.test.mjs (every directive present; left-out ones absent). Hardware: P1, P7, P13, and every light test (the protections must not break Govee multicast, WLED UDP or Tuya TCP).

### PI-003: systemd argument handling (confirmed; FIXED; HARDWARE TEST REQUIRED)
1. **Root cause:** `ExecStart` was built by unquoted string pasting; `PI_HOUSE_LIGHTS_PORTS` was not checked, so a newline could add a setting.
2. **Changes:** the service file is made by `setup/service.mjs`, which accepts only absolute paths of letters, numbers, spaces and `. _ - + @ , : /` (no `..`), quotes every `ExecStart` argument and `ReadWritePaths` (escaping `\ " % $` as systemd needs, belt and braces), checks the user name (and refuses root) and the ports (1 to 4 ports, 1-65535, no repeats). The installer also checks the ports itself before anything else and runs `systemd-analyze verify` on the file before installing it.
3. **Files:** `setup/service.mjs`, `setup/install.sh`.
4. **Tests:** install.test.mjs (spaces quoted; newline, `$()`, `%`, quotes, backslash, `;`, `..` and relative paths refused; bad ports and users refused). Hardware: P14.

### PI-004: Installer success reporting (confirmed; FIXED; HARDWARE TEST REQUIRED)
1. **Root cause:** success was `systemctl is-active` after 3 seconds; the printed addresses were fixed (`.local` and `:8090`) whatever the ports.
2. **Changes:** after starting, the installer asks the app itself (`GET /api/session` on 127.0.0.1) for up to 30 seconds. If it does not answer, it prints the last 20 log lines, says whether another program holds the port, shows how to go back, and exits 1. On success it checks every configured port and prints only the ones that answer, for the `.local` name and each IPv4 address. Then it prints the setup code if there is no password yet.
3. **Files:** `setup/install.sh`.
4. **Tests:** install.test.mjs (the script checks the real answer, tests run before the service is touched). Hardware: P1, P10.

### PI-005: Update rollback (confirmed; FIXED; HARDWARE TEST REQUIRED)
1. **Root cause:** no record of the last working version and no data copy before an update.
2. **Changes:** tests run before the service is changed; if they fail, the running app is not touched and the script prints the `git checkout <last good>` command. Before changing the service, `data/app` is copied to `data/backups/before-update-<date>` (last 5 kept). After the app answers, the current git commit is saved as `data/last-good-version`; if it does not answer, the script prints how to go back. The README explains going back, including restoring the data copy.
3. **Files:** `setup/install.sh`, `repo-root/README.md`.
4. **Tests:** install.test.mjs. Hardware: P8, P9.
5. **Remaining:** `git pull` itself changes the files on disk before the installer runs; a crash-restart of the old app between `git pull` and the installer would load the new code. The printed `git checkout` command is the recovery.

### WLED-001: Unconfirmed UDP delivery (confirmed; FIXED; HARDWARE TEST REQUIRED)
1. **Root cause:** a successful UDP send counted as the light answering.
2. **Changes:** while playing, the driver asks WLED's JSON API for its state at most every 15 seconds; if it does not answer, the colors call fails and the light is reported Not Responding. The app now claims only "the controller answers", never that the pixels show the colors (UDP gives no such confirmation; documented in the driver).
3. **Files:** `app/server/drivers/wled.mjs`.
4. **Tests:** drivers-safety.test.mjs WLED-001 / WLED-002.

### WLED-002: Realtime mode and power off (partially confirmed; FIXED; HARDWARE TEST REQUIRED)
1. **Checked against WLED's docs** (kno.wled.ge, UDP Realtime and JSON API): the DNRGB timeout byte is "how many seconds to wait after the last received packet before returning to normal mode"; the JSON key `live` "is expected" to be sent as `false` "once live data sending is terminated". The docs do not say whether `{"on":false}` alone turns LEDs off during realtime mode.
2. **Already correct:** the player sends one thing at a time per light, so Off waits for a packet already on its way and no packets follow Off (now covered by a test).
3. **Changes:** Off sends `{"on":false,"live":false}`, ending realtime mode at once instead of after the 5-second timeout. On app shutdown the lights are left as they are (unchanged, by design); on a controller disconnect WLED returns to its own state after 5 seconds.
4. **Files:** `app/server/drivers/wled.mjs`.
5. **Tests:** drivers-safety.test.mjs ("Off during an animation", with the real Player). Hardware: W6, W8.

### WLED-003: Controller configuration (partially confirmed; PARTIALLY FIXED)
1. **Checked against WLED's docs:** DNRGB layout (byte 0 = 4, byte 1 = timeout, bytes 2-3 start index high / low, then RGB) and the 489 LEDs per packet limit match the driver. WLED's docs give no default for "Receive UDP Realtime" and no input rate limit; the app sends a frame every 120 ms (about 8 per second), well under WLED's own default 42 FPS render rate.
2. **Changes:** the Add A Light help and the README now say Receive UDP Realtime must be on (the old text said nothing had to be changed in WLED, which the docs do not support).
3. **Not changed:** the app sets WLED's brightness to full when it turns the light on (it applies its own brightness to the colors). The docs only describe saving through presets (`psave`), so a plain JSON POST appears to be runtime state only, not a permanent setting; this is an inference, recorded as hardware test W4 / W9. Segments, presets and LED count are not written by the app.
4. **Files:** `app/shared/kinds.js`, `repo-root/README.md`, `app/server/drivers/wled.mjs` (comments).

### WLED-004: Unbounded HTTP response (confirmed; FIXED)
1. **Changes:** replies are read through `readCapped` (64 KB; a larger Content-Length is refused before reading); invalid JSON or a non-object is a plain error; timeouts and connection failures become "not responding".
2. **Files:** `app/server/drivers/wled.mjs`.
3. **Tests:** drivers-safety.test.mjs WLED-004.

### TUYA-001: Invalid responses treated as success (confirmed; FIXED; HARDWARE TEST REQUIRED)
1. **Root cause:** an unreadable reply got `payload = null` but still resolved the waiting command by sequence number; return codes were stripped and ignored.
2. **Changes:** each message now carries `bad` (why it cannot be trusted) and `ret` (the light's return code). A waiting command fails on a bad message ("reply could not be trusted") or a nonzero return code ("refused the command (code N: text)"). A reply of an unexpected command type is not accepted (the command times out). Key negotiation fails on a bad or refused reply. The "sent" cache is only updated after a good reply, so a failed color is sent again.
3. **Files:** `app/server/drivers/tuya.mjs`.
4. **Tests:** drivers-safety.test.mjs TUYA-001 (3 tests: error reply, wrong key / damaged reply, wrong reply type). Hardware: T4, T5.

### TUYA-002: Integrity checks (confirmed; FIXED)
1. **Changes:** incoming 3.3 CRC32 is checked; 3.4 HMAC and 3.5 GCM checks were already there and are kept. Start and end markers are checked, lengths below the minimum or above 64 KB are refused, a 3.5 message on a 3.3 / 3.4 light (or the reverse) is refused. Garbage is skipped to the next possible start. Partial messages are kept for the next read; the receive buffer is capped at 256 KB (the connection is dropped past that) and at most 16 commands can wait at once.
2. **Files:** `app/server/drivers/tuya.mjs`.
3. **Tests:** drivers-safety.test.mjs TUYA-002 (2 unit tests with hand-built frames, 1 driver test: one byte at a time, junk flood).

### TUYA-003: Socket lifecycle (confirmed; FIXED)
1. **Root cause:** every socket's `close` handler called `#drop()`, which could close a newer connection; closing during connect left the attempt running.
2. **Changes:** each connection has a generation number; data and close events from a socket that is no longer current are ignored. `close()` during connecting destroys the pending socket and the attempt ends "closed". Dropping clears the heartbeat, the negotiation wait and every pending command. Concurrent commands share one connection attempt. There are no automatic reconnect loops in the driver; the player retries every 5 seconds (60 after 12 failures).
3. **Files:** `app/server/drivers/tuya.mjs`.
4. **Tests:** drivers-safety.test.mjs TUYA-003.

### TUYA-004: Black (confirmed; FIXED; HARDWARE TEST REQUIRED)
1. **Root cause:** Tuya's value has a minimum of 10, so black was sent as a dim color.
2. **Changes:** black switches the light off (data point 20 false) once; the next color switches it on with that color in the same command. No repeated power commands while it stays black. `colorData` itself is unchanged.
3. **Files:** `app/server/drivers/tuya.mjs`.
4. **Tests:** drivers-safety.test.mjs TUYA-004. Hardware: T7.

### TUYA-005: Data-point mapping (confirmed; PARTIALLY FIXED)
1. **Changes:** before its first command the driver asks the light for its data points. If the answer lacks 20 and 24, it refuses with a plain message listing what the light has, and sends nothing. A light that does not answer the question is still tried (some do not answer it). The Add A Light help, the README and docs/tuya-lights.md no longer suggest every Tuya light works; they name the supported layout and say every protocol version is untested on real lights.
2. **Not done:** configurable mappings. Each other layout also differs in value ranges and formats, so it is more than a mapping table; it should be added per real device when someone reports one.
3. **Files:** `app/server/drivers/tuya.mjs`, `app/shared/kinds.js`, `docs/tuya-lights.md`, `repo-root/README.md`.
4. **Tests:** drivers-safety.test.mjs TUYA-005.

### TUYA-006: Status (confirmed; FIXED; HARDWARE TEST REQUIRED)
1. **Changes:** `status()` sends a data-point query (3.3: command 10; 3.4 / 3.5: command 16) and returns `{ on }` or null. It is a question only and never changes the light. Confirmation of commands comes from the light's acknowledgement, which is now checked (TUYA-001), so the player's "answered" time means the light confirmed it. Nothing polls status on a timer (no extra traffic).
2. **Files:** `app/server/drivers/tuya.mjs`.
3. **Tests:** drivers-safety.test.mjs TUYA-006.

## Other

1. **New dependencies:** none (Node.js built-ins only).
2. **Changes to existing behavior:** the setup code is needed for the first password (and the one-hour window is gone); devices unused for 180 days must log in again; devices on private networks the Pi is not on are refused unless added with `--allow`; your own house drawing loads only after login; the backup download has no Local Keys; WLED Off also ends realtime mode; Tuya black turns the light off; Tuya lights with other data points are refused.
3. **Remaining security concerns:** plain HTTP on the home network (SEC-003); the service runs as the installing user (PI-002); a light on another private network is allowed (SEC-005).
4. **Deviations from the requirements:** no HTTPS; no dedicated service account; no full-backup-with-keys download (and there was no restore to preserve); Tuya mappings not configurable; physical hardware tests not run.
5. **Commit:** this report is in the commit that makes these changes; see the repository history for its hash.
