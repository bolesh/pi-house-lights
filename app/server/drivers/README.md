# Light Drivers

A driver is the only part of the app that knows how to talk to one kind of light. Everything else (themes, schedules, the calendar, the test kit) works the same for every kind.

| Kind | File | Shows | Tried on real lights |
|---|---|---|---|
| Pretend Light | `pretend.mjs` | Every bulb, in the app only | Not a real light |
| Govee (LAN Control) | `govee.mjs`, `govee-finder.mjs` | Every bulb (up to 120); a single bulb gets one color (`GoveeBulb`) | Strands: yes, Govee Pro Outdoor (H706C). Single bulbs: not yet |
| WLED | `wled.mjs` | Every bulb (up to 300) | Not yet |
| Tuya / Smart Life, Lumary | `tuya.mjs` | One color at a time | Not yet |

If you try one marked "Not yet", please open an issue with what worked and what did not (the test kit's **Copy Results For Your AI** text is perfect for this).

## What A Driver Does

A driver is an object with these methods. Each one is `async`, and each throws an `Error` when the light does not answer (use the message `"not responding"` for that, so the app shows the light as Not Responding and keeps retrying).

| Method | Required | What it does |
|---|---|---|
| `setPower(on)` | Yes | Turn the light on (`true`) or off (`false`). |
| `setBrightness(level)` | Yes | Brightness from 1 to 100. |
| `setColors(colors)` | One of these two | One `[r, g, b]` (0 to 255) per bulb, called about 8 times a second while a theme plays. For lights that take every bulb. |
| `setColor([r, g, b])` | One of these two | One color for the whole light. For lights that cannot color each bulb: the app steps through a theme's colors on it, one every 3 seconds. |
| `status()` | No | What the light reports: `{ on: true }`, or `null` if it does not answer. |
| `close()` | No | Let go of sockets and timers (the light was removed or changed). |
| `setPoints(colors)`, `scene(code)`, `section(k, color)` | No | Extra test kit patterns. Only Govee has them. |

Rules every driver should follow:
1. Never send anything until the app calls a method. Loading the app must not change any light.
2. Send only to the address the person typed (or, like Govee, a light confirmed by its own ID). Never sweep the network unless the person taps a Find button.
   Get that address from `lightAddress(host, { home: ctx.home })` (`../network.mjs`) and connect to the address it returns: it refuses addresses off the Pi's trusted networks, the Pi itself and broadcast addresses, and it checks the address a name really points to.
   Check every reply against the light's own protocol before counting a command as done (see `wled.mjs` and `tuya.mjs`): "some reply came back" is not enough.
3. Be gentle: if the light cannot take 8 updates a second, skip updates that change nothing, or send at most every so often (see `tuya.mjs`, which only sends when the color changes).
4. No outside packages. The app runs on plain Node.js, so it installs with one command and nothing to update.

## Adding A New Kind Of Light

1. Copy `template.mjs` to `<kind>.mjs` and fill it in.
2. Add the kind to `KINDS` in `app/shared/kinds.js`: its name, its `group` on the Connect screen (`"brand"`, `"generic"` or `"testing"`), how many bulbs it can take, `paint` (`"bulbs"` or `"one"`), a help line, and the fields the person types in Connect (with a check for each). A brand built on another kind's protocol can reuse it with `driver` (Lumary uses `tuya`). A light's type (Strand or Single Bulb, `TYPES`) is separate: a driver for a single bulb gets one color per frame.
3. Add one line to `MAKERS` in `index.mjs` (pass `home: ctx.home` on to the driver).
4. Add tests in `app/test/drivers.test.mjs` (pretend the light's side, like the Tuya tests do).
5. Run `node --test app/test/*.test.mjs`, then add the light in Settings > Devices and run the test kit on it.

`docs/teach-a-new-light.md` has a prompt that walks any AI through these steps with you.
