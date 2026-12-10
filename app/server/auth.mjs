// One password, no user accounts. Kept in its own file so it is never in the app's backups.
// Only a salted scrypt hash of the password and hashes of the device tokens are saved.
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { randomBytes, createHash, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { writeJson } from "./file.mjs";

const kdf = promisify(scrypt), COST = { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const MAX_TRIES = 5, WAIT_MS = 60000, MAX_DEVICES = 50;
const sha = (t) => createHash("sha256").update(t).digest("hex");
const fail = (m, code) => Object.assign(new Error(m), { code });
const check = (p) => {
  if (typeof p !== "string" || p.length < 8) throw fail("Use at least 8 characters.", "BAD");
  if (p.length > 200) throw fail("That password is too long.", "BAD");
};
const hash = async (p, salt) => kdf(p.normalize("NFC"), salt, 32, COST);

export class Auth {
  #file; #now; #data; #tries = 0; #until = 0; #creating = false;
  constructor(dir, { now = () => Date.now() } = {}) {
    mkdirSync(dir, { recursive: true });
    this.#file = join(dir, "login.json"); this.#now = now;
    const saved = existsSync(this.#file); this.#data = saved ? JSON.parse(readFileSync(this.#file, "utf8")) : null; // a damaged file stops startup: it must never reopen the create screen
    if (saved && !(typeof this.#data?.hash === "string" && typeof this.#data.salt === "string" && Array.isArray(this.#data.devices))) throw new Error("login.json is damaged.");
  }
  get hasPassword() { return !!this.#data; }
  get devices() { return this.#data?.devices.length ?? 0; }
  #save(d) { writeJson(this.#file, d); this.#data = d; }
  async #make(p) { const salt = randomBytes(16); return { salt: salt.toString("hex"), hash: (await hash(p, salt)).toString("hex") }; }
  #device(list) { const token = randomBytes(32).toString("base64url"); return { token, devices: [...list, { id: sha(token), since: this.#now() }].slice(-MAX_DEVICES) }; }
  /** Wrong guesses are counted together, before the slow check, so guessing in parallel does not help. */
  async #verify(p) {
    if (this.#now() < this.#until) throw fail("Too many tries. Wait 1 minute, then try again.", "WAIT");
    if (typeof p !== "string" || !p || p.length > 200) throw fail("Enter the password.", "BAD");
    const d = this.#data;
    if (++this.#tries >= MAX_TRIES) this.#until = this.#now() + WAIT_MS;
    const ok = timingSafeEqual(await hash(p, Buffer.from(d.salt, "hex")), Buffer.from(d.hash, "hex"));
    if (!ok || d.hash !== this.#data?.hash) throw this.#now() < this.#until ? fail("Too many tries. Wait 1 minute, then try again.", "WAIT") : fail("That password is not right. Try again.", "WRONG");
    this.#tries = 0; this.#until = 0;
  }
  /** Works once, until a password exists. Returns the device token. */
  async create(password) {
    if (this.#data || this.#creating) throw fail("A password already exists.", "EXISTS");
    check(password); this.#creating = true;
    try { const made = await this.#make(password), { token, devices } = this.#device([]); this.#save({ ...made, devices }); return token; } finally { this.#creating = false; }
  }
  async login(password) {
    if (!this.#data) throw fail("Create the password first.", "NONE");
    await this.#verify(password);
    const { token, devices } = this.#device(this.#data.devices);
    this.#save({ ...this.#data, devices });
    return token;
  }
  isLoggedIn(token) { if (!this.#data || typeof token !== "string" || !token) return false; const id = sha(token); return this.#data.devices.some((x) => x.id === id); }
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
