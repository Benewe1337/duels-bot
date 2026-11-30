// Protokoll-Rekonstruktion: lädt die (auth-gated) /lobby- und /match-Seiten
// als eingeloggter Nutzer, sammelt deren JS-Chunks und extrahiert die
// Supabase-Aufrufe (Tabellen, RPCs, Realtime-Kanäle, Broadcast-Events).
// Rein lesend – spielt nichts, schreibt nichts in die DB.
import { mkdir, writeFile } from "node:fs/promises";
import { SITE_URL } from "./constants.js";
import { login } from "./auth.js";
import { log, err } from "./log.js";

const ROUTES = ["/lobby", "/match", "/", "/profile", "/play", "/game"];
const OUT = new URL("../captured/", import.meta.url);

/** @param {string} path @param {string} cookie */
async function fetchAuthed(path, cookie) {
  const res = await fetch(SITE_URL + path, {
    headers: { cookie, "user-agent": "Mozilla/5.0 duels-bot/0.1" },
    redirect: "manual",
  });
  const body = res.status >= 200 && res.status < 300 ? await res.text() : "";
  return { status: res.status, location: res.headers.get("location"), body };
}

/** @param {string} html @returns {string[]} */
function extractChunks(html) {
  const re = /\/_next\/static\/chunks\/[A-Za-z0-9_./-]+\.js/g;
  return [...new Set(html.match(re) ?? [])];
}

/** Supabase-Nutzungsmuster aus minifiziertem Code ziehen. @param {string} js */
function extractApiUsage(js) {
  const patterns = {
    from: /from\(["'`]([a-z0-9_]+)["'`]\)/gi,
    rpc: /rpc\(["'`]([a-z0-9_]+)["'`]/gi,
    channel: /channel\(["'`]([^"'`]+)["'`]/gi,
    broadcastEvent: /event:\s*["'`]([^"'`]+)["'`]/gi,
    send: /send\(\{\s*type:\s*["'`]broadcast["'`][^}]*event:\s*["'`]([^"'`]+)["'`]/gi,
    table: /table:\s*["'`]([a-z0-9_]+)["'`]/gi,
  };
  /** @type {Record<string, Set<string>>} */
  const found = {};
  for (const [name, re] of Object.entries(patterns)) {
    const set = new Set();
    let m;
    while ((m = re.exec(js))) set.add(m[1]);
    if (set.size) found[name] = set;
  }
  return found;
}

async function main() {
  const need = ["BOT_A_EMAIL", "BOT_A_PASSWORD"];
  const missing = need.filter((k) => !process.env[k]);
  if (missing.length) {
    err("discover", "Fehlende Env-Variablen:", missing.join(", "));
    process.exit(1);
  }
  await mkdir(OUT, { recursive: true });

  const a = await login(process.env.BOT_A_EMAIL, process.env.BOT_A_PASSWORD, "A");
  const cookie = a.cookie();

  const chunks = new Set();
  for (const route of ROUTES) {
    const { status, location, body } = await fetchAuthed(route, cookie);
    const found = extractChunks(body);
    found.forEach((c) => chunks.add(c));
    log("discover", `${route} -> ${status}${location ? " ->" + location : ""} (${found.length} chunks)`);
  }

  if (!chunks.size) {
    err("discover", "Keine Chunks gefunden – evtl. Cookie-Format abweichend. Fallback: Browser-Capture nötig.");
    return;
  }

  /** @type {Record<string, Set<string>>} */
  const merged = {};
  for (const path of chunks) {
    const res = await fetch(SITE_URL + path);
    if (!res.ok) continue;
    const js = await res.text();
    const usage = extractApiUsage(js);
    for (const [k, set] of Object.entries(usage)) {
      merged[k] ??= new Set();
      set.forEach((v) => merged[k].add(v));
    }
  }

  const report = Object.fromEntries(Object.entries(merged).map(([k, v]) => [k, [...v].sort()]));
  await writeFile(new URL("protocol.json", OUT), JSON.stringify(report, null, 2));
  log("discover", "Gefundene API-Nutzung:\n" + JSON.stringify(report, null, 2));
  log("discover", `Report: ${new URL("protocol.json", OUT).pathname}`);
}

main().catch((e) => {
  err("discover", e.message);
  process.exit(1);
});
