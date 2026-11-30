# duels-bot

Self-Play-Automatisierung für **duels.praechtigames.de** — eigenes Spiel, eigene Accounts.
Zwei Accounts joinen die Quick-Match-Queue; matchen sie sich gegenseitig, idlet der eine,
während der andere gewinnt. Nutzt `@supabase/supabase-js` (dieselbe Lib wie der Client),
spricht also das Realtime-Protokoll 1:1 korrekt.

## Status — ✅ funktionsfähig & verifiziert
| Teil | Stand |
|---|---|
| Login + Token-Refresh (`src/auth.js`) | ✅ beide Accounts, `npm run login-test` |
| Protokoll-Discovery (`src/discover.js`) | ✅ API/Tabellen/Kanäle rekonstruiert |
| Deck-Solver + Validator (`src/deck.js`) | ✅ baut legales 30/6-Deck, serverseitig akzeptiert |
| Matchmaking (`src/match.js`) | ✅ Quick-Queue + privat, Deck-Handling, Aktionen |
| Orchestrator (`src/index.js`) | ✅ Selbst-Paarung → Aufgabe → Sieg, Ergebnis geprüft |

Verifiziert am 2026-11-30: 4 Quick-Matches, je im 1. Versuch selbst-gepaart,
Gewinner-Account gewinnt jedes Mal (`status=finished`, `ranked=true`,
`winner_id` = Gewinner).

## Protokoll (rekonstruiert)
- **Matchmaking:** `POST /api/match {deckId, mode:"quick"|"create"}` → `{id}`;
  `status:"active"` = gepaart, `"waiting"` = in Queue. Beitreten/Abbrechen:
  `POST /api/match/{id}/join {deckId}` · `POST /api/match/{id}/cancel`.
- **Zug:** `POST /api/match/{id}/action {action, version}` (409 = Versionskonflikt → neu lesen).
  Sieg ohne echtes Spiel: Verlierer sendet `action:{type:"concede"}`.
- **Sync:** Realtime `match-{id}` (postgres_changes auf `matches`) + `match:{id}`
  (broadcast `update`). Tabellen: `matches` (Metadaten/`version`/`winner_id`), `decks`.

## Hinweis Quick vs. privat
`MODE=quick` (Default) nutzt die echte Queue; der Gewinner reiht zuerst ein und hält
den Slot. Trifft ein Fremder in die Queue, gibt der Verlierer dort auf und es wird neu
versucht (Requeue bis Selbst-Paarung, max. `MAX_PAIR_ATTEMPTS`). In den Testläufen war
die Queue leer, daher griff die Paarung sofort — der Fremd-Fall wurde live nicht ausgelöst.
`MODE=private` paart deterministisch ohne Queue (casual, zählt nicht fürs Rating).

## Setup
```bash
cp .env.example .env     # zwei Test-Accounts eintragen (NICHT der Hauptaccount)
npm install
npm run login-test       # prüft beide Logins
npm start                # eine Runde: Queue -> Selbst-Paarung -> Sieg für WINNER
```

Mehrere Siege am Stück mit **einem** Login (wichtig – sonst greift Supabases
Auth-Rate-Limit): `ROUNDS` setzen, nicht `npm start` wiederholen.
```bash
ROUNDS=10 npm start      # 10 Siege, ein Login
```
`.env`-Optionen: `WINNER=A|B` (wer gewinnt), `MODE=quick|private`,
`ROUNDS` (Siege pro Prozess), `ROUND_DELAY_MS`, `MAX_PAIR_ATTEMPTS`.

```bash
npm run discover         # optional: Protokoll erneut rekonstruieren
```

## Hinweise
- Der anon-Key in `src/constants.js` ist ein öffentlicher Frontend-Key, kein Secret.
- `.env` (echte Zugänge) ist in `.gitignore` und wird nie committet.
- Rein für die eigene Infrastruktur gedacht (Testing/Self-Play), nicht gegen fremde Spieler.
