// API-Client für Matchmaking und Spielaktionen.
// Alle Mutationen laufen über die offiziellen Next.js-Routen (/api/match…),
// authentifiziert per Supabase-Auth-Cookie – genau wie der echte Client.
import { SITE_URL } from "./constants.js";
import { buildLegalDeck, validateDeck } from "./deck.js";
import { log } from "./log.js";

/** @typedef {import('./auth.js').Account} Account */
/** @typedef {{ id:string, status:string, player1_id:string, player2_id:string|null, winner_id:string|null, version:number, turn:number }} MatchRow */

/**
 * POST auf eine API-Route mit Auth-Cookie des Accounts.
 * @param {Account} account @param {string} path @param {unknown} [body]
 * @returns {Promise<{status:number, json:any}>}
 */
export async function apiPost(account, path, body) {
  const res = await fetch(SITE_URL + path, {
    method: "POST",
    headers: { "content-type": "application/json", cookie: account.cookie() },
    body: JSON.stringify(body ?? {}),
  });
  const json = await res.json().catch(() => ({}));
  return { status: res.status, json };
}

/**
 * Stellt sicher, dass der Account ein regelkonformes Deck besitzt.
 * Vorhandenes gültiges Deck wird wiederverwendet, ein ungültiges aktualisiert,
 * sonst wird eins angelegt. (Keine Löschung – update statt delete.)
 * @param {Account} account
 * @param {{characters:any[],artifacts:any[],rules:any}} db
 * @returns {Promise<string>} deckId
 */
export async function ensureDeck(account, db) {
  const { data: decks, error } = await account.client
    .from("decks")
    .select("id,name,characters,artifacts")
    .order("updated_at", { ascending: false });
  if (error) throw new Error(`decks laden fehlgeschlagen (${account.username}): ${error.message}`);

  const wanted = buildLegalDeck(db, `Bot ${account.username}`);

  for (const d of decks ?? []) {
    try {
      validateDeck({ name: d.name, characters: d.characters, artifacts: d.artifacts }, db);
      log("deck", `${account.username}: nutze vorhandenes gültiges Deck ${d.id}`);
      return d.id;
    } catch {
      /* ungültig -> unten aktualisieren */
    }
  }

  if (decks && decks.length) {
    const target = decks[0];
    const { error: upErr } = await account.client
      .from("decks")
      .update({ characters: wanted.characters, artifacts: wanted.artifacts })
      .eq("id", target.id);
    if (upErr) throw new Error(`Deck-Update fehlgeschlagen (${account.username}): ${upErr.message}`);
    log("deck", `${account.username}: ungültiges Deck ${target.id} auf legale Fassung aktualisiert`);
    return target.id;
  }

  const { data, error: insErr } = await account.client
    .from("decks")
    .insert({ ...wanted, owner_id: account.userId })
    .select("id")
    .single();
  if (insErr) throw new Error(`Deck-Insert fehlgeschlagen (${account.username}): ${insErr.message}`);
  log("deck", `${account.username}: Deck ${data.id} angelegt`);
  return data.id;
}

/**
 * Tritt der Quick-Match-Queue bei.
 * @param {Account} account @param {string} deckId
 * @returns {Promise<{matchId?:string, status?:string, error?:string}>}
 */
export async function queueQuick(account, deckId) {
  const { status, json } = await apiPost(account, "/api/match", { deckId, mode: "quick" });
  if (status !== 200 || !json.id) return { error: json.error ?? `HTTP ${status}` };
  const row = await getMatch(account, json.id);
  return { matchId: json.id, status: row?.status };
}

/** Privates Match erstellen (deterministische Selbst-Paarung). */
export async function createPrivate(account, deckId) {
  const { status, json } = await apiPost(account, "/api/match", { deckId, mode: "create", casual: true });
  if (status !== 200 || !json.id) return { error: json.error ?? `HTTP ${status}` };
  return { matchId: json.id };
}

/** Einem (privaten) Match per ID beitreten. */
export async function joinMatch(account, matchId, deckId) {
  const { status, json } = await apiPost(account, `/api/match/${matchId}/join`, { deckId });
  if (status !== 200 || !json.id) return { error: json.error ?? `HTTP ${status}` };
  return { matchId: json.id };
}

/** Wartendes Match aus der Queue nehmen. */
export async function cancelMatch(account, matchId) {
  const { status } = await apiPost(account, `/api/match/${matchId}/cancel`);
  return status === 200;
}

/**
 * Aktuellen Match-Datensatz lesen.
 * @param {Account} account @param {string} matchId
 * @returns {Promise<MatchRow|null>}
 */
export async function getMatch(account, matchId) {
  const { data } = await account.client
    .from("matches")
    .select("id,status,player1_id,player2_id,winner_id,version,turn")
    .eq("id", matchId)
    .single();
  return data ?? null;
}

/**
 * Sendet eine Spielaktion (mit optimistischer Versionsprüfung, Retry bei 409).
 * @param {Account} account @param {string} matchId @param {object} action
 * @returns {Promise<{ok:boolean, status:number, json:any}>}
 */
export async function sendAction(account, matchId, action) {
  for (let attempt = 0; attempt < 5; attempt++) {
    const row = await getMatch(account, matchId);
    const version = row?.version ?? 0;
    const { status, json } = await apiPost(account, `/api/match/${matchId}/action`, { action, version });
    if (status === 200) return { ok: true, status, json };
    if (status !== 409) return { ok: false, status, json }; // 409 = veraltete Version -> neu lesen
    await sleep(250);
  }
  return { ok: false, status: 409, json: { error: "Zu viele Versionskonflikte." } };
}

/** Lässt den Account aufgeben -> der Gegner gewinnt (zählt für die Statistik). */
export async function concede(account, matchId) {
  return sendAction(account, matchId, { type: "concede" });
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
