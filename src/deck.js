// Deck-Solver: baut aus der Kartendatenbank ein garantiert regelkonformes Deck
// und validiert es gegen dieselben Regeln wie der Client-Deckbuilder.
import { readFile } from "node:fs/promises";

/** @typedef {{id:string,name:string,pathway:string,seq:number,rarity:string}} Character */
/** @typedef {{id:string,name:string,grade:number}} Artifact */
/** @typedef {{name:string,characters:string[],artifacts:string[]}} Deck */

export async function loadCards() {
  const raw = await readFile(new URL("../data/cards.json", import.meta.url), "utf-8");
  return JSON.parse(raw);
}

/**
 * Validiert ein Deck gegen die Spielregeln. Wirft bei Verstoß.
 * @param {Deck} deck
 * @param {{characters:Character[],artifacts:Artifact[],rules:any}} db
 */
export function validateDeck(deck, db) {
  const r = db.rules;
  const charById = new Map(db.characters.map((c) => [c.id, c]));
  const artById = new Map(db.artifacts.map((a) => [a.id, a]));
  const errors = [];

  const chars = deck.characters.map((id) => charById.get(id)).filter(Boolean);
  if (chars.length !== deck.characters.length) errors.push("Unbekannte Charakter-ID im Deck.");
  if (deck.characters.length !== r.characterDeckSize)
    errors.push(`Braucht genau ${r.characterDeckSize} Charaktere (hat ${deck.characters.length}).`);

  const counts = tally(deck.characters);
  for (const [id, n] of counts) {
    const c = charById.get(id);
    const cap = c && c.seq === 9 ? r.maxCopiesSeq9 : r.maxCopies;
    if (n > cap) errors.push(`Zu viele Kopien von ${id}: ${n} > ${cap}.`);
  }

  const pathways = new Set(chars.map((c) => c.pathway));
  if (pathways.size > r.maxPathways) errors.push(`Zu viele Pathways: ${pathways.size} > ${r.maxPathways}.`);

  const seq9 = chars.filter((c) => c.seq === 9).length;
  if (seq9 < r.seq9Min || seq9 > r.seq9Max) errors.push(`Seq-9 außerhalb ${r.seq9Min}–${r.seq9Max}: ${seq9}.`);

  const legendary = chars.filter((c) => c.rarity === "Legendary").length;
  if (legendary > r.maxLegendary) errors.push(`Zu viele Legendaries: ${legendary} > ${r.maxLegendary}.`);

  const arts = deck.artifacts.map((id) => artById.get(id)).filter(Boolean);
  if (new Set(deck.artifacts).size !== r.artifactDeckSize)
    errors.push(`Braucht genau ${r.artifactDeckSize} verschiedene Artefakte (hat ${new Set(deck.artifacts).size}).`);
  const grade0 = arts.filter((a) => a.grade === 0).length;
  if (grade0 > r.maxGrade0Artifacts) errors.push(`Zu viele Grade-0-Artefakte: ${grade0} > ${r.maxGrade0Artifacts}.`);

  if (errors.length) throw new Error("Deck ungültig:\n - " + errors.join("\n - "));
  return { pathways: [...pathways], seq9, legendary };
}

/**
 * Baut ein legales Deck: wählt die 3 Pathways mit den meisten Karten,
 * nimmt höchstens 1 Legendary, trifft die Seq-9-Spanne und füllt mit
 * Zweit-Kopien auf 30 auf. Ergebnis wird vor Rückgabe validiert.
 * @param {{characters:Character[],artifacts:Artifact[],rules:any}} db
 * @param {string} [name]
 * @returns {Deck}
 */
