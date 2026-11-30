// Minimaler Logger für das CLI-Tool (stdout ist hier die bewusste Schnittstelle).
const ts = () => new Date().toISOString().slice(11, 19);

/** @param {string} tag @param {...unknown} args */
export const log = (tag, ...args) => process.stdout.write(`[${ts()}] ${tag} ${args.join(" ")}\n`);
/** @param {string} tag @param {...unknown} args */
export const err = (tag, ...args) => process.stderr.write(`[${ts()}] ${tag} ${args.join(" ")}\n`);
