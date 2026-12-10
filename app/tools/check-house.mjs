// Checks a house drawing (house.json) before you put it in the app's data folder.
// Run from the pi-house-lights folder:  node app/tools/check-house.mjs <path to house.json>
// Problems stop the app from using the file (nothing is saved). Warnings are things that will still work but may not look right.
// Where each light hangs is not in this file: people trace it on the drawing in the app (Add A Light > Where It Hangs). Paste either list back to the AI that made the file and ask it to fix them.
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

export const SHAPES = "rwblogdkteshipq";
const VIEW_ID = /^[a-z0-9-]{1,20}$/;
const WIDTH = 900, GROUND = 440;

/** Checks the text of a house.json. Returns { problems: [...], warnings: [...] }, each a plain sentence. */
export function checkHouse(text) {
  const problems = [], warnings = [];
  let h;
  try { h = JSON.parse(text); } catch (e) { return { problems: ["The file is not valid JSON: " + e.message + ". Ask the AI for the JSON only, with nothing before or after it."], warnings }; }
  if (!h || typeof h !== "object" || Array.isArray(h)) return { problems: ["The file must be one JSON object: { \"views\": [...] }."], warnings };

  const views = Array.isArray(h.views) ? h.views : [];
  if (!views.length) problems.push("There are no views. Add at least one, with id \"front\".");
  const ids = new Set();
  views.forEach((v, i) => {
    const at = "View " + (i + 1) + (v?.name ? " (" + v.name + ")" : "");
    if (!v || typeof v !== "object") return problems.push(at + " is not an object.");
    if (typeof v.id !== "string" || !VIEW_ID.test(v.id)) problems.push(at + ": its id must be 1 to 20 small letters, numbers or dashes, like \"front\" or \"left\".");
    else if (ids.has(v.id)) problems.push(at + ": the id \"" + v.id + "\" is used twice.");
    else ids.add(v.id);
    if (typeof v.name !== "string" || !v.name.trim()) problems.push(at + ": give it a name, like \"Front\".");
    const shapes = Array.isArray(v.shapes) ? v.shapes : null;
    if (!shapes || !shapes.length) return problems.push(at + " has no shapes.");
    shapes.forEach((s, k) => {
      const sat = at + ", shape " + (k + 1);
      if (!Array.isArray(s) || s.length !== 2) return problems.push(sat + " must be [letter, \"x,y x,y ...\"].");
      const [kind, pts] = s;
      if (typeof kind !== "string" || kind.length !== 1 || !SHAPES.includes(kind)) problems.push(sat + ": \"" + kind + "\" is not a shape letter. Use one of " + SHAPES.split("").join(", ") + ".");
      if (typeof pts !== "string") return problems.push(sat + ": the points must be one string, like \"120,290 800,290 800,440 120,440\".");
      const list = pts.trim().split(/\s+/).map((p) => p.split(",").map(Number));
      if (list.some((p) => p.length !== 2 || p.some((n) => !Number.isFinite(n)))) return problems.push(sat + ": every point must be two numbers with a comma between them and a space after each pair.");
      if (list.length < 3) problems.push(sat + " needs at least 3 points.");
      if (list.some(([x, y]) => x < -50 || x > WIDTH + 50 || y < 0 || y > GROUND + 20)) warnings.push(sat + " goes outside the picture (x 0 to 900, y 0 to 440).");
    });
  });
  if (views.length && !ids.has("front")) warnings.push("No view has the id \"front\". Center Out and Edges In use the middle of the front, so they will start from the end of the strand instead.");
  if (views.length > 6) warnings.push("There are " + views.length + " views. Swiping through more than 4 to 6 gets slow on a phone.");

  if (h.frontCenter !== undefined && !(Number.isFinite(h.frontCenter) && h.frontCenter >= 0 && h.frontCenter <= WIDTH)) problems.push("frontCenter must be a number from 0 to 900 (the x of the middle of the front of the house).");

  return { problems, warnings };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const file = process.argv[2];
  if (!file) { console.log("Use: node app/tools/check-house.mjs <path to house.json>"); process.exit(2); }
  let text; try { text = readFileSync(file, "utf8").replace(/^﻿/, ""); } catch (e) { console.log("Could not read " + file + ": " + e.message); process.exit(2); }
  const { problems, warnings } = checkHouse(text), say = (head, list) => { if (list.length) console.log("\n" + head + "\n" + list.map((x, i) => "  " + (i + 1) + ". " + x).join("\n")); };
  say("Problems (the app cannot use the file until these are fixed):", problems);
  say("Warnings (it works, but check these):", warnings);
  console.log(problems.length ? "\nNot ready. Paste the list above to your AI and ask it to fix the file." : "\nReady. Upload it in the app: Get Started on Home, or Settings > Devices > Your House." + (warnings.length ? " Look over the warnings first." : ""));
  process.exit(problems.length ? 1 : 0);
}
