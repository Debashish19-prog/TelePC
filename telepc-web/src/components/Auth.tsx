import { useRef, useState } from "react";
import { REVOKE_FAILED_KEY, saveApiCreds, envCreds } from "../telegram/client";
import { login } from "../store/actions";
import { set } from "../store/store";
import { Logo } from "./Icons";

/** Shown after a sign-out that Telegram couldn't confirm, so the person can end the session themselves. */
function RevokeNotice() {
  const [show, setShow] = useState(() => localStorage.getItem(REVOKE_FAILED_KEY) === "1");
  if (!show) return null;
  return (
    <div className="auth-warning" role="alert">
      You're signed out on this device, but Telegram couldn't be reached to end the session. To be sure, open Telegram →
      Settings → Devices and end the “TelePC Web” session.
      <button
        className="btn sm"
        onClick={() => {
          localStorage.removeItem(REVOKE_FAILED_KEY);
          setShow(false);
        }}
      >
        Done
      </button>
    </div>
  );
}

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <div className="auth">
      <div className="auth-inner">
        <Logo size={64} />
        <h1 className="wordmark">TelePC</h1>
        <p className="tagline">
          your computer, <i>in your Telegram cloud.</i>
        </p>
        <RevokeNotice />
        {children}
      </div>
    </div>
  );
}

export function Setup() {
  const [apiId, setApiId] = useState("");
  const [apiHash, setApiHash] = useState("");
  const ok = /^\d{3,12}$/.test(apiId.trim()) && /^[a-f0-9]{32}$/i.test(apiHash.trim());
  return (
    <Shell>
      <form
        className="auth-card"
        onSubmit={(e) => {
          e.preventDefault();
          if (!ok) return;
          saveApiCreds({ apiId: Number(apiId.trim()), apiHash: apiHash.trim() });
          set({ phase: "login" });
        }}
      >
        <h2>Connect Telegram</h2>
        <p>
          TelePC keeps your files in a private channel in your own Telegram account. Telegram asks every app for its own key —
          it takes a minute:
        </p>
        <ol className="muted" style={{ margin: "0 0 16px", paddingLeft: 18, lineHeight: 1.7 }}>
          <li>
            Open{" "}
            <a href="https://my.telegram.org/apps" target="_blank" rel="noreferrer noopener">
              my.telegram.org/apps
            </a>{" "}
            and log in.
          </li>
          <li>Create an app (any name, platform “Web”).</li>
          <li>Paste its api_id and api_hash below.</li>
        </ol>
        <div className="field">
          <label htmlFor="api-id">api_id</label>
          <input id="api-id" className="input" inputMode="numeric" autoComplete="off" value={apiId} onChange={(e) => setApiId(e.target.value)} placeholder="1234567" />
        </div>
        <div className="field">
          <label htmlFor="api-hash">api_hash</label>
          <input id="api-hash" className="input" autoComplete="off" spellCheck={false} value={apiHash} onChange={(e) => setApiHash(e.target.value)} placeholder="32 letters and numbers" />
        </div>
        <button className="btn primary lg" type="submit" disabled={!ok}>
          Continue
        </button>
        <p className="auth-note">These stay in this browser. To skip this step, put them in a .env file as VITE_TG_API_ID and VITE_TG_API_HASH.</p>
      </form>
    </Shell>
  );
}

type Step = "phone" | "code" | "password" | "working";

function friendly(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err);
  if (/PHONE_NUMBER_INVALID/.test(msg)) return "That phone number doesn't look right. Include your country code, like +44 7700 900123.";
  if (/PHONE_CODE_INVALID|PHONE_CODE_EMPTY/.test(msg)) return "That code isn't right. Check the latest message from Telegram.";
  if (/PHONE_CODE_EXPIRED/.test(msg)) return "That code expired. Start again to get a new one.";
  if (/PASSWORD_HASH_INVALID/.test(msg)) return "That password isn't right.";
  if (/API_ID_INVALID|API_ID_PUBLISHED_FLOOD/.test(msg)) return "Telegram didn't accept the api_id / api_hash. Check them at my.telegram.org.";
  const flood = msg.match(/FLOOD_WAIT_(\d+)|wait of (\d+) seconds/i);
  if (flood) return `Too many attempts. Try again in ${Math.ceil(Number(flood[1] ?? flood[2]) / 60)} minutes.`;
  if (/PHONE_NUMBER_BANNED/.test(msg)) return "Telegram has banned this phone number.";
  return msg;
}

