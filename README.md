# Pi House Lights

Run your house's holiday lights from a Raspberry Pi: themes, schedules, holidays and a phone-friendly web app, all on your home network with no cloud and no account.

- **Themes:** 56 ready-made themes (Christmas, New Year's, every holiday through Thanksgiving, everyday whites and more) and an editor for your own: colors, motion (chase, twinkle, fade and more), speed, direction and brightness, with a live preview on a drawing of your house.
- **Schedules:** a calendar of what plays each night, theme groups that pick a different theme every night, and playlists that change themes through the evening.
- **Holidays:** built-in US holidays that turn on by themselves, at sunset for your town or at a set time.
- **Your house:** the app draws your lights on your own house. Any AI chat can turn photos of your house into the drawing (see [Draw Your House](docs/draw-your-house.md)).
- **Add A Light test kit:** step-by-step tests that find out how your strand works (how many bulbs, which end is bulb 1, where it hangs) while you watch and tap answers.
- **Pretend lights:** try everything on a computer before any real light is set up.

## Lights It Works With

| Kind | Status |
|---|---|
| Govee lights with **LAN Control** (Permanent Outdoor, string and strip lights) | Runs every night on the strands this app was first built for (Govee Pro Outdoor, H706C) |
| **WLED** controllers (ESP32 / ESP8266 with any WS2812-style strand) | Built and tested against a pretend controller; not yet tried on a real one |
| **Tuya / Smart Life** Wi-Fi lights (including brands built on Tuya, such as Lumary) | One color at a time. Built and tested against a pretend light; not yet tried on a real one. Needs a key from Tuya's free developer site: see [Wi-Fi Lights (Tuya)](docs/tuya-lights.md) |
| Something else | An AI can help you add it: see [Teach The App A New Light](docs/teach-a-new-light.md) |

If you try a light marked "not yet", please open an issue with what worked and what did not.

## What You Need

1. A **Raspberry Pi** 3, 4 or 5 with a power supply and a microSD card (8 GB or more). The original app runs on a Pi 5; any of these is plenty.
2. **Raspberry Pi OS Lite** (64-bit is best). No screen or keyboard is needed.
3. Lights from the list above, on the **same home network** as the Pi.
4. A phone or computer to open the app.

## Set Up On A Raspberry Pi

1. **Put Raspberry Pi OS Lite on the card** with [Raspberry Pi Imager](https://www.raspberrypi.com/software/). Before writing, open the settings (Edit Settings) and set:
   1. a **hostname**, like `lights` (the app will be at `http://lights.local`)
   2. a **username and password**
   3. your **Wi-Fi** (or plug the Pi into your router)
   4. **SSH** on (Services tab)
2. Put the card in the Pi, power it on and give it a couple of minutes.
3. **Connect to it** from a computer: open Terminal (Mac, Linux) or PowerShell (Windows) and type `ssh <username>@<hostname>.local`, for example `ssh pi@lights.local`.
4. **Install the app:**

       sudo apt-get update && sudo apt-get install -y git
       git clone https://github.com/bolesh/pi-house-lights.git
       cd pi-house-lights
       bash setup/install.sh

   It installs Node.js if needed, checks the app, sets it to start at boot and starts it. It takes a few minutes the first time.
5. **Open the app** on your phone: `http://<hostname>.local` (like `http://lights.local`). If that name does not work on your phone, use the `http://<ip>:8090` address the script printed.
6. **Create your password** (within an hour of starting the app).
7. **Add your first light:** Settings > Devices > Add A Light. Then tap **Test** and walk through the test kit.
8. **Set your town** for sunset times: Settings > General > Location For Sunset.

## Try It On Your Computer First

With [Node.js](https://nodejs.org) 20 or newer:

    git clone https://github.com/bolesh/pi-house-lights.git
    cd pi-house-lights
    node app/server/main.mjs --pretend

Open <http://localhost:8090>. With `--pretend`, every light is a pretend one, so nothing on your network is touched. Add a Pretend Light in Settings > Devices to see themes play on the house drawing.

## Everyday Use

1. **Update:** `cd ~/pi-house-lights && git pull && bash setup/install.sh`. Your themes, schedules and lights are kept (they live in `data/app`, which updates never touch).
2. **Back up:** Settings > General > Backup downloads everything as one file.
3. **See what the app is doing:** `journalctl -u pi-house-lights -f` (Ctrl+C to stop watching).
4. **Restart it:** `sudo systemctl restart pi-house-lights`.
5. **Forgot the password:** `node app/tools/reset-password.mjs data/app`, then restart the app and create a new one.
6. **Remove it:** `bash setup/uninstall.sh` (keeps your data; delete the folder to remove everything).

## Help

1. **The page does not open:** check that the phone is on the same network as the Pi (not a guest network), then try the `http://<ip>:8090` address. `sudo systemctl status pi-house-lights` shows whether the app is running.
2. **A light says Not Responding:** check that it has power and is on the same network. For Govee, LAN Control must be on in the Govee Home app. For WLED and Tuya, check the address in Settings > Devices (giving the light a fixed address in your router stops it from changing).
3. **The colors are in the wrong place or the wrong order:** run the test kit (Settings > Devices > Test). It finds the bulb count, which end is bulb 1 and where the strand hangs.

## Safety And Privacy

1. The app only answers devices on your home network, and everything except the first page needs your password. Do not open a port for it on your router: it is not built to be on the internet.
2. The page is plain `http` (no padlock), which is normal for a device on a home network.
3. Nothing is sent to any outside service, except a city lookup when you type your town for sunset times (Open-Meteo, no account).

## For Developers

1. Plain Node.js, no packages to install. Tests: `node --test app/test/`.
2. `app/server` is the Pi side (web server, schedule, drivers in `app/server/drivers`), `app/web` is the page, `app/shared` is used by both.
3. [AGENTS.md](AGENTS.md) explains the layout and rules for people and AI coding tools alike.

## License

MIT. See [LICENSE](LICENSE).
