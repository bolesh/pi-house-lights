// Is Pi House Lights really the program answering, and the version just installed? Used by install.sh after it starts the service.
//   node setup/ready.mjs --port 8090 --pid <the service's main process> --version <version>
// Exit 0 only when http://127.0.0.1:<port>/api/health answers as Pi House Lights, from that process, with that version. Otherwise exit 1
// with the reason. Another program on the port (or an older copy of the app) is never mistaken for it.
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";

/** Returns null when ready, else why not. fetchFn is passed in by the tests. */
export async function checkReady({ port, pid, version, fetchFn = fetch }) {
  let r, j;
  try { r = await fetchFn(`http://127.0.0.1:${port}/api/health`, { redirect: "manual", signal: AbortSignal.timeout(3000) }); }
  catch { return `nothing answers on port ${port}`; }
  if (r.status !== 200) { r.body?.cancel?.().catch?.(() => {}); return `port ${port} answers, but not like Pi House Lights (HTTP ${r.status})`; }
  try { const t = await r.text(); if (t.length > 4096) throw 0; j = JSON.parse(t); } catch { return `port ${port} answers, but not like Pi House Lights`; }
  if (!j || j.app !== "pi-house-lights" || j.ready !== true) return `port ${port} answers, but not like Pi House Lights`;
  if (pid != null && String(j.pid) !== String(pid)) return `port ${port} is answered by another copy of the app (process ${j.pid}, not the service's ${pid})`;
  if (version != null && j.version !== version) return `port ${port} runs version ${j.version}, not ${version}`;
  return null;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const { values: o } = parseArgs({ options: { port: { type: "string" }, pid: { type: "string" }, version: { type: "string" }, quiet: { type: "boolean" } } });
  const why = await checkReady({ port: o.port, pid: o.pid, version: o.version });
  if (why && !o.quiet) console.error(why);
  process.exit(why ? 1 : 0);
}