export function Login() {
  const [step, setStep] = useState<Step>("phone");
  const [phone, setPhone] = useState("");
  const [code, setCode] = useState("");
  const [password, setPassword] = useState("");
  const [hint, setHint] = useState<string>();
  const [viaApp, setViaApp] = useState(true);
  const [error, setError] = useState<string>();
  const started = useRef(false);
  const phoneAsks = useRef(0);
  const resolver = useRef<((v: string) => void) | null>(null);

  const ask = (s: Step) =>
    new Promise<string>((resolve) => {
      resolver.current = resolve;
      setStep(s);
    });

  const answer = (value: string) => {
    setError(undefined);
    setStep("working");
    const r = resolver.current;
    resolver.current = null;
    r?.(value);
  };

  const begin = () => {
    setError(undefined);
    if (started.current) return answer(phone.trim());
    started.current = true;
    setStep("working");
    login({
      phone: () => (phoneAsks.current++ === 0 ? Promise.resolve(phone.trim()) : ask("phone")),
      code: (app) => {
        setViaApp(app);
        setCode("");
        return ask("code");
      },
      password: (h) => {
        setHint(h);
        setPassword("");
        return ask("password");
      },
      onError: (err) => setError(friendly(err)),
    }).catch((err) => {
      started.current = false;
      phoneAsks.current = 0;
      setError(friendly(err));
      setStep("phone");
    });
  };

  const index = step === "phone" ? 0 : step === "code" ? 1 : step === "password" ? 2 : 1;
  return (
    <Shell>
      <div className="auth-card">
        <div className="steps" aria-hidden="true">
          {[0, 1, 2].map((i) => (
            <i key={i} className={i <= index ? "on" : ""} />
          ))}
        </div>
        {error && <p className="auth-error" role="alert">{error}</p>}

        {step === "phone" && (
          <form onSubmit={(e) => (e.preventDefault(), phone.trim() && begin())}>
            <h2>Sign in with Telegram</h2>
            <p>Telegram will send you a code.</p>
            <div className="field">
              <label htmlFor="phone">Phone number</label>
              <input id="phone" className="input" type="tel" autoComplete="tel" autoFocus value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="+1 555 010 0000" />
            </div>
            <button className="btn primary lg" type="submit" disabled={!phone.trim()}>
              Send code
            </button>
          </form>
        )}

        {step === "code" && (
          <form onSubmit={(e) => (e.preventDefault(), code.trim() && answer(code.trim()))}>
            <h2>Enter the code</h2>
            <p>{viaApp ? "We sent it to your Telegram app — look for a message from “Telegram”." : `We sent it by SMS to ${phone}.`}</p>
            <div className="field">
              <label htmlFor="code">Code</label>
              <input id="code" className="input" inputMode="numeric" autoComplete="one-time-code" autoFocus value={code} onChange={(e) => setCode(e.target.value)} placeholder="12345" />
            </div>
            <button className="btn primary lg" type="submit" disabled={!code.trim()}>
              Continue
            </button>
          </form>
        )}

        {step === "password" && (
          <form onSubmit={(e) => (e.preventDefault(), password && answer(password))}>
            <h2>Two-step verification</h2>
            <p>Your account has a password{hint ? ` (hint: ${hint})` : ""}.</p>
            <div className="field">
              <label htmlFor="pw">Password</label>
              <input id="pw" className="input" type="password" autoComplete="current-password" autoFocus value={password} onChange={(e) => setPassword(e.target.value)} />
            </div>
            <button className="btn primary lg" type="submit" disabled={!password}>
              Sign in
            </button>
          </form>
        )}

        {step === "working" && (
          <div style={{ display: "flex", alignItems: "center", gap: 12, padding: "18px 0" }}>
            <span className="spinner" />
            <span className="muted">Talking to Telegram…</span>
          </div>
        )}

        <p className="auth-note">
          TelePC runs entirely in your browser and connects straight to Telegram. The first time you sign in it creates a
          private channel called “TelePC” to hold your files.
          {!envCreds() && (
            <>
              {" "}
              <a
                href="#"
                onClick={(e) => {
                  e.preventDefault();
                  saveApiCreds(null);
                  set({ phase: "setup" });
                }}
              >
                Use different API credentials
              </a>
            </>
          )}
        </p>
      </div>
    </Shell>
  );
}

export function BootError({ message }: { message?: string }) {
  return (
    <Shell>
      <div className="auth-card">
        <h2>Can't reach Telegram</h2>
        <p>{message ?? "Something went wrong while connecting."}</p>
        <button className="btn primary lg" onClick={() => location.reload()}>
          Try again
        </button>
      </div>
    </Shell>
  );
}
