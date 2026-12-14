/**
 * TelePC used to be called Homy. This moves the browser's saved sign-in and
 * preferences to the new key names, so the rename doesn't sign anyone out.
 * main.tsx imports it first, before anything reads localStorage.
 */
const KEYS = ["session", "api", "channel", "theme", "view", "player", "expanded"];

try {
  for (const k of KEYS) {
    const old = localStorage.getItem(`homy.${k}`);
    if (old === null) continue;
    if (localStorage.getItem(`telepc.${k}`) === null) localStorage.setItem(`telepc.${k}`, old);
    localStorage.removeItem(`homy.${k}`);
  }
} catch {
  /* storage blocked: nothing to move */
}

export {};
