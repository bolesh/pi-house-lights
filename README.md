# Pi House Lights

Run your house's holiday lights from a Raspberry Pi: themes, schedules, holidays and a phone-friendly web app, all on your home network with no cloud and no account.

- **Themes:** 56 ready-made themes (Christmas, New Year's, every holiday through Thanksgiving, everyday whites and more) and an editor for your own: colors, motion (chase, twinkle, fade and more), speed, direction and brightness, with a live preview on a drawing of your house.
- **Schedules:** a calendar of what plays each night, theme groups that pick a different theme every night, and playlists that change themes through the evening.
- **Holidays:** built-in US holidays that turn on by themselves, at sunset for your town or at a set time.
- **Your house:** the app draws your lights on your own house, and you trace where each light hangs by tapping along it. Any AI chat turns photos of your house into the drawing before you set up the app (see [Draw Your House](docs/draw-your-house.md)).
- **Add A Light test kit:** step-by-step tests that find out how your strand works (how many bulbs, which end is bulb 1, where it hangs) while you watch and tap answers.
- **Pretend lights:** try everything on a computer before any real light is set up.

## Lights It Works With

| Kind | Status |
|---|---|
| Govee lights with **LAN Control** (Permanent Outdoor, string and strip lights) | Runs every night on the strands this app was first built for (Govee Pro Outdoor, H706C) |
| **WLED** controllers (ESP32 / ESP8266 with any WS2812-style strand) | Built and tested against a pretend controller; not yet tried on a real one. In WLED, Config > Sync Interfaces > Receive UDP Realtime must be on |
| **Tuya / Smart Life** Wi-Fi lights that use Tuya's common light settings (data points 20, 21 and 24; not every Tuya light does) | One color at a time. Built and tested against a pretend light; not yet tried on a real one, on any protocol version. Needs a key from Tuya's free developer site: see [Wi-Fi Lights (Tuya)](docs/tuya-lights.md) |
| Something else | An AI can help you add it: see [Teach The App A New Light](docs/teach-a-new-light.md) |

If you try a light marked "not yet", please open an issue with what worked and what did not.

## What You Need

1. A **Raspberry Pi** 3, 4 or 5 with a power supply and a microSD card (8 GB or more). The original app runs on a Pi 5; any of these is plenty. A Pi 2 also works (tested on a Pi 2 Model B v1.1 with the 32-bit OS): the install takes longer, then the app runs smoothly. A Pi 1 or Pi Zero (first version) cannot run it.
2. **Raspberry Pi OS Lite** (64-bit is best). No screen or keyboard is needed.
3. Lights from the list above, on the **same home network** as the Pi.
4. A phone or computer to open the app.
5. **A drawing of your house** (`house.json`). Make it first, with any AI chat and photos of your house: see [Draw Your House](docs/draw-your-house.md). The app has no built-in house: every light is traced on yours.

## Set Up On A Raspberry Pi

1. **Put Raspberry Pi OS Lite on the card** with [Raspberry Pi Imager](https://www.raspberrypi.com/software/). Choose your Pi model, then **Raspberry Pi OS (other) > Raspberry Pi OS Lite** (64-bit on a Pi 3, 4 or 5), then your card. Imager then walks through its **Customisation** pages (in older versions of Imager they are under Edit Settings):
   1. **Hostname:** a name like `lights` (the app will be at `http://lights.local`). If you already have a device with that name, pick another.
   2. **Localisation:** your time zone, so schedules start on time.
   3. **User:** a username and password.
   4. **Wi-Fi:** your home Wi-Fi, or skip it and plug the Pi into your router with a cable.
   5. **Remote access:** turn **SSH** on, with password login.
   6. **Raspberry Pi Connect:** leave it **off**. The app does not need it.
2. Put the card in the Pi, power it on and give it a couple of minutes.
3. **Connect to it** from a computer: open Terminal (Mac, Linux) or PowerShell (Windows) and type `ssh <username>@<hostname>.local`, for example `ssh pi@lights.local`.
4. **Install the app:**

       sudo apt-get update && sudo apt-get install -y git
       git clone https://github.com/bolesh/pi-house-lights.git
       cd pi-house-lights
       bash setup/install.sh

   It installs Node.js if needed, checks the app, sets it to start at boot, starts it and waits until it answers. It takes a few minutes the first time. At the end it shows the addresses that work and a **setup code**, like `K7QM-2XPA`.
5. **Open the app** on your phone: `http://<hostname>.local` (like `http://lights.local`). If that name does not work on your phone, use another address the script printed.
6. **Create your password** with the setup code. Only someone who can see the Pi's screen or log in to it has the code, so nobody else on your network can take the app over before you do. To see the code again: `cat data/app/setup-code.txt` (in the pi-house-lights folder).
7. **Follow Get Started on the Home page.** It lists the rest in order, with a button for each:
   1. **Set your town** for sunset times.
   2. **Upload your house:** the `house.json` your AI made (see [Draw Your House](docs/draw-your-house.md)). It is also in Settings > Devices > Your House.
   3. **Add your first light:** name it and pick its type (**Strand** or **Single Bulb**). Pick the side of the house it starts on, then trace where it hangs: tap along it on your house drawing, starting at bulb 1. When it goes around a corner or through the attic to another side, tap **Go To Next Side** and pick that side. A single bulb is one tap. You do not need to know how many bulbs a strand has.
   4. **Connect it:** pick its brand (Govee, Lumary, Tuya / Smart Life), a generic controller (WLED), or a Pretend Light for trying the app, and type in how to reach it. Until then it shows as Not Connected and the app sends it nothing.
   5. **Test it:** the test kit counts the bulbs and finds which end is bulb 1 while you watch.

## Try It On Your Computer First

With [Node.js](https://nodejs.org) 20 or newer:

    git clone https://github.com/bolesh/pi-house-lights.git
    cd pi-house-lights
    node app/server/main.mjs --pretend

Open <http://localhost:8090>. With `--pretend`, every light is a pretend one, so nothing on your network is touched. Upload a house drawing (one of the made-up houses in `examples/` works) and add a Pretend Light in Settings > Devices to see themes play on it.

## Everyday Use

1. **Update:** `cd ~/pi-house-lights && git pull && bash setup/install.sh`. Your themes, schedules and lights are kept (they live in `data/app`, which updates never replace). `git pull` alone changes nothing that runs: the app runs a checked copy in `release/current`, which only the install script replaces, after the tests pass. Before switching, the script stops the app and copies `data/app` and the old service file to `data/backups/before-update-<date>` (it keeps the last 5).
2. **If an update does not work:** the script checks that the new version really started (the service's own process answers, with the new version). If not, it goes back by itself to the copy that worked before, with its service file and your data from just before the update, and says so. If the tests fail, it stops before touching the running app. To go back by hand later: `git checkout <version> && bash setup/install.sh` (the last working version is in `data/last-good-version`).
3. **Back up:** Settings > General > Backup downloads your themes, groups, schedules and lights as one file. Wi-Fi (Tuya) Local Keys are left out of it, so the file is safe to keep anywhere; the Pi's own daily backups (`data/app/backups`, 30 days) keep them.
4. **See what the app is doing:** `journalctl -u pi-house-lights -f` (Ctrl+C to stop watching).
5. **Restart it:** `sudo systemctl restart pi-house-lights`.
6. **Forgot the password:** `node app/tools/reset-password.mjs data/app`, then `sudo systemctl restart pi-house-lights`, and create a new one with the new setup code (`cat data/app/setup-code.txt`).
7. **Remove it:** `bash setup/uninstall.sh` (keeps your data; delete the folder to remove everything).

## Help

1. **The page does not open:** check that the phone is on the same network as the Pi (not a guest network), then try the `http://<ip>:8090` address. `sudo systemctl status pi-house-lights` shows whether the app is running. A phone on a different home network than the Pi (some mesh systems make one) is refused: see Safety And Privacy, item 2.
2. **A light says Not Responding:** check that it has power and is on the same network. For Govee, LAN Control must be on in the Govee Home app. For WLED and Tuya, check the address in Settings > Devices (giving the light a fixed address in your router stops it from changing).
3. **The colors are in the wrong place or the wrong order:** run the test kit (Settings > Devices > Test). It finds the bulb count, which end is bulb 1 and where the strand hangs.

## Safety And Privacy

1. **Only your home network.** The app answers the Pi itself and devices on the networks of the Pi's wired and Wi-Fi connections, and refuses everyone else, including other private networks, VPNs, and virtual or container networks on the Pi (WireGuard, Tailscale, Docker and the like are never trusted on their own). It also refuses pages that reach it by an outside name (so a website cannot point its own name at the Pi). Do not open a port for it on your router: it is not built to be on the internet.
2. **Another home network or a VPN** you trust can be added on purpose, on the Pi, in the pi-house-lights folder: `node app/tools/networks.mjs` shows the Pi's connections and which are trusted; `node app/tools/networks.mjs allow 10.8.0.0/24` lets that network open the page; `node app/tools/networks.mjs lights 10.20.0.0/24` lets lights be on a separate network for smart devices; `node app/tools/networks.mjs interfaces eth0,wg0` trusts exactly those connections. The choices are saved in `data/app/network.json`, kept through restarts and updates, and used within 30 seconds. Only private networks (10.x, 172.16-31.x, 192.168.x), no wider than /16, are accepted. If `network.json` gets damaged (cut short, not valid JSON, not one { ... } object, or unreadable), the app never falls back to trusting more: it keeps the last good settings, or, right after a restart, trusts no connection (only the Pi itself) until you fix or delete the file. The log says which. A web proxy on the Pi itself counts as the Pi, so if you put one in front of the app, the proxy decides who gets in.
3. **Password and setup code.** Everything except the login page needs your password. The first password needs the setup code from the Pi. Five wrong tries in a row means a one-minute wait.
4. **Plain `http`, no padlock.** The password and the login cookie travel unencrypted on your home network, like most home devices (printers, routers, smart plugs). Anyone who can watch your Wi-Fi traffic could see them, so use a Wi-Fi password, do not run the app on a guest or public network, and use a password you do not use anywhere else. HTTPS is not built in: a home device cannot get a certificate phones trust without a domain name and an outside service, and a self-made one shows a warning on every phone.
5. **Staying logged in.** A phone or computer stays logged in while it is used; one that has not opened the app for 180 days must log in again. Settings > General > Password > Log Out All Devices ends every login at once.
6. **Lights.** The app only sends commands to lights on the Pi's trusted networks (or a lights network you added), never to the Pi itself or to a network's broadcast address, checked on the address a light's name really points to.
7. **Secrets.** A Wi-Fi light's Local Key is never sent to the page and is left out of the Backup download. On the Pi, the app's files are readable only by your user, and the service runs with only the rights it needs (see `setup/service.mjs`).
8. Nothing is sent to any outside service, except a city lookup when you type your town for sunset times (Open-Meteo, no account).

## For Developers

1. Plain Node.js, no packages to install. Tests: `node --test app/test/*.test.mjs`.
2. `app/server` is the Pi side (web server, schedule, drivers in `app/server/drivers`), `app/web` is the page, `app/shared` is used by both.
3. [AGENTS.md](AGENTS.md) explains the layout and rules for people and AI coding tools alike.

## License

MIT. See [LICENSE](LICENSE).
