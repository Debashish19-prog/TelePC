import { Api, TelegramClient } from "telegram";
import { LogLevel } from "telegram/extensions/Logger";
import { StringSession } from "telegram/sessions";

const SESSION_KEY = "telepc.session";
const API_KEY = "telepc.api";

export interface ApiCreds {
  apiId: number;
  apiHash: string;
}

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
function write(key: string, value: string | null): void {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    /* storage blocked: sign-in will not survive a reload */
  }
}

export function envCreds(): ApiCreds | null {
  const id = Number(import.meta.env.VITE_TG_API_ID);
  const hash = String(import.meta.env.VITE_TG_API_HASH ?? "");
  return id && hash ? { apiId: id, apiHash: hash } : null;
}

export function getApiCreds(): ApiCreds | null {
  const env = envCreds();
  if (env) return env;
  try {
    const saved = JSON.parse(read(API_KEY) ?? "null") as ApiCreds | null;
    return saved?.apiId && saved.apiHash ? saved : null;
  } catch {
    return null;
  }
}

export function saveApiCreds(creds: ApiCreds | null): void {
  write(API_KEY, creds ? JSON.stringify(creds) : null);
}

export function hasSession(): boolean {
  return !!read(SESSION_KEY);
}

let client: TelegramClient | null = null;

export function tg(): TelegramClient {
  if (!client) throw new Error("Not connected to Telegram yet");
  return client;
}

export async function connect(): Promise<TelegramClient> {
  const creds = getApiCreds();
  if (!creds) throw new Error("Missing Telegram API credentials");
  if (client) return client;
  const c = new TelegramClient(new StringSession(read(SESSION_KEY) ?? ""), creds.apiId, creds.apiHash, {
    connectionRetries: 5,
    useWSS: true,
    deviceModel: "TelePC Web",
    systemVersion: navigator.platform || "Web",
    appVersion: "0.1.0",
    langCode: "en",
    systemLangCode: "en",
  });
  c.setLogLevel(LogLevel.ERROR);
  await c.connect();
  client = c;
  return c;
}

export function persistSession(): void {
  if (client) write(SESSION_KEY, (client.session as StringSession).save());
}

export interface LoginHandlers {
  phone: () => Promise<string>;
  code: (viaApp: boolean) => Promise<string>;
  password: (hint?: string) => Promise<string>;
  onError: (err: Error) => void;
}

export async function signIn(h: LoginHandlers): Promise<void> {
  const c = await connect();
  await c.start({
    phoneNumber: h.phone,
    phoneCode: async (viaApp) => h.code(!!viaApp),
    password: async (hint) => h.password(hint),
    onError: async (err) => {
      h.onError(err);
      return false; // keep asking
    },
  });
  persistSession();
}

export const REVOKE_FAILED_KEY = "telepc.revokeFailed";

/**
 * Signs out. This device forgets the session first, so it is unusable here at once whatever the
 * network does. Then Telegram is asked to end it, for at most a few seconds. If that can't be
 * confirmed, the sign-in screen says how to end it from Telegram (Tele-Photo audit, finding S4).
 */
export async function signOut(): Promise<{ revoked: boolean }> {
  const c = client;
  client = null;
  write(SESSION_KEY, null);
  let revoked = !c;
  if (c) {
    try {
      await Promise.race([
        c.invoke(new Api.auth.LogOut()),
        new Promise((_, reject) => setTimeout(() => reject(new Error("timeout")), 5000)),
      ]);
      revoked = true;
    } catch {
      /* offline, or Telegram didn't answer in time */
    }
    void c.disconnect().catch(() => undefined);
  }
  write(REVOKE_FAILED_KEY, revoked ? null : "1");
  return { revoked };
}
