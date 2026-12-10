# Teach The App A New Light

The app knows Govee (LAN Control), WLED and Tuya / Smart Life Wi-Fi lights. If yours is something else, an AI chat (Claude, ChatGPT, Gemini or another) can help you write a driver for it. A driver is one small file; the rest of the app does not change.

## Before You Start

1. **Find out how the light can be controlled on your network.** Search for "<brand> <model> local control", "LAN API" or "Home Assistant". If Home Assistant can run it without the cloud, there is usually a way. If the light only works through the brand's cloud or Bluetooth, the app cannot drive it (yet).
2. **Run the test kit on a Pretend Light** (Settings > Devices > Add A Light, then Connect > Pretend Light, then Test) to see what the tests look like, then note what your real light can do in its own app: every bulb a different color? sections? only one color?

## The Prompt

Start a new chat, attach these files from this repo, and paste the prompt:

1. `app/server/drivers/README.md` (what a driver must do)
2. `app/server/drivers/template.mjs` (the starting point)
3. `app/server/drivers/wled.mjs` (a finished example; attach `tuya.mjs` instead if your light uses an encrypted TCP connection)
4. `app/shared/kinds.js` (where the new kind is listed)

```
I want to add a new kind of light to an open-source holiday lights app that runs on Node.js (no outside packages allowed).
I attached the driver guide, the driver template, an example driver and kinds.js.

My light: [brand and model]
How it can be controlled on my network: [what you found: a link to its local API docs, a Home Assistant integration, or "please help me find out"]
What it can show: [every bulb a different color / sections / one color for the whole strand]

Please:
1. Tell me if this light can be controlled locally, and how, before writing any code. If you are not sure, say so and tell me what to look up.
2. Write the driver file, following the guide and the template exactly (async methods, "not responding" errors, no outside packages, never send anything until the app calls a method).
3. Give me the entry to add to KINDS in kinds.js and the line to add to MAKERS in app/server/drivers/index.mjs.
4. Write tests for app/test/drivers.test.mjs that pretend to be the light, like the existing tests.
5. Tell me exactly where each piece goes.
```

## Trying It

1. Put the files in place and run the tests from the repo folder: `node --test app/test/*.test.mjs`. Paste any failures back to the AI.
2. Restart the app (`sudo systemctl restart pi-house-lights` on the Pi), add your light in Settings > Devices, and run the test kit.
3. Tap **Copy Results For Your AI** and paste the results into the same chat. The AI can tell from them what to fix (for example, if the colors are in the wrong order, or only part of the strand lights).
4. When it works, please share it: open a pull request or an issue with the driver, so others with the same light can use it.

## Using An AI Coding Tool

If you use an AI tool that works in your copy of the repo (Claude Code, Codex, Cursor and others), it reads `AGENTS.md` at the top of the repo, which explains the layout and rules. Ask it: "Add a driver for my <brand> <model> light, following app/server/drivers/README.md."
