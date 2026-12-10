# QA Audit 002: Remediation Report

Response to "Pi House Lights: Independent QA Audit #002". Each finding was checked against the code (and, for Tuya and WLED, against tinytuya's source and the WLED JSON API documentation) before anything was changed.

Code commits, on top of f19de11:
1. **87bc52a:** the fixes.
2. **033c605, 4b5f76e and d85bfc9:** problems found by the Linux runs (see "Found By The Linux Run").

This report is in the commit after d85bfc9. GitHub Actions run 48587290702 on d85bfc9 passed every job.

**This is not a production-ready claim.** Nothing was run on a Raspberry Pi, a WLED controller or a Tuya light. The hardware checklist is [docs/hardware-acceptance-tests.md](../hardware-acceptance-tests.md); every item is Not Run.

## Summary

| ID | Finding | Verdict | Status |
|---|---|---|---|
| SEC-007 | VPN and virtual interfaces trusted | Confirmed | FIXED; HARDWARE TEST REQUIRED |
| SEC-008 | Outbound destinations too broad | Confirmed | FIXED |
| PI-006 | False-positive install readiness | Confirmed | FIXED; HARDWARE TEST REQUIRED |
| PI-007 | Incomplete update recovery | Confirmed | FIXED; HARDWARE TEST REQUIRED |
| TUYA-007 | Response validation incomplete | Confirmed (with a correction on return codes, see below) | FIXED; HARDWARE TEST REQUIRED |
| TUYA-008 | Device-profile validation incomplete | Confirmed | FIXED; HARDWARE TEST REQUIRED |
| TUYA-009 | Fragmentation during recovery | Confirmed | FIXED |
| WLED-005 | Response structure not validated | Confirmed | FIXED; HARDWARE TEST REQUIRED |
| TUYA-010 (new, found during this work) | 3.5 replies never matched | Confirmed from tinytuya's source | FIXED; HARDWARE TEST REQUIRED |
| PI-008 (new, found by the Linux run) | The installer's test step could not run on Node 22 | Confirmed on GitHub Actions | FIXED |
| PI-009 (new, found by the Linux run) | Every update took the running app for "another program" on its port | Confirmed on GitHub Actions | FIXED; HARDWARE TEST REQUIRED |

## Findings

### SEC-007: Automatically trusted VPN and virtual interfaces
1. **Verdict:** Confirmed. `ownNets()` trusted every interface with a private IPv4 address, so `wg0`, `tun0`, `docker0`, `br-*` and `virbr0` networks could open the page.
2. **Root cause:** Trust was decided by the address range, not by which connection it came from.
3. **Changes:**
   1. A new `Home` class (`app/server/network.mjs`). By default it trusts only wired and Wi-Fi connections, chosen by name:
      1. Linux: `eth*`, `end*`, `en[opsx]*`, `wlan*`, `wl[opsx]*`.
      2. macOS: `en0`.
      3. Windows: `Ethernet`, `Wi-Fi`.
      4. Anything else (`wg*`, `tun*`, `tap*`, `tailscale*`, `zt*`, `docker*`, `br*`, `veth*`, `virbr*`, `lxc*`, `ppp*`, `vEthernet (...)`) is listed as Not Trusted.
   2. The owner can change this only deliberately, on the Pi: `node app/tools/networks.mjs` writes `data/app/network.json` with mode 0600.
      1. `interfaces`: exactly these connections.
      2. `allow`: more networks that may open the page.
      3. `lights`: more networks the lights may be on.
   3. That file is in the data folder, so restarts and updates keep it. It is read again every 30 seconds, together with the interface list (DHCP still works). A broken file falls back to the automatic choice, so it can only ever trust less.
   4. Typed networks are checked (`checkNet`): private, a real network address (`192.168.1.5/24` gets "Did you mean 192.168.1.0/24?"), and no wider than /16. `--allow` still works and uses the same checks.
   5. The startup log lists trusted and not-trusted connections.
4. **Files:** `app/server/network.mjs`, `app/server/main.mjs`, `app/tools/networks.mjs` (new), `README.md`.
5. **Tests:** `network.test.mjs`. A Pi with eth0, wlan0, wg0, tailscale0, tun0, docker0, a bridge, a veth and virbr0 all at once; interface-name rules; owner choices; CIDR checks; a broken or hostile network.json; DHCP changes.
6. **Results:** pass (see Tests).
7. **Remaining limitations:**
   1. Trust by interface name is a heuristic. A VPN that names its interface like a wired one (`eth1`) would be trusted. The owner can pin exact names with `interfaces`.
   2. An interface the OS reports with a very wide prefix (like a /8 on eth0) is trusted as reported.
8. **Hardware:** P5, P15 and P16.

### SEC-008: Outbound device destination policy remains too broad
1. **Verdict:** Confirmed. Any RFC 1918 address was accepted, including the Pi's own.
2. **Root cause:** Light addresses were checked only for being private.
3. **Changes:**
   1. `Home.lightProblem` / `checkLight`. A light must be on a trusted connection's network or an owner-added `lights` network.
   2. Refused: every address of the Pi itself (all interfaces, trusted or not), loopback, 0.0.0.0, 255.255.255.255, multicast (224.0.0.0/4), and the network and broadcast addresses of the containing network (/30 and wider).
   3. Names are still resolved once and the checked address is the one connected to.
   4. WLED re-checks its cached address on every request and resolves names again every minute. Tuya re-checks before every command on an open connection, so a change to the networks applies at once.
   5. Redirects are still refused (`redirect: "manual"`).
   6. Drivers receive the home from the app (`ctx.home`); the driver guide says how new drivers must use it.
4. **Files:** `app/server/network.mjs`, `app/server/lights.mjs`, `app/server/drivers/index.mjs`, `wled.mjs`, `tuya.mjs`, `drivers/README.md`.
5. **Tests:** `network.test.mjs` (two SEC-008 tests); the driver tests use a fixed test home (`app/test/fixtures/home.mjs`).
6. **Limitations:** Govee is unchanged. It finds lights by multicast discovery and already ignores replies from other subnets (audit 001).
7. **Hardware:** none beyond the normal light tests.

### PI-006: False-positive installation readiness
1. **Verdict:** Confirmed. Any program answering `GET /api/session` with HTTP 200 counted as the app.
2. **Root cause:** Readiness was "some HTTP success", not "this service, this app, this version".
3. **Changes:**
   1. A new `/api/health` answers only requests from the Pi itself (404 to everyone else), with `{ app: "pi-house-lights", version, pid, ready }`. The version is read from the VERSION file the installer writes next to the installed copy.
   2. `setup/ready.mjs` decides readiness. The service must be `active`, and the process answering the port must be the service's own `MainPID`, report `app: "pi-house-lights"`, and report the version just installed. The installer also waits 2 seconds and checks again, so a crash right after start is caught.
   3. Before changing anything, `ss -ltnp` must show each port free or held by the service's own process. Another program on the required port stops the install. On an optional port it is noted, and that port is then checked the same way (an impostor never counts).
   4. `data/last-good-version` is written in one place only, after that check passes.
4. **Files:** `setup/install.sh`, `setup/ready.mjs` (new), `app/server/web.mjs`, `app/server/main.mjs`.
5. **Tests:**
   1. `install-ready.test.mjs`: real HTTP listeners (any page, a fake `/api/session`, another app, an impostor claiming to be pi-house-lights with another PID, a redirect, a 404, a huge reply, a silent listener, a closed port). Also `/api/health` asked from the computer's own network address gets 404.
   2. `install.test.mjs`: the script's order and checks.
   3. The GitHub Actions installer run (`.github/installer-test.sh`) occupies the required port, then an optional port, with an impostor server.
6. **Limitations:** "Same version" means the same git commit (with "+changes" when `app/` differs from it).
7. **Hardware:** P1, P10 and P19.

### PI-007: Incomplete update recovery
1. **Verdict:** Confirmed:
   1. Data was copied while the app ran.
   2. The old service file was not kept.
   3. Going back was manual.
   4. The service ran the git working folder, so a restart after `git pull` but before the installer would load unchecked code.
   5. `systemd-analyze verify` was judged by `grep`, not by its exit code.
2. **Root cause:** The service ran straight from the git folder, and the update had no stop, switch or check steps.
3. **Changes:**
   1. The service runs `release/current/app`, a copy the installer makes only after the tests pass. `git pull` alone changes nothing that runs.
   2. Update order:
      1. Tests.
      2. Port check.
      3. Build `release/next`.
      4. Check the service file with `systemd-analyze verify`. Its **exit code** decides, and its output is shown.
      5. Stop the service.
      6. Back up `data/app` and the old service file to `data/backups/before-update-<date>`. The app is stopped, so the copy is complete. The last 5 backups are kept.
      7. Switch: current becomes previous, next becomes current.
      8. Install the service file and start.
      9. The PI-006 readiness check.
   3. On failure it goes back by itself: the previous copy, the old service file and the data backup are restored and started, then checked the same way (for the old version). The failed copy is kept in `release/failed`. `last-good-version` is not changed.
   4. Disclosure: `umask 077`, and `data/` and `data/backups/` are 0700. Backups are only ever written inside `data/`. Nothing secret is printed (the setup code is printed on purpose at the end of a successful install, as before).
   5. `uninstall.sh` removes `release/`; data is kept.
4. **Files:** `setup/install.sh`, `setup/service.mjs` (`--app`, default `release/current/app`), `setup/uninstall.sh`, `.gitignore`, `README.md`.
5. **Tests:**
   1. `install.test.mjs`: the service file points at release/current, step order, the rollback steps, and verify's exit code.
   2. The GitHub Actions installer run, in order:
      1. The required port taken.
      2. A fresh install on 8090, 80 and 8092 with an impostor on 8092.
      3. `/api/health` refused from the network.
      4. Permissions (data 700, data files 600, service file 644 root).
      5. Unchecked code in the git folder plus a restart: the old copy keeps running.
      6. A good update.
      7. A broken update that goes back by itself, with its data restored.
      8. Uninstall.
6. **Limitations:**
   1. A first install has no previous copy to go back to (it reports the failure).
   2. Installs made before this change ran the git folder directly, so their first update has no automatic rollback.
   3. Data restored on rollback loses anything the failed version wrote (seconds at most).
7. **Hardware:** P8, P9, P17 and P18.

### TUYA-007: Response validation remains incomplete
1. **Verdict:** Confirmed: `ret === null` messages could resolve a command, and any payload did.
2. **Protocol check** (tinytuya master, `core/message_helper.py` and `core/XenonDevice.py`):
   1. `unpack_message` always reads a 4-byte return code from received messages. `_receive()` calls it with `no_retcode = False` for every version; the auto-detect branch is commented out. A message from the light without a return code is therefore malformed, not a legitimate "response without a return code". The driver now requires one (high 24 bits zero) and marks a message without it as bad.
   2. `_send_receive` treats an empty-payload "null ack (28 byte)" as an acknowledgement. The driver keeps accepting it for commands, but never as the answer to a status query (it waits for the data points; an ack alone times out).
   3. tinytuya matches the return code only when `sent.cmd == msg.cmd`. The driver now requires the same command (STATUS pushes, command 8, no longer complete commands).
3. **Changes:** A reply completes a command only when all of these hold:
   1. Integrity passes.
   2. The return code is 0.
   3. The command matches.
   4. The content fits. A command reply is empty or a JSON object, and any power or mode it reports must equal what was sent. Error texts like `data unvalid` fail. A query reply must be a JSON object with data points.

   The color and power caches are updated only after that.
4. **Files:** `app/server/drivers/tuya.mjs`.
5. **Tests:** `drivers-protocol.test.mjs` (7 TUYA-007 tests, all three versions). Hand-built frames come from `app/test/fixtures/tuya.mjs`, built with Node's crypto, not the driver's `pack()`.
6. **Limitation:** tinytuya's source is the reference; no official Tuya local-protocol specification is public.
7. **Hardware:** T1 to T5 and T13.

### TUYA-010 (new): 3.5 replies were never matched
1. **Finding:** tinytuya's `_get_retcode` says "v3.5 devices respond with a global incrementing seqno, not the sent seqno". The driver matched replies by sequence number, so every command to a real 3.5 light would have timed out.
2. **Change:** For 3.5, a reply answers the oldest command waiting for that command type. 3.3 and 3.4 still need the same sequence number.
3. **Tests:** The 3.5 test light numbers replies with its own counter, and a status question runs at the same time as a command.
4. **Hardware:** T3 and T13.

### TUYA-008: Incomplete device-profile validation
1. **Verdict:** Confirmed: only 20 and 24 were required, value types were not checked, and a timeout counted as compatible.
2. **Changes:**
   1. `checkDps` requires 20 (true / false), 21 (text) and 24 (12 hex digits).
   2. There are three outcomes:
      1. Compatible: driven.
      2. Incompatible: refused, with the missing or wrong data points named; nothing sent.
      3. Unknown (no answer, no data points, or a "data unvalid" / device22-style answer): refused, nothing sent.
   3. A deliberate, documented experimental path: Settings > Devices > Light Check > Skip (Experimental). It is off by default, and saved lights get Required. It only drives a light whose check got no usable answer, never one that answered with other data points, and each time it does, it writes a log line. The procedure is in `docs/tuya-lights.md`, "Lights That Cannot Be Checked".
   4. The check result, the power state and the last color are forgotten when the connection drops (the light may have restarted). The next command checks again and resends power.
3. **Files:** `app/server/drivers/tuya.mjs`, `app/shared/kinds.js`, `app/server/drivers/index.mjs`, `app/web/app.js` (one line: the default choice shows as selected), `docs/tuya-lights.md`.
4. **Tests:**
   1. In `drivers-protocol.test.mjs`: missing 21; wrong types for 20, 21 and 24; `{}`; no data points; `data unvalid`; a timeout. Each case also checks nothing was sent. Plus the experimental path, and the reboot / reconnect behavior.
   2. In `drivers.test.mjs`: the saved setting.
5. **Hardware:** T14, T15 and T16.

### TUYA-009: TCP packet fragmentation during recovery
1. **Verdict:** Confirmed. After junk with no complete start marker, the whole buffer was dropped, including a cut-off start marker at the end.
2. **Change:** The last 1 to 3 bytes are kept when they could begin either start marker (`000055aa`, `00006699`), both when skipping junk and when fewer than 4 bytes remain. The buffer stays bounded: at most 3 bytes kept from junk, 64 KB per message, 256 KB per connection.
3. **Tests:**
   1. Every split point of junk plus a message, for both kinds of message, with 6 kinds of junk, including junk ending in a partial marker.
   2. Every split inside the marker.
   3. Several messages with malformed ones between, in chunks of 1, 2, 3, 5, 7 and 64 bytes.
   4. A megabyte of zero bytes keeps at most 3.
4. **Check against the old code:** run on the same message, the previous `unpack` lost it at 12 split points and accepted 2 messages without a return code. The new code loses none and accepts none.
5. **Cache review:** see TUYA-008, item 2.4.

### WLED-005: Inadequate HTTP response structure validation
1. **Verdict:** Confirmed: any JSON object counted.
2. **Protocol check** (kno.wled.ge/interfaces/json-api):
   1. `info.brand` is "Always WLED for standard installations".
   2. A state has `on`, `bri` (0-255) and `seg`.
   3. `"v": true` in a POST makes the reply the full state instead of `{"success":true}`.
3. **Changes:**
   1. Once per address (again whenever the address changes), `/json/info` must have brand `WLED`, a `ver` and a positive `leds.count`.
   2. Every state must have a true / false `on`, an integer `bri` from 0 to 255, and `seg` as an object or a list.
   3. POSTs send `"v": true`, and the returned state must show the requested on / off.
   4. A controller counts as responsive only after a valid state.
   5. `status()` returns null (unknown) for a missing or odd `on`, never "off".
   6. Refused replies (redirect, error status, too big) have their body cancelled.
4. **Files:** `app/server/drivers/wled.mjs`.
5. **Tests:**
   1. In `drivers-protocol.test.mjs`: the docs-shaped fixture (`app/test/fixtures/wled.mjs`), unrelated JSON devices, a missing or odd `on`, a POST that does not take effect, body cancellation, and identity re-checked on an address change.
   2. The audit 001 WLED tests now use the same fixture.
6. **Limitation:** Firmware older than the `v` option, or non-standard builds with another `brand`, are refused.
7. **Hardware:** W1 and W12 (versions), and W11 (a non-WLED device).

## Found By The Linux Run

The first GitHub Actions run (87bc52a) found two problems that Windows (Node 26) did not show:

1. **PI-008: the installer's tests never ran on Node 22.** `node --test app/test/` fails on Node 22 ("Cannot find module .../app/test"): from Node 21, the arguments after `--test` are file patterns, and a folder is not one. Node 20 and 26 accept it. The installer installs Node 22, so on a fresh Pi it would always have stopped at "Some tests failed". This was already the case after audit 001.
   1. Fix: `node --test app/test/*.test.mjs` (the shell lists the files), in `setup/install.sh`, the CI workflow, README.md, AGENTS.md and the docs.
   2. Regression test: `install.test.mjs` fails if the installer passes a folder.
2. **PI-009: every update stopped at step 3.** The port check ran `ss -ltnp` as the normal user. The service has one capability (CAP_NET_BIND_SERVICE, for port 80), and Linux hides the process details of such a process from ordinary users, even the same user. So `ss` could not name the service's process, and the app's own port looked like another program's. Fresh installs worked; every update was refused.
   1. Fix: `sudo ss -ltnpH`. The installer already uses sudo.
   2. Regression tests: `install.test.mjs` checks for it, and the GitHub Actions installer run updates a running install (check 5).
3. **ShellCheck** (info SC2012, two lines): backup folders are now listed with `find` instead of `ls`.
4. **The Govee finder tests were cancelled on Linux with Node 20** ("Promise resolution is still pending but the event loop has already resolved", 8 tests). The finder's 1.5-second waits use `unref` timers on purpose (they must not keep the app running), and in the tests nothing else held the process open.
   1. Fix in the test file only: an interval holds the process open until the finder tests end.
   2. The app code is unchanged.

## Tests

1. **Windows 11, Node.js 26.13.1:** `node --test app/test/*.test.mjs` gives **178 tests: 178 passed, 0 failed, 0 skipped** (153 before).
   1. New files: `drivers-protocol.test.mjs` (17) and `install-ready.test.mjs` (3), plus fixtures in `app/test/fixtures/`.
   2. More tests in existing files: `network.test.mjs` (5 to 8) and `install.test.mjs` (4 to 6).
2. **Browser walk-throughs** (Playwright, pretend lights): round 1, test kit and light kinds all pass. The kinds check now also expects the Light Check choice with Required selected.
3. **A real start** on the PC (`main.mjs --pretend`): the startup log shows the trusted connections, `/api/health` answers, and `setup/ready.mjs` accepts it.
4. **Linux:** `.github/workflows/test.yml` runs on GitHub Actions (Ubuntu) on every push:
   1. The app tests on Node.js 20 and 22.
   2. `bash -n` and ShellCheck on every shell script.
   3. `systemd-analyze verify` on the generated service file, plus a check that verify fails a broken one.
   4. The real installer scenario above (`.github/installer-test.sh`).

   Results:
   1. **87bc52a:** Node 20: 173 passed and 8 cancelled (the finder tests), and every audit 002 test passed. Node 22: could not start (PI-008).
   2. **033c605:** tests passed on Node 20 and 22; ShellCheck reported SC2012 twice.
   3. **4b5f76e:** tests, ShellCheck and systemd-analyze passed on both versions. Installer checks 1 to 4 passed; check 5 found PI-009.
   4. **d85bfc9 (run 48587290702):** every job passed. Node 20.x and Node 22.23.5 on ubuntu-latest each ran 178 tests (178 passed, 0 failed, 0 skipped). `bash -n`, ShellCheck 0.11.0 and `systemd-analyze verify` passed, and verify failed a broken service file as it should. All 7 installer checks passed:
      1. A taken required port stops the install with nothing changed.
      2. A fresh install on 8090, 80 and 8092, with an impostor on 8092 not taken for the app. `/api/health` is refused from the network, and the page still opens.
      3. Permissions: data 700, data files with no group or other access, service file 644 root.
      4. Code changed in the git folder plus a restart: the checked copy keeps running.
      5. A good update, with a backup and the previous copy kept.
      6. A broken update goes back by itself: previous version running, data restored, `last-good-version` unchanged, nothing secret printed.
      7. Uninstall: service gone, data kept.

   GitHub's Ubuntu machine is not a Raspberry Pi: it runs x86-64, a newer systemd and has no lights.
5. **Changed existing tests, and why:**
   1. `drivers.test.mjs`:
      1. The WLED test uses the docs-shaped fixture, and its POST bodies include `"v": true` (WLED-005).
      2. The pack / unpack test now reads the app's messages without a return code and the light's with one (TUYA-007).
      3. The Tuya fields test expects `check: "required"` (TUYA-008).
   2. `drivers-safety.test.mjs`:
      1. The "light that does not answer is still driven" assertion was removed. It described the behavior TUYA-008 removes, and the new behavior is tested in `drivers-protocol.test.mjs`.
      2. The refusal message changed.
      3. The WLED tests count state requests rather than all requests (an info request comes first now).
   3. `network.test.mjs`: rewritten for the `Home` class, with the old cases kept.
   4. `install.test.mjs`:
      1. The service path is now `release/current`.
      2. The script test checks `/api/health` readiness, no longer `/api/session`.
   5. Tests building Wled or TuyaLight directly pass a fixed test home, so they do not depend on the test computer's own network.
   6. `finder.test.mjs`: holds the process open while it runs (see Found By The Linux Run, item 4). No assertion changed.
6. **New dependencies:** none. GitHub Actions uses `actions/checkout` and `actions/setup-node` for testing only.

## Remaining security concerns
1. Plain HTTP on the home network (documented; unchanged).
2. The service runs as the installing user (no dedicated account). It is sandboxed by `setup/service.mjs`, with the release copy read-only to it.
3. Trust by interface name (SEC-007, item 7).
4. The Tuya protocol follows tinytuya, not a published specification. WLED UDP colors still have no per-pixel delivery confirmation.
5. No physical hardware validation: every item in `docs/hardware-acceptance-tests.md` is Not Run, including the new P15 to P19, W11, W12 and T13 to T16.
