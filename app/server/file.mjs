import { openSync, writeSync, fsyncSync, closeSync, renameSync } from "node:fs";

/** Write JSON to a temp file first, so a power cut cannot leave half a file. Readable only by the Pi's own user. */
export function writeJson(file, data) {
  const tmp = file + ".tmp", fd = openSync(tmp, "w", 0o600);
  try { writeSync(fd, JSON.stringify(data, null, 1)); fsyncSync(fd); } finally { closeSync(fd); }
  renameSync(tmp, file);
}
