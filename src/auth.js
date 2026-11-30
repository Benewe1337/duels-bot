import { createClient } from "@supabase/supabase-js";
import { SUPABASE_URL, SUPABASE_ANON_KEY, AUTH_COOKIE } from "./constants.js";
import { log, err } from "./log.js";

/**
 * @typedef {Object} Account
 * @property {import('@supabase/supabase-js').SupabaseClient} client
 * @property {string} userId
 * @property {string} email
 * @property {string} username
 * @property {() => string} accessToken  aktuelles Bearer-Token (auto-refreshed)
 * @property {() => string} cookie        sb-...-auth-token Cookie für SSR-Seitenabruf
 */

/**
 * Loggt einen Account per E-Mail/Passwort ein und liefert einen Handle mit
 * eigenem Supabase-Client (eigene Realtime-Verbindung, Auto-Token-Refresh).
 * @param {string} email
 * @param {string} password
 * @param {string} [label]
 * @returns {Promise<Account>}
 */
export async function login(email, password, label = email) {
  const client = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
    auth: { persistSession: false, autoRefreshToken: true },
  });

  const { data, error } = await client.auth.signInWithPassword({ email, password });
  if (error) {
    err("auth", `Login fehlgeschlagen für ${label}:`, error.message);
    throw new Error(`Login failed for ${label}: ${error.message}`);
  }

  const session = data.session;
  const user = data.user;
  const username = user?.user_metadata?.username ?? "(unbekannt)";
  log("auth", `eingeloggt: ${label} -> user=${user.id} username=${username}`);

  return {
    client,
    userId: user.id,
    email: user.email ?? email,
    username,
    accessToken: () => client.auth.getSession().then((r) => r.data.session?.access_token),
    cookie: () => buildAuthCookie(session),
  };
}

/**
 * Baut den @supabase/ssr-Cookie-Wert aus einer Session nach, damit
 * authentifizierte SSR-Seiten (/match, /lobby) abgerufen werden können.
 * @param {import('@supabase/supabase-js').Session} session
 * @returns {string}  "name=wert" für den Cookie-Header
 */
export function buildAuthCookie(session) {
  const payload = {
    access_token: session.access_token,
    token_type: "bearer",
    expires_in: session.expires_in,
    expires_at: session.expires_at,
    refresh_token: session.refresh_token,
    user: session.user,
  };
  const value = "base64-" + Buffer.from(JSON.stringify(payload)).toString("base64");
  return `${AUTH_COOKIE}=${value}`;
}

// Direktaufruf: `node src/auth.js` -> Login beider Accounts testen.
if (import.meta.url === `file://${process.argv[1]}`) {
  const need = ["BOT_A_EMAIL", "BOT_A_PASSWORD", "BOT_B_EMAIL", "BOT_B_PASSWORD"];
  const missing = need.filter((k) => !process.env[k]);
  if (missing.length) {
    err("auth", "Fehlende Env-Variablen:", missing.join(", "), "— .env aus .env.example befüllen.");
    process.exit(1);
  }
  try {
    await login(process.env.BOT_A_EMAIL, process.env.BOT_A_PASSWORD, "A");
    await login(process.env.BOT_B_EMAIL, process.env.BOT_B_PASSWORD, "B");
    log("auth", "Beide Logins OK.");
    process.exit(0);
  } catch {
    process.exit(1);
  }
}
