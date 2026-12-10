# Hardware Acceptance Tests

The automated tests (`node --test app/test/*.test.mjs`) use pretend lights and hand-made protocol messages. They cannot show that the app works on a real Raspberry Pi or a real light. This page is the checklist for that. **A test counts as passed only when someone has done it on real hardware and filled in the Result.**

How to record a run: copy the table for what you tested into an issue, fill in Result (Pass / Fail / Not Run), the date, the hardware (Pi model, OS version, light model, WLED or Tuya protocol version) and notes.

## Status

| Area | Status |
|---|---|
| Raspberry Pi install | Not run on a Pi yet |
| WLED | Not run on a real controller yet |
| Tuya 3.3 / 3.4 / 3.5 | Not run on a real light yet |
| Govee (LAN Control) | Runs nightly on the strands the app was first built for (Govee Pro Outdoor H706C); the checks below have not been run as a formal list |

## 1. Raspberry Pi

Run on each of Pi 3, Pi 4 and Pi 5 if you can, each with a fresh Raspberry Pi OS Lite card (64-bit; on a Pi 3 also try 32-bit).

| # | Test | Steps | Pass when | Result |
|---|---|---|---|---|
| P1 | Fresh install | Follow only the README's Set Up On A Raspberry Pi | The script ends with "Done", lists addresses and a setup code; no errors | Not Run |
| P2 | Password needs the code | Open the app on a phone; try to create the password with a wrong code, then the right one | Wrong code refused; right code works; `data/app/setup-code.txt` is gone afterwards | Not Run |
| P3 | Restart does not reopen setup | Before P2 on another card: `sudo systemctl restart pi-house-lights` twice | The setup code stays the same; no password can be made without it | Not Run |
| P4 | Phone access | Open `http://<name>.local` and the IP address from a phone on the same Wi-Fi | Both open; login works | Not Run |
| P5 | Other networks refused | From a device on a guest network, a different subnet, or a VPN (not added with `node app/tools/networks.mjs allow`) | The page does not load (403); `journalctl` shows no crash | Not Run |
| P6 | Outside names refused | On a computer, add a hosts-file entry `test.example` for the Pi's IP; open `http://test.example:8090` | Refused (421) | Not Run |
| P7 | Reboot | `sudo reboot`; wait 2 minutes | The app answers without anyone logging in; a schedule that should be playing plays | Not Run |
| P8 | Update | `git pull && bash setup/install.sh` on a working install | Ends with "Done"; themes, schedules, lights and password are kept; `data/backups/before-update-*` exists | Not Run |
| P9 | Failed update recovery | Break a test on purpose (edit a test so it fails), run `bash setup/install.sh` | Script stops at step 2, says the running app was not touched, prints a `git checkout` command; that command brings back a working app | Not Run |
| P10 | Port taken by another program | Take port 8090 with another program (`python3 -m http.server 8090`), run the script | Script stops at step 3, names the port as taken, changes nothing; exit code 1 | Not Run |
| P11 | Power cut | Pull the power while a theme plays; plug back in | The app comes back by itself, settings intact, the right theme plays | Not Run |
| P12 | Overnight | Leave it running 12+ hours with a theme playing | `systemctl status` shows no restarts; memory (`ps -o rss -C node`) stays roughly flat (note the numbers at start and end); CPU under 25% on a Pi 3 | Not Run |
| P13 | Service protections | `systemd-analyze security pi-house-lights` | Runs; note the score. The app still reads and writes `data/app` and talks to the lights | Not Run |
| P14 | Folder with a space | Clone into `~/my lights/pi-house-lights` and install | Installs and starts | Not Run |
| P15 | VPN on the Pi not trusted | Install WireGuard or Tailscale on the Pi and connect; from another device on the VPN, open the app | Refused (403). `node app/tools/networks.mjs` lists the VPN connection under Not trusted | Not Run |
| P16 | Allowing the VPN on purpose | `node app/tools/networks.mjs allow <the VPN's network>`; wait 30 seconds; open from the VPN device; then `sudo reboot` and open again | Opens (login still needed) without a restart; still allowed after the reboot and after an update (P8) | Not Run |
| P17 | Update that does not start | On a working install, add `throw new Error("test")` as the last line of app/server/main.mjs, `git commit -am test`, run the script | Script says the new version did not work and the app is back on the previous version; the app works with all its data; `data/last-good-version` unchanged. Then `git reset --hard HEAD~1` and run the script again | Not Run |
| P18 | `git pull` without the script | Edit app/server/main.mjs (add a syntax error), then `sudo systemctl restart pi-house-lights` | The app still starts (it runs release/current, not the edited file). Undo the edit afterwards | Not Run |
| P19 | Pi 3 timing | On a Pi 3, run the script | The new version answers within the 30-second wait (note how long step 5 took) | Not Run |

