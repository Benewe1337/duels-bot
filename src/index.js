// Self-Play-Orchestrator: zwei eigene Accounts, Quick-Match-Queue, Selbst-Paarung,
// dann gibt der Verlierer auf -> der Gewinner gewinnt (zählt für die Statistik).
import { login } from "./auth.js";
import { loadCards } from "./deck.js";
import {
  ensureDeck,
  queueQuick,
  createPrivate,
  joinMatch,
  cancelMatch,
  getMatch,
  concede,
  sleep,
} from "./match.js";
import { log, err } from "./log.js";

const MODE = (process.env.MODE ?? "quick").toLowerCase(); // "quick" | "private"
const MAX_PAIR_ATTEMPTS = Number(process.env.MAX_PAIR_ATTEMPTS ?? 12);
const ROUNDS = Math.max(1, Number(process.env.ROUNDS ?? 1)); // Siege pro Prozess (1 Login)
const ROUND_DELAY_MS = Number(process.env.ROUND_DELAY_MS ?? 800);
const FINISHED = new Set(["finished", "ended", "complete", "completed"]);

/** @typedef {import('./auth.js').Account} Account */

/** Prüft, ob ein Match genau diese zwei Spieler enthält und aktiv ist. */
function isPairOf(row, uidX, uidY) {
  if (!row) return false;
  const players = new Set([row.player1_id, row.player2_id]);
  return players.has(uidX) && players.has(uidY) && players.size === 2;
}

/**
 * Selbst-Paarung über die Quick-Match-Queue. Gewinner reiht zuerst ein und hält
 * den Slot; Verlierer reiht nach und joint idealerweise den Gewinner. Trifft der
 * Verlierer einen Fremden, gibt er dort auf (soll eh verlieren) und es wird neu versucht.
 * @param {Account} winner @param {Account} loser @param {string} wDeck @param {string} lDeck
 * @returns {Promise<string>} matchId des gemeinsamen Matches
 */
async function pairViaQuickQueue(winner, loser, wDeck, lDeck) {
  for (let attempt = 1; attempt <= MAX_PAIR_ATTEMPTS; attempt++) {
    log("queue", `Versuch ${attempt}/${MAX_PAIR_ATTEMPTS}: ${winner.username} reiht ein…`);
    const w = await queueQuick(winner, wDeck);
    if (w.error) {
      err("queue", `${winner.username} Queue-Fehler: ${w.error}`);
      await sleep(1500);
      continue;
    }

    // Gewinner wurde sofort mit einem Fremden gepaart (Fremder wartete bereits).
    if (w.status === "active") {
      const row = await getMatch(winner, w.matchId);
      if (isPairOf(row, winner.userId, loser.userId)) return w.matchId; // seltener Altbestand
      err("queue", `${winner.username} traf einen Fremden – verlasse per Aufgabe, neuer Versuch.`);
      await concede(winner, w.matchId);
      await sleep(1500);
      continue;
    }

    // Gewinner wartet -> Verlierer reiht nach und sollte den Gewinner greifen.
    const l = await queueQuick(loser, lDeck);
    if (l.error) {
      err("queue", `${loser.username} Queue-Fehler: ${l.error}`);
      await cancelMatch(winner, w.matchId);
      await sleep(1500);
      continue;
    }

    if (l.matchId === w.matchId || isPairOf(await getMatch(winner, w.matchId), winner.userId, loser.userId)) {
      log("queue", `Selbst-Paarung ✔ Match ${w.matchId}`);
      return w.matchId;
    }

    // Verlierer traf einen Fremden (älteres Wartematch) -> dort aufgeben, Slot räumen.
    err("queue", `${loser.username} traf einen Fremden – gebe dort auf, räume ${winner.username}-Slot.`);
    if (l.matchId) await concede(loser, l.matchId);
    await cancelMatch(winner, w.matchId);
    await sleep(1500);
  }
  throw new Error(`Keine Selbst-Paarung nach ${MAX_PAIR_ATTEMPTS} Versuchen.`);
}

/** Deterministische Paarung über ein privates Match. */
async function pairViaPrivate(winner, loser, wDeck, lDeck) {
  const c = await createPrivate(winner, wDeck);
  if (c.error) throw new Error(`Privates Match anlegen fehlgeschlagen: ${c.error}`);
  log("queue", `${winner.username} erstellte privates Match ${c.matchId}, ${loser.username} tritt bei…`);
  const j = await joinMatch(loser, c.matchId, lDeck);
  if (j.error) throw new Error(`Beitritt fehlgeschlagen: ${j.error}`);
  if (!isPairOf(await getMatch(winner, c.matchId), winner.userId, loser.userId))
    throw new Error("Privates Match nicht korrekt gepaart.");
  log("queue", `Selbst-Paarung ✔ Match ${c.matchId}`);
  return c.matchId;
}

/** Wartet, bis das Match beendet ist, und gibt die Schlusszeile zurück. */
async function waitFinished(account, matchId, winnerUid, timeoutMs = 20000) {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    const row = await getMatch(account, matchId);
    if (row && FINISHED.has(row.status)) return row;
    await sleep(500);
  }
  return await getMatch(account, matchId);
}

async function main() {
  const need = ["BOT_A_EMAIL", "BOT_A_PASSWORD", "BOT_B_EMAIL", "BOT_B_PASSWORD"];
  const missing = need.filter((k) => !process.env[k]);
  if (missing.length) {
    err("main", "Fehlende Env-Variablen:", missing.join(", "));
    process.exit(1);
  }

  const A = await login(process.env.BOT_A_EMAIL, process.env.BOT_A_PASSWORD, "A");
  const B = await login(process.env.BOT_B_EMAIL, process.env.BOT_B_PASSWORD, "B");
  const winnerKey = (process.env.WINNER ?? "A").toUpperCase();
  const winner = winnerKey === "B" ? B : A;
  const loser = winner === A ? B : A;
  log("main", `Gewinner: ${winner.username} | Verlierer: ${loser.username} | Modus: ${MODE}`);

  const db = await loadCards();
  const wDeck = await ensureDeck(winner, db);
  const lDeck = await ensureDeck(loser, db);

  // Mehrere Siege mit EINEM Login (vermeidet Supabase-Auth-Rate-Limit).
  let wins = 0;
  for (let round = 1; round <= ROUNDS; round++) {
    const matchId =
      MODE === "private"
        ? await pairViaPrivate(winner, loser, wDeck, lDeck)
        : await pairViaQuickQueue(winner, loser, wDeck, lDeck);

    log("play", `${loser.username} gibt auf…`);
    const res = await concede(loser, matchId);
    if (!res.ok) throw new Error(`Aufgabe fehlgeschlagen: HTTP ${res.status} ${JSON.stringify(res.json)}`);

    const final = await waitFinished(loser, matchId, winner.userId);
    const ok = final && FINISHED.has(final.status) && final.winner_id === winner.userId;
    if (!ok) throw new Error(`Runde ${round}: Match endete nicht wie erwartet (status=${final?.status}).`);
    wins++;
    log("result", `✅ Runde ${round}/${ROUNDS}: ${winner.username} gewinnt (${matchId})`);
    if (round < ROUNDS) await sleep(ROUND_DELAY_MS);
  }
  log("result", `Fertig: ${wins}/${ROUNDS} Siege für ${winner.username}.`);
}

main().catch((e) => {
  err("main", e.message);
  process.exit(1);
});
