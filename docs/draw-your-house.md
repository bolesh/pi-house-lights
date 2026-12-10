# Draw Your House

The app shows your lights on a drawing of a house. Out of the box it is a made-up house. To see your own house, have any AI chat (Claude, ChatGPT, Gemini or another that can read photos) turn photos of your house into a `house.json` file, then drop that file into the app.

The AI never connects to the app or your lights. It only writes a text file.

## What You Need
1. **A photo of each side of the house** you want to see: front, left side, back and right side. Stand back far enough to get the whole side, as straight on as you can, in daylight. One side (just the front) is fine too.
2. **Where your strands hang** (or will hang). For each strand: where bulb 1 is (usually the end with the plug or controller), which way it runs, and where it ends. You do not need bulb counts: the app's test kit (Settings > Devices > Test) counts them after the light is added. For example: "Starts at the left corner of the garage, runs along the front roofline to the right corner, then up the right side gable and down to the back."
3. **The example file** `app/web/house.json` from this repo. The AI copies its style.

## Steps
1. Open a new chat in your AI.
2. Attach your photos and the example `house.json`.
3. Copy the prompt below, fill in the part about your strands, and send it.
4. Download the file the AI made and name it `house.json`. If it gave a code block instead, copy it into a plain text editor and save it as `house.json` (in Notepad, set Save As Type to All Files so it does not become `house.json.txt`).
5. Optional: the app checks the file when you upload it (step 6), but you can also check it on a computer first. In the `pi-house-lights` folder run:

       node app/tools/check-house.mjs path/to/house.json

   If it lists problems, paste the list back to the AI and ask it to fix them.
6. Upload it in the app: **Upload House** in Get Started on the Home page, or Settings > Devices > Your House > **Upload House Drawing**. The app checks it first: if something is wrong, nothing changes and it lists the problems, with a Copy The List button so you can paste them back to the AI. Download Current Drawing gets the file back; Use The Example House goes back to the example (yours is kept in the app's backups).
7. Look at it on the Home page (swipe the house to see each side). Ask the AI for changes in plain words, like "the garage door should be wider" or "the porch roof is too tall." Repeat steps 4 to 6.
8. In Settings > Devices, edit each light and pick its place under **Where It Hangs**.

To go back to the made-up house, delete `house.json` from the data folder.

## The Prompt

Copy everything in the box.

```
Please draw my house as a house.json file for a holiday lights app. I attached photos of my house and an example house.json. Copy the example's format and drawing style exactly; only the house is different.

THE DRAWING
1. One "view" per photo, in this order if I sent them: front, left side, back, right side. Use the ids "front", "left", "back" and "right", with the names "Front", "Left Side", "Back" and "Right Side". Always include "front".
2. Each view is 900 wide. The ground is at y = 440 and y goes DOWN the page, so a higher point has a smaller y. A single-story wall is about 150 high (top at about y = 290) with the roof peak around y = 190. A two-story house reaches up to about y = 60. Center the house around x = 450 and leave a little room on each side.
3. Draw each side as if I am standing facing it. So on the Left Side the front of the house is on the right, on the Back the left side is on the right, and on the Right Side the front is on the left.
4. Shapes are ["letter", "x,y x,y x,y ..."]: the points go around the outline of one flat shape. Later shapes are drawn on top of earlier ones, so draw walls first, then roofs, then doors and windows.
5. Letters: r roof, w siding, b board and batten, l wall in shadow (a set-back wall or chimney), o garage door, e door, t trim, k porch shade, d window, q small window, i tall window, s sliding door. Use d, q, i and s for windows (no lit windows).
6. Roof edges that line up in the photo (like a garage gutter and the porch gutter next to it) must use exactly the same y, so a strand along them is one straight line. Use the same x for walls that line up.
7. Keep it simple: walls, roof sections, garage doors, doors, windows, a porch or chimney if there is one. Skip plants, cars, gutters and small details. Get the proportions right: roof pitch, where the garage is, how many windows and where.
8. Set "frontCenter" to the x of the middle of the front of the house (usually the front door or the center of the main roof).

THE STRANDS ("runs")
9. A run is one place a strand can hang. Its path is a list of parts [view, x1, y1, x2, y2] in the order the strand runs, starting at bulb 1. Each part is one straight line along a roof edge, so follow the roof's outline points exactly. Do not add bulb counts; the app spreads the bulbs out by length.
10. A run can go around a corner onto the next view: the part on the next view starts at that view's matching corner.
11. Give each run a short id (small letters and dashes, like "front-roofline") and a name in Title Case, like "Front Roofline".
12. Add a run for each of my strands below, plus a few common extras: the whole front roofline, and all the way around the house if my roofline allows it.

MY STRANDS
[Describe each strand: where bulb 1 is, which way it runs and where it ends. Or write "Not hung yet".]

Give me the complete file as a download named house.json. If you cannot make files, reply with the JSON only, in one code block, with nothing before or after it. Keep the "about" and "key" sections from the example, and change "about" to describe my house.
```

## Tips
1. The AI guesses positions from your photos, so the first try is rarely perfect. Two or three rounds of plain-words changes usually get it close.
2. If a strand looks like it floats above the roof or cuts through it, ask the AI to "put the run exactly on the roof edge points of that view." If a line that should be straight has a kink, ask it to "make those roof edges the same height."
3. If the house looks squashed, tell the AI which part is wrong and what it should look like ("the garage is about a third of the front, not half").
4. Another example to show the AI: `examples/two-story-house.json` (a two-story house with an attached garage).
5. Nothing in the file is sent anywhere. Do not put your address or house number in it if you plan to share it.