## 2. WLED

A WLED controller (note the WLED version) with a strand of 300 or so LEDs. In WLED, Config > Sync Interfaces > Receive UDP Realtime on.

| # | Test | Pass when | Result |
|---|---|---|---|
| W1 | Power on and off (Settings > Devices > Test > Basics) | The strand turns on and off each time | Not Run |
| W2 | Single colors: all red, green, blue, white | Every LED shows the color; no wrong channel order | Not Run |
| W3 | First and last LED (test kit: Which End Is Bulb 1) | LED 1 and the last LED light where the app says | Not Run |
| W4 | Brightness 10%, 50%, 100% | Visibly dimmer and brighter; WLED's own brightness slider is back at full after the app turns it on (expected) | Not Run |
| W5 | Animation on 300 LEDs (Moving Lights test, then a chase theme for 10 minutes) | Smooth, no long freezes; the controller stays responsive in its own web page | Not Run |
| W6 | Off during an animation | Tapping Off turns the strand dark within 1 second and it stays dark (no frames after Off, no return to WLED's own effect) | Not Run |
| W7 | Wi-Fi drop | Power-cycle the router or move the controller out of range during a theme | The app shows Not Responding within about a minute and recovers by itself when it is back | Not Run |
| W8 | Controller reboot during playback | Unplug and replug the controller | The theme resumes by itself | Not Run |
| W9 | Existing segments and presets | With 2 segments and a saved preset in WLED, play a theme, then turn the app's light off | The app's colors cover the whole strand while playing; after Off and 5 seconds, WLED's presets and segments are unchanged | Not Run |
| W10 | Overnight | A theme from sunset to midnight | No dropouts in the app's history; WLED still responsive | Not Run |
| W11 | Not a WLED controller | Type the address of another device with a web page (a printer or router) as a WLED light; Test > Basics | Fails with "not like a WLED controller"; nothing is sent | Not Run |
| W12 | WLED versions | Repeat W1 on the oldest and newest WLED you have (note them) | Power and state work on both (the app checks /json/info and the state with "v": true) | Not Run |

## 3. Tuya

One light per protocol version if you can (3.3, 3.4, 3.5). Note the brand, model and the data points tinytuya lists.

| # | Test | Pass when | Result |
|---|---|---|---|
| T1 | Protocol 3.3 light: Basics | On, off, color and brightness work | Not Run |
| T2 | Protocol 3.4 light: Basics | Same | Not Run |
| T3 | Protocol 3.5 light: Basics | Same | Not Run |
| T4 | Wrong Local Key (change one character) | Basics fails with a key message; the light does nothing; no "success" shown | Not Run |
| T5 | Wrong protocol version | Fails with a key / version message, not a success | Not Run |
| T6 | Colors and brightness | Red, green, blue, white look right; brightness 10% / 100% visibly different | Not Run |
| T7 | Black | A theme with a black step: the strand goes fully off for that step (not dim white) and comes back on the next color | Not Run |
| T8 | A light with other data points (if you have one) | Basics fails with "is not one the app can drive yet" and the light does nothing | Not Run |
| T9 | Wi-Fi drop | As W7 | Not Run |
| T10 | Light reboot during playback | Unplug and replug | The theme resumes by itself | Not Run |
| T11 | Smart Life app open at the same time | Note what happens (some lights take one connection only) | Not Run |
| T12 | Overnight | A theme from sunset to midnight with no dropouts | Not Run |
| T13 | Protocol 3.5 replies | On a 3.5 light, Basics, then 10 minutes of a theme with several colors | Every command completes (3.5 lights number their replies themselves; the app matches them by command) | Not Run |
| T14 | Light check | Basics on each light | The check passes on lights that list 20, 21 and 24 (tinytuya); note any light that does not answer it | Not Run |
| T15 | Light that cannot be checked (if you have one) | Basics with Light Check on Required, then on Skip (Experimental), following docs/tuya-lights.md | Required: refused, the light does nothing. Skip: Basics works; the log notes it | Not Run |
| T16 | Light restarted while off | Play a theme with a black step; unplug the light while it is dark, plug it back in | The next black step turns it off again; the next color turns it on (not left on or off by mistake) | Not Run |
