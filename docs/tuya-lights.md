# Wi-Fi Lights (Tuya / Smart Life)

Many Wi-Fi light strands are built on Tuya, even when the box shows another brand (Lumary, and many lights that use the Smart Life or Tuya Smart app). The app can run **some** of them on your home network, with no cloud, once it knows three things about each light:

1. **Device ID**, like `bf1234567890abcdefgh`
2. **Local Key**, 16 letters, numbers or symbols. It is the light's password on your network.
3. **Protocol Version**: 3.3, 3.4 or 3.5

Plus the light's **IP address** on your network.

**Limits (for now):**
1. The whole strand shows one color at a time (the app steps through a theme's colors, one every 3 seconds). A black step switches the strand off, and the next color switches it back on.
2. **Only lights with Tuya's common light settings work:** data point 20 (on / off), 21 (mode, set to `colour`) and 24 (color as hue, saturation and value). Most color bulbs and strands made in the last few years use these, but not all. Before it sends a light anything, the app asks it which data points it has: 20 must be true / false, 21 text and 24 a 12-digit color. If any is missing or holds something else, it says so and sends the light nothing. A light that does not answer the question is not sent anything either (see Lights That Cannot Be Checked). Other layouts (for example 1 / 2 / 5, used by older lights) are not supported yet. tinytuya's wizard (below) lists each light's data points if you want to check first.
3. **Not yet tried on a real light**, on any of the protocol versions (3.3, 3.4, 3.5). It is built from the tinytuya project's protocol code and tested against pretend lights and hand-made test messages. If you try it, please open an issue with your results, including the protocol version.

## Getting The Local Key

Tuya only shows the Local Key through its free developer site. It takes about 15 minutes, once.

1. Make sure the light works in the **Smart Life** app (or Tuya Smart). If your light came with its own brand's app, try adding it to Smart Life instead: lights built on Tuya usually pair with it too.
2. Make a free account at the Tuya Developer Platform: <https://platform.tuya.com>.
3. **Cloud > Development > Create Cloud Project.** Pick "Smart Home" and the data center for where you live (the same region your Smart Life account uses).
4. In the project: **Devices > Link App Account > Add App Account**, then scan the code with the Smart Life app (Me > the scan icon at the top). Your lights now show in the project.
5. Get the keys. The easiest way is **tinytuya**, a free tool that runs on the Pi or any computer with Python:

       pip install tinytuya
       python -m tinytuya wizard

   It asks for the project's **Access ID** and **Access Secret** (on the project's Overview page) and lists every light with its **id**, **key**, **ip** and **version**.

   Without Python: in the Tuya project, **Cloud > API Explorer > Device Management > Query Device Details**, with the Device ID, shows `local_key`.

The key changes if the light is removed from the app and added again. If a light that worked stops answering after that, get the new key and type it in Settings > Devices > Edit.

## Adding It To The App

1. Settings > Devices > Add A Light (name it and mark where it is), then **Connect** > **Tuya / Smart Life** (or **Lumary**).
2. Type the Device ID, IP address and Local Key, and pick the version.
3. Bulbs (Edit, for a strand): any number is fine for a one-color light (it only sets how the strand is drawn on your house).
4. Save, then **Test** > Basics: On, Dim, Full Brightness, All Red, Off.

If Basics fails:
1. "did not accept the Local Key", "refused the command" or "reply could not be trusted": the key or the version is wrong. Try the other versions first.
2. "is not one the app can drive yet": this light does not use Tuya's common light settings (see Limits).
3. "did not say which settings it uses" or "does not answer status questions the usual way": see Lights That Cannot Be Checked.
4. "not responding": the IP address is wrong, the light is off at the plug, or it is on a different network than the Pi. Many routers have a "guest" or "IoT" network that cannot reach other devices.
5. Close the Smart Life app on your phone while testing: some lights only take one connection at a time.

## Lights That Cannot Be Checked

Some lights never answer the app's question about their data points (tinytuya calls some of them "device22" lights). By default the app does not send such a light any command, because it cannot tell whether the commands fit. If you know your light uses data points 20, 21 and 24 (tinytuya's wizard lists them), you can try it anyway, on purpose:

1. Run tinytuya's wizard or scan and check that the light lists 20, 21 and 24. If it does not, stop: the app cannot drive it.
2. Settings > Devices > Edit the light > Light Check > **Skip (Experimental)**, then Save.
3. Stand where you can see the light, then Test > Basics: On, Dim, Full Brightness, All Red, Off. Answer each one honestly.
4. If anything looks wrong (wrong colors, the light does something else, it stops answering), set Light Check back to **Required** and please open an issue with the light's brand, model, version and the data points tinytuya lists.

A light that does answer, but with other data points, is never driven, even with Skip chosen. The Pi's log notes each time a light is driven without the check (`journalctl -u pi-house-lights`).

## Credits

The network protocol follows the open-source tinytuya project (<https://github.com/jasonacox/tinytuya>).
