# Hardware Acceptance Tests

The automated tests (`node --test app/test/`) use pretend lights and hand-made protocol messages. They cannot show that the app works on a real Raspberry Pi or a real light. This page is the checklist for that. **A test counts as passed only when someone has done it on real hardware and filled in the Result.**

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
| P5 | Other networks refused | From a device on a guest network, a different subnet, or a VPN (not added with `--allow`) | The page does not load (403); `journalctl` shows no crash | Not Run |
| P6 | Outside names refused | On a computer, add a hosts-file entry `test.example` for the Pi's IP; open `http://test.example:8090` | Refused (421) | Not Run |
| P7 | Reboot | `sudo reboot`; wait 2 minutes | The app answers without anyone logging in; a schedule that should be playing plays | Not Run |
| P8 | Update | `git pull && bash setup/install.sh` on a working install | Ends with "Done"; themes, schedules, lights and password are kept; `data/backups/before-update-*` exists | Not Run |
| P9 | Failed update recovery | Break a test on purpose (edit a test so it fails), run `bash setup/install.sh` | Script stops at step 2, says the running app was not touched, prints a `git checkout` command; that command brings back a working app | Not Run |
| P10 | App that does not start | Take port 8090 with another program (`python3 -m http.server 8090`), run the script | Script says the app did not answer, names the port as taken, shows the log; exit code 1 | Not Run |
| P11 | Power cut | Pull the power while a theme plays; plug back in | The app comes back by itself, settings intact, the right theme plays | Not Run |
| P12 | Overnight | Leave it running 12+ hours with a theme playing | `systemctl status` shows no restarts; memory (`ps -o rss -C node`) stays roughly flat (note the numbers at start and end); CPU under 25% on a Pi 3 | Not Run |
| P13 | Service protections | `systemd-analyze security pi-house-lights` | Runs; note the score. The app still reads and writes `data/app` and talks to the lights | Not Run |
| P14 | Folder with a space | Clone into `~/my lights/pi-house-lights` and install | Installs and starts | Not Run |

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
| T8 | A light with other data points (if you have one) | Basics fails with "uses other data points" and the light does nothing | Not Run |
| T9 | Wi-Fi drop | As W7 | Not Run |
| T10 | Light reboot during playback | Unplug and replug | The theme resumes by itself | Not Run |
| T11 | Smart Life app open at the same time | Note what happens (some lights take one connection only) | Not Run |
| T12 | Overnight | A theme from sunset to midnight with no dropouts | Not Run |