export function buildLegalDeck(db, name = "Bot Deck") {
  const r = db.rules;
  const byPath = groupBy(db.characters, (c) => c.pathway);
  const seq9Count = (list) => list.filter((c) => c.seq === 9).length;
  // Pathways priorisieren, die zusammen die Seq-9-Mindestmenge sichern;
  // Tie-Break nach Pool-Größe (mehr Auswahl zum Auffüllen auf 30).
  const top3 = [...byPath.entries()]
    .sort((a, b) => seq9Count(b[1]) - seq9Count(a[1]) || b[1].length - a[1].length)
    .slice(0, r.maxPathways)
    .map(([p]) => p);

  const pool = db.characters.filter((c) => top3.includes(c.pathway));
  const seq9 = pool.filter((c) => c.seq === 9);
  const nonSeq9NonLeg = pool.filter((c) => c.seq !== 9 && c.rarity !== "Legendary");
  const oneLegendary = pool.filter((c) => c.rarity === "Legendary").slice(0, r.maxLegendary);

  /** @type {string[]} */
  const chars = [];
  // 1) Seq-9: auf seq9Min auffüllen – bei wenigen Distinct-Karten mit Kopien
  //    (Cap pro Karte = maxCopiesSeq9). Round-robin über die Seq-9-Karten.
  if (seq9.length === 0) throw new Error("Keine Seq-9-Karte im Pool.");
  const seq9Target = Math.max(r.seq9Min, Math.min(seq9.length, r.seq9Max));
  for (let added = 0, k = 0; added < seq9Target; k++) {
    const c = seq9[k % seq9.length];
    if (tally(chars).get(c.id) ?? 0) {
      if ((tally(chars).get(c.id) ?? 0) >= r.maxCopiesSeq9) continue;
    }
    chars.push(c.id);
    added++;
    if (k > seq9.length * r.maxCopiesSeq9 + 5) throw new Error("Seq-9-Mindestmenge nicht erreichbar.");
  }
  // 2) genau 1 Legendary (falls vorhanden)
  for (const c of oneLegendary) chars.push(c.id);
  // 3) je 1 Kopie der restlichen Nicht-Seq9-Karten
  for (const c of nonSeq9NonLeg) if (chars.length < r.characterDeckSize) chars.push(c.id);
  // 4) auf 30 auffüllen mit Zweit-Kopien der Nicht-Seq9-Nicht-Legendary-Karten
  let i = 0;
  while (chars.length < r.characterDeckSize) {
    const c = nonSeq9NonLeg[i % nonSeq9NonLeg.length];
    if (tally(chars).get(c.id) < r.maxCopies) chars.push(c.id);
    i++;
    if (i > nonSeq9NonLeg.length * r.maxCopies + 5) throw new Error("Kann Deck nicht auf 30 füllen.");
  }

  // Artefakte: 6 verschiedene, höchstens 1 Grade-0
  const g0 = db.artifacts.filter((a) => a.grade === 0).slice(0, r.maxGrade0Artifacts);
  const rest = db.artifacts.filter((a) => a.grade !== 0);
  const artifacts = [...g0, ...rest].slice(0, r.artifactDeckSize).map((a) => a.id);

  const deck = { name, characters: chars, artifacts };
  validateDeck(deck, db);
  return deck;
}

/** @param {string[]} arr @returns {Map<string,number>} */
function tally(arr) {
  const m = new Map();
  for (const x of arr) m.set(x, (m.get(x) ?? 0) + 1);
  return m;
}
/** @template T @param {T[]} arr @param {(x:T)=>string} key @returns {Map<string,T[]>} */
function groupBy(arr, key) {
  const m = new Map();
  for (const x of arr) {
    const k = key(x);
    (m.get(k) ?? m.set(k, []).get(k)).push(x);
  }
  return m;
}

// Direktaufruf: Deck bauen + ausgeben
if (import.meta.url === `file://${process.argv[1]}`) {
  const db = await loadCards();
  const deck = buildLegalDeck(db);
  const info = validateDeck(deck, db);
  process.stdout.write(
    `Deck OK: ${deck.characters.length} Chars, ${new Set(deck.characters).size} distinct, ` +
      `Pathways=${info.pathways.join("/")}, Seq9=${info.seq9}, Legendary=${info.legendary}, ` +
      `Artefakte=${deck.artifacts.length}\n`
  );
}
