// One password, no user accounts. Kept in its own file so it is never in the app's backups.
// Only a salted scrypt hash of the password and hashes of the device tokens are saved.
// The first password needs the setup code: made on the Pi when there is no password yet, saved in setup-code.txt (readable only by the Pi's user)
// and shown by the install script, so only someone with access to the Pi can create the password. It is deleted once the password exists.
import { existsSync, mkdirSync, readFileSync, rmSync, openSync, writeSync, closeSync } from "node:fs";
import { join } from "node:path";
import { randomBytes, randomInt, createHash, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { writeJson } from "./file.mjs";

const kdf = promisify(scrypt), COST = { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const MAX_TRIES = 5, WAIT_MS = 60000, MAX_DEVICES = 50;
/** A device that has not opened the app for this long must log in again. */
export const IDLE_MS = 180 * 86400000;
const TOUCH_MS = 86400000; // "last seen" is saved at most once a day per device, to spare the SD card
const ABC = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // no 0 / O or 1 / I, so it is easy to read and type
const sha = (t) => createHash("sha256").update(t).digest("hex");
const fail = (m, code) => Object.assign(new Error(m), { code });
const check = (p) => {
  if (typeof p !== "string" || p.length < 8) throw fail("Use at least 8 characters.", "BAD");
  if (p.length > 200) throw fail("That password is too long.", "BAD");
};
const hash = async (p, salt) => kdf(p.normalize("NFC"), salt, 32, COST);
const tidy = (c) => String(c ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");

export class Auth {
  #file; #codeFile; #now; #data; #tries = 0; #until = 0; #creating = false; #code = null;
  constructor(dir, { now = () => Date.now() } = {}) {
    mkdirSync(dir, { recursive: true });
    this.#file = join(dir, "login.json"); this.#codeFile = join(dir, "setup-code.txt"); this.#now = now;
    const saved = existsSync(this.#file); this.#data = saved ? JSON.parse(readFileSync(this.#file, "utf8")) : null; // a damaged file stops startup: it must never reopen the create screen
    if (saved && !(typeof this.#data?.hash === "string" && typeof this.#data.salt === "string" && Array.isArray(this.#data.devices))) throw new Error("login.json is damaged.");
    if (!saved) this.#code = this.#readCode() ?? this.#makeCode();
    else if (existsSync(this.#codeFile)) rmSync(this.#codeFile, { force: true });
  }
  get hasPassword() { return !!this.#data; }
  get devices() { return this.#data?.devices.length ?? 0; }
  /** The setup code, as XXXX-XXXX, while there is no password (null after). */
  get setupCode() { return this.#code ? this.#code.slice(0, 4) + "-" + this.#code.slice(4) : null; }
  get setupFile() { return this.#codeFile; }
  #readCode() { try { const c = tidy(readFileSync(this.#codeFile, "utf8")); return c.length === 8 ? c : null; } catch { return null; } }
  #makeCode() {
    const c = Array.from({ length: 8 }, () => ABC[randomInt(ABC.length)]).join("");
    const fd = openSync(this.#codeFile, "w", 0o600); try { writeSync(fd, c.slice(0, 4) + "-" + c.slice(4) + "\n"); } finally { closeSync(fd); }
    return c;
  }
  #save(d) { const t = this.#now(), keep = { ...d, devices: d.devices.filter((x) => t - (x.seen ?? x.since) <= IDLE_MS) }; writeJson(this.#file, keep); this.#data = keep; }
  async #make(p) { const salt = randomBytes(16); return { salt: salt.toString("hex"), hash: (await hash(p, salt)).toString("hex") }; }
  #device(list) { const token = randomBytes(32).toString("base64url"), t = this.#now(); return { token, devices: [...list, { id: sha(token), since: t, seen: t }].slice(-MAX_DEVICES) }; }
  #count() { if (this.#now() < this.#until) throw fail("Too many tries. Wait 1 minute, then try again.", "WAIT"); if (++this.#tries >= MAX_TRIES) this.#until = this.#now() + WAIT_MS; }
  #slow() { return this.#now() < this.#until ? fail("Too many tries. Wait 1 minute, then try again.", "WAIT") : null; }
  /** Wrong guesses are counted together, before the slow check, so guessing in parallel does not help. */
  async #verify(p) {
    if (this.#now() < this.#until) throw fail("Too many tries. Wait 1 minute, then try again.", "WAIT");
    if (typeof p !== "string" || !p || p.length > 200) throw fail("Enter the password.", "BAD");
    const d = this.#data;
    this.#count();
    const ok = timingSafeEqual(await hash(p, Buffer.from(d.salt, "hex")), Buffer.from(d.hash, "hex"));
    if (!ok || d.hash !== this.#data?.hash) throw this.#slow() ?? fail("That password is not right. Try again.", "WRONG");
    this.#tries = 0; this.#until = 0;
  }
  /** Works once, until a password exists, and only with the setup code. Returns the device token. */
  async create(password, code) {
    if (this.#data || this.#creating) throw fail("A password already exists.", "EXISTS");
    check(password);
    if (this.#now() < this.#until) throw fail("Too many tries. Wait 1 minute, then try again.", "WAIT");
    const given = Buffer.from(sha(tidy(code))), want = Buffer.from(sha(this.#code ?? ""));
    this.#count();
    if (!tidy(code)) throw fail("Enter the setup code.", "CODE");
    if (!this.#code || !timingSafeEqual(given, want)) throw this.#slow() ?? fail("That setup code is not right. It was shown when the app was installed.", "CODE");
    this.#tries = 0; this.#until = 0; this.#creating = true;
    try {
      const made = await this.#make(password), { token, devices } = this.#device([]);
      this.#save({ ...made, devices }); this.#code = null; rmSync(this.#codeFile, { force: true });
      return token;
    } finally { this.#creating = false; }
  }
  async login(password) {
    if (!this.#data) throw fail("Create the password first.", "NONE");
    await this.#verify(password);
    const { token, devices } = this.#device(this.#data.devices);
    this.#save({ ...this.#data, devices });
    return token;
  }
  #entry(token) {
    if (!this.#data || typeof token !== "string" || !token) return null;
    const id = sha(token), e = this.#data.devices.find((x) => x.id === id);
    return e && this.#now() - (e.seen ?? e.since) <= IDLE_MS ? e : null;
  }
  isLoggedIn(token) { return !!this.#entry(token); }
  /** The device opened the app: it stays logged in for another 180 days. */
  touch(token) {
    const e = this.#entry(token); if (!e || this.#now() - (e.seen ?? e.since) < TOUCH_MS) return;
    this.#save({ ...this.#data, devices: this.#data.devices.map((x) => (x.id === e.id ? { ...x, seen: this.#now() } : x)) });
  }
  logout(token) { if (this.isLoggedIn(token)) { const id = sha(token); this.#save({ ...this.#data, devices: this.#data.devices.filter((x) => x.id !== id) }); } }
  logoutAll() { if (this.#data) this.#save({ ...this.#data, devices: [] }); }
  /** Keeps only the device that changed it. */
  async change(token, current, next) {
    if (!this.isLoggedIn(token)) throw fail("Log in first.", "LOGIN");
    check(next);
    await this.#verify(current);
    const made = await this.#make(next), id = sha(token);
    if (!this.isLoggedIn(token)) throw fail("Log in first.", "LOGIN");
    this.#save({ ...made, devices: this.#data.devices.filter((x) => x.id === id) });
  }
}
