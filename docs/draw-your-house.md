# Draw Your House

The app shows your lights on a drawing of your house, and you tell it where each light hangs by tapping along it on that drawing. The app has no built-in house, so **do this before you set up the app**: have any AI chat (Claude, ChatGPT, Gemini or another that can read photos) turn photos of your house into a `house.json` file. Then upload that file in the app's Get Started list.

The AI never connects to the app or your lights. It only writes a text file.

## What You Need
1. **A photo of each side of the house** you want to see: front, left side, back and right side. Stand back far enough to get the whole side, as straight on as you can, in daylight. One side (just the front) is fine too.
2. **The two example files** from this repo's `examples` folder: `single-story-house.json` and `two-story-house.json`. They are made-up houses. The AI copies their format and drawing style, so it gets the file right the first time. On GitHub, open each file and use the download button.

You do not need to know where your strands hang or how many bulbs they have. After you upload the drawing, the app asks you to trace each light on it, and its test kit counts the bulbs.

## Steps
1. Open a new chat in your AI.
2. Attach your photos and both example files.
3. Copy the prompt below and send it.
4. Download the file the AI made and name it `house.json`. If it gave a code block instead, copy it into a plain text editor and save it as `house.json` (in Notepad, set Save As Type to All Files so it does not become `house.json.txt`).
5. Optional: the app checks the file when you upload it (step 6), but you can also check it on a computer first. In the `pi-house-lights` folder run:

       node app/tools/check-house.mjs path/to/house.json

   If it lists problems, paste the list back to the AI and ask it to fix them.
6. Upload it in the app: **Upload House** in Get Started on the Home page, or Settings > Devices > Your House > **Upload House Drawing**. The app checks it first: if something is wrong, nothing changes and it lists the problems, with a Copy The List button so you can paste them back to the AI. Download Current Drawing gets the file back.
7. Look at it on the Home page (swipe the house to see each side). Ask the AI for changes in plain words, like "the garage door should be wider" or "the porch roof is too tall." Repeat steps 4 to 6.
8. Add your lights. For each one, Add A Light asks which side of the house it starts on, then you trace **Where It Hangs**: tap along it on the drawing, starting at bulb 1 (a single bulb is one tap). When it goes around a corner or through the attic to another side, tap **Go To Next Side** and pick that side. Taps snap to the roof edges and corners, so they do not need to be perfect.

If you upload a new drawing later, lights keep their traced spots. If the new drawing is very different, check Where It Hangs for each light (Settings > Devices > Edit).

## The Prompt

Copy everything in the box.

```
Please draw my house as a house.json file for a holiday lights app. I attached photos of my house and two example files, single-story-house.json and two-story-house.json, from the app's examples folder. Copy their format and drawing style exactly; only the house is different. Use whichever example is closer to my house as your starting point.

THE DRAWING
1. One "view" per photo, in this order if I sent them: front, left side, back, right side. Use the ids "front", "left", "back" and "right", with the names "Front", "Left Side", "Back" and "Right Side". Always include "front".
2. Each view is 900 wide. The ground is at y = 440 and y goes DOWN the page, so a higher point has a smaller y. A single-story wall is about 150 high (top at about y = 290) with the roof peak around y = 190. A two-story house reaches up to about y = 60. Center the house around x = 450 and leave a little room on each side.
3. Draw each side as if I am standing facing it. So on the Left Side the front of the house is on the right, on the Back the left side is on the right, and on the Right Side the front is on the left.
4. Shapes are ["letter", "x,y x,y x,y ..."]: the points go around the outline of one flat shape. Later shapes are drawn on top of earlier ones, so draw walls first, then roofs, then doors and windows.
5. Letters: r roof, w siding, b board and batten, l wall in shadow (a set-back wall or chimney), o garage door, e door, t trim, k porch shade, d window, q small window, i tall window, s sliding door. Use d, q, i and s for windows (no lit windows).
6. Roof edges that line up in the photo (like a garage gutter and the porch gutter next to it) must use exactly the same y, so a light traced along them is one straight line. Use the same x for walls that line up. Lights are traced along roof edges, so draw every roof edge where lights could hang, including gutters, gables and porch roofs.
7. Keep it simple: walls, roof sections, garage doors, doors, windows, a porch or chimney if there is one. Skip plants, cars, gutters and small details. Get the proportions right: roof pitch, where the garage is, how many windows and where.
8. Set "frontCenter" to the x of the middle of the front of the house (usually the front door or the center of the main roof).

Give me the complete file as a download named house.json. If you cannot make files, reply with the JSON only, in one code block, with nothing before or after it. Keep the "key" section from the examples, and change "about" to describe my house. Do not add a "runs" section.
```

## Tips
1. The AI guesses positions from your photos, so the first try is rarely perfect. Two or three rounds of plain-words changes usually get it close.
2. If a roof edge where your lights hang is missing or in the wrong place, ask the AI to fix that edge, like "add the gutter over the porch." If two edges that should line up do not, ask it to "make those roof edges the same height."
3. If the house looks squashed, tell the AI which part is wrong and what it should look like ("the garage is about a third of the front, not half").
4. Nothing in the file is sent anywhere. Do not put your address or house number in it if you plan to share it.
