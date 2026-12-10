# Wi-Fi Lights (Tuya / Smart Life)

Many Wi-Fi light strands are built on Tuya, even when the box shows another brand (Lumary, and many lights that use the Smart Life or Tuya Smart app). The app can run **some** of them on your home network, with no cloud, once it knows three things about each light:

1. **Device ID**, like `bf1234567890abcdefgh`
2. **Local Key**, 16 letters, numbers or symbols. It is the light's password on your network.
3. **Protocol Version**: 3.3, 3.4 or 3.5

Plus the light's **IP address** on your network.

**Limits (for now):**
1. The whole strand shows one color at a time (the app steps through a theme's colors, one every 3 seconds). A black step switches the strand off, and the next color switches it back on.
2. **Only lights with Tuya's common light settings work:** data point 20 (on / off), 21 (mode, set to `colour`) and 24 (color as hue, saturation and value). Most color bulbs and strands made in the last few years use these, but not all. When you test a light, the app asks it which data points it has; if 20 and 24 are missing it says so and sends it nothing. Other layouts (for example 1 / 2 / 5, used by older lights) are not supported yet. tinytuya's wizard (below) lists each light's data points if you want to check first.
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

1. Settings > Devices > Add A Light > **Wi-Fi Light (Tuya / Smart Life)**.
2. Type the Device ID, IP address and Local Key, and pick the version.
3. Bulbs: any number is fine for a one-color light (it only sets how the strand is drawn on your house).
4. Save, then **Test** > Basics: On, Dim, Full Brightness, All Red, Off.

If Basics fails:
1. "did not accept the Local Key", "refused the command" or "reply could not be trusted": the key or the version is wrong. Try the other versions first.
2. "uses other data points": this light does not use Tuya's common light settings (see Limits).
3. "not responding": the IP address is wrong, the light is off at the plug, or it is on a different network than the Pi. Many routers have a "guest" or "IoT" network that cannot reach other devices.
4. Close the Smart Life app on your phone while testing: some lights only take one connection at a time.

## Credits

The network protocol follows the open-source tinytuya project (<https://github.com/jasonacox/tinytuya>).
