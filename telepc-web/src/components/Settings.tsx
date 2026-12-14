import { Bot, CircleCheck, CircleX, ExternalLink, HardDriveUpload, LogOut, X } from "lucide-react";
import { checkStorage, type CheckLine, type CheckResult } from "../store/check";
import { useEffect, useState } from "react";
import { formatBytes, formatCount } from "../lib/format";
import { totalSize } from "../lib/search";
import { saveApiCreds, envCreds, getApiCreds } from "../telegram/client";
import { connectBot, disconnectBot, logout, openDialog, openInTelegram, privacyText, setTheme, updateSettings } from "../store/actions";
import { selectLibrary, set, useStore } from "../store/store";
import { AutoRules } from "./CleanupViews";
import { MOD } from "./TopBar";

type Tab = "general" | "cleanup" | "account";

export function SettingsModal() {
  const open = useStore((s) => s.settingsOpen);
  const [tab, setTab] = useState<Tab>("general");
  useEffect(() => {
    if (!open) return;
    const key = (e: KeyboardEvent) => e.key === "Escape" && set({ settingsOpen: false });
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [open]);
  if (!open) return null;
  const close = () => set({ settingsOpen: false });
  return (
    <>
      <div className="scrim" onClick={close} />
      <div className="modal settings" role="dialog" aria-label="Settings">
        <div className="settings-head">
          {(["general", "cleanup", "account"] as Tab[]).map((t) => (
            <button key={t} className={`tab${tab === t ? " on" : ""}`} onClick={() => setTab(t)}>
              {t === "general" ? "General" : t === "cleanup" ? "Clean Up" : "Account"}
            </button>
          ))}
          <span className="spacer" />
          <button className="icon-btn" aria-label="Close settings" onClick={close} style={{ marginBottom: 6 }}>
            <X size={16} />
          </button>
        </div>
        <div className="settings-body">
          {tab === "general" && <General />}
          {tab === "cleanup" && (
            <>
              <h3 style={{ margin: "14px 0 0" }}>Clean up automatically</h3>
              <AutoRules />
            </>
          )}
          {tab === "account" && <Account />}
        </div>
      </div>
    </>
  );
}

function General() {
  const theme = useStore((s) => s.theme);
  const readText = useStore((s) => s.settings.readText);
  const textIndex = useStore((s) => s.textIndex);
  return (
    <div>
      <h3 style={{ margin: "14px 0 2px" }}>Style</h3>
      <p className="muted" style={{ margin: 0 }}>
        Playful is colourful. Minimal keeps everything black, white and grey. Switch any time from the top bar.
      </p>
      <div className="choice-row">
        <button className={`choice${theme.style === "playful" ? " on" : ""}`} onClick={() => setTheme({ style: "playful" })}>
          <span className="swatches">
            {["#e2d9fb", "#dbe5fb", "#fadbd0", "#d2eedb", "#f8e6b6", "#fad5e3"].map((c) => (
              <i key={c} style={{ background: c }} />
            ))}
          </span>
          <b>Playful</b>
          <span>Pastel folders and colourful clean-up cards</span>
        </button>
        <button className={`choice${theme.style === "minimal" ? " on" : ""}`} onClick={() => setTheme({ style: "minimal" })}>
          <span className="swatches">
            {["#f5f5f6", "#e8e8eb", "#c8c8ce", "#8e8e96", "#4a4a50", "#1d1d1f"].map((c) => (
              <i key={c} style={{ background: c }} />
            ))}
          </span>
          <b>Minimal</b>
          <span>Black, white and grey</span>
        </button>
      </div>
      <h3 style={{ margin: "18px 0 2px" }}>Appearance</h3>
      <div className="choice-row">
        {(["system", "light", "dark"] as const).map((m) => (
          <button key={m} className={`choice${theme.mode === m ? " on" : ""}`} onClick={() => setTheme({ mode: m })}>
            <b>{m === "system" ? "Automatic" : m === "light" ? "Light" : "Dark"}</b>
            <span>{m === "system" ? "Follows your device" : m === "light" ? "Always light" : "Always dark"}</span>
          </button>
        ))}
      </div>
      <div className="toggle-row" style={{ marginTop: 10 }}>
        <div className="tr-text">
          <b>Read text in images</b>
          <span>
            TelePC reads the text in your screenshots, photos and PDFs, right here in your browser, so you can search for words
            inside them. The first run downloads the text-recognition engine (about 10 MB).
            {textIndex.running ? ` Reading text in images ${textIndex.done + 1}/${textIndex.total}…` : ""}
          </span>
        </div>
        <button className={`switch${readText ? " on" : ""}`} role="switch" aria-checked={readText} aria-label="Read text in images" onClick={() => updateSettings({ readText: !readText })} />
      </div>
      <h3 style={{ margin: "18px 0 8px" }}>Shortcuts</h3>
      {[
        [`${MOD} K`, "Quick Search from anywhere in TelePC"],
        [`${MOD} F`, "Search your files"],
        ["Space", "Preview the selected file"],
        [MOD === "⌘" ? "⌘ ⌫" : "Delete", "Move selected files to the Trash"],
        [`${MOD} A`, "Select every file on screen"],
        [`${MOD} ,`, "Settings"],
      ].map(([k, d]) => (
        <div className="detail-row" key={k}>
          <span>{d}</span>
          <span>
            <kbd>{k}</kbd>
          </span>
        </div>
      ))}
    </div>
  );
}

function Account() {
  const me = useStore((s) => s.me);
  const channel = useStore((s) => s.channel);
  const lib = useStore(selectLibrary);
  const creds = getApiCreds();
  return (
    <div>
      <h3 style={{ margin: "14px 0 8px" }}>Telegram</h3>
      <div className="detail-row">
        <span>Signed in as</span>
        <span>
          {me?.name ?? "—"}
          {me?.username ? ` (@${me.username})` : ""}
        </span>
      </div>
      {me?.phone && (
        <div className="detail-row">
          <span>Phone</span>
          <span>+{me.phone}</span>
        </div>
      )}
      <div className="detail-row">
        <span>Storage channel</span>
        <span>{channel?.title ?? "TelePC"} (private)</span>
      </div>
      <div className="detail-row">
        <span>In your library</span>
        <span>
          {formatCount(lib.live.length)} files · {formatBytes(totalSize(lib.live))}
        </span>
      </div>
      <div className="detail-row">
        <span>Telegram app (api_id)</span>
        <span>{creds?.apiId ?? "—"}</span>
      </div>
      <div style={{ display: "flex", gap: 8, marginTop: 16, flexWrap: "wrap" }}>
        <button className="btn" onClick={() => openInTelegram()}>
          <ExternalLink size={14} /> Open channel in Telegram
        </button>
        {!envCreds() && (
          <button
            className="btn"
            onClick={() =>
              openDialog({
                type: "confirm",
                title: "Use different API credentials?",
                message: "You'll be signed out on this device and asked for a new api_id and api_hash. Your files stay in Telegram.",
                confirm: "Change and sign out",
                onConfirm: () => {
                  saveApiCreds(null);
                  void logout();
                },
              })
            }
          >
            Change API credentials
          </button>
        )}
        <button
          className="btn danger"
          onClick={() =>
            openDialog({
              type: "confirm",
              title: "Sign out of TelePC?",
              message: "Your files stay in your Telegram channel. This device forgets the session and its local cache.",
              confirm: "Sign out",
              onConfirm: () => void logout(),
            })
          }
        >
          <LogOut size={14} /> Sign out
        </button>
      </div>
      <PrivacyWarning />
      <StorageCheck />
      <BotSection />
      <p className="auth-note">
        TelePC talks to Telegram directly from this browser. Your session is stored only on this device; there is no TelePC
        server. Anyone with access to this browser profile can read your Telegram account, so sign out on shared computers.
      </p>
    </div>
  );
}

/** Connect the Telegram bot (telepc-bot/) that files what you send it into this channel. */
function BotSection() {
  const bot = useStore((s) => s.settings.bot);
  const online = useStore((s) => s.online);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(undefined);
    try {
      await fn();
      setName("");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <h3 style={{ margin: "22px 0 4px", display: "flex", alignItems: "center", gap: 7 }}>
        <Bot size={17} /> Telegram bot
      </h3>
      <p className="muted" style={{ margin: "0 0 10px" }}>
        Send files to your TelePC bot from the Telegram app, at the app's full upload speed. The bot asks which folder they
        go in, or puts them in the Inbox here to sort later. Set up the bot first (see <code>telepc-bot/README.md</code>),
        then connect it. Connecting makes it an admin of your TelePC channel so it can post there.
      </p>
      {bot ? (
        <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
          <span className="detail-row" style={{ flex: 1, margin: 0 }}>
            <span>Connected</span>
            <span>@{bot}</span>
          </span>
          <a className="btn" href={`https://t.me/${bot}`} target="_blank" rel="noopener noreferrer">
            <ExternalLink size={14} /> Open bot
          </a>
          <button className="btn" disabled={busy || !online} onClick={() => void run(() => connectBot(bot))} title="Make it an admin again and resend your folder list">
            Reconnect
          </button>
          <button className="btn danger" disabled={busy || !online} onClick={() => void run(disconnectBot)}>
            Disconnect
          </button>
        </div>
      ) : (
        <form
          style={{ display: "flex", gap: 8 }}
          onSubmit={(e) => {
            e.preventDefault();
            if (name.trim()) void run(() => connectBot(name));
          }}
        >
          <input className="input" style={{ flex: 1 }} placeholder="@your_telepc_bot" value={name} onChange={(e) => setName(e.target.value)} disabled={busy} />
          <button className="btn primary" type="submit" disabled={busy || !online || !name.trim()}>
            {busy ? "Connecting…" : "Connect"}
          </button>
        </form>
      )}
      {error && (
        <p className="muted" style={{ color: "var(--red)", margin: "8px 0 0" }}>
          {error}
        </p>
      )}
      <div style={{ height: 16 }} />
    </>
  );
}

/** Round-trips a few test files through Telegram and reports what came back, with real speeds. */
function StorageCheck() {
  const online = useStore((s) => s.online);
  const [running, setRunning] = useState(false);
  const [lines, setLines] = useState<CheckLine[]>([]);
  const [result, setResult] = useState<CheckResult>();
  const [error, setError] = useState<string>();
  const run = async () => {
    setRunning(true);
    setLines([]);
    setResult(undefined);
    setError(undefined);
    try {
      setResult(await checkStorage((line) => setLines((l) => [...l, line])));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setRunning(false);
    }
  };
  return (
    <>
      <h3 style={{ margin: "22px 0 4px", display: "flex", alignItems: "center", gap: 7 }}>
        <HardDriveUpload size={17} /> Check Telegram storage
      </h3>
      <p className="muted" style={{ margin: "0 0 10px" }}>
        Sends four test files (a photo, a GIF, a video and a 12 MB file) to your channel, downloads each back, checks they
        are identical, then deletes them. It also measures your real upload and download speed.
      </p>
      <button className="btn" disabled={running || !online} onClick={() => void run()}>
        {running ? "Checking…" : "Run the check"}
      </button>
      {lines.length > 0 && (
        <div className="check-lines">
          {lines.map((l) => (
            <div key={l.name} className={`check-line${l.ok ? "" : " bad"}`}>
              {l.ok ? <CircleCheck size={15} color="var(--green)" /> : <CircleX size={15} color="var(--red)" />}
              <span>
                <b>{l.why}</b>
                <small>
                  {l.name}: {l.detail}
                </small>
              </span>
            </div>
          ))}
        </div>
      )}
      {result && (
        <p className="muted" style={{ margin: "8px 0 0" }}>
          {result.ok ? "Everything came back exactly as sent." : "Something didn't come back right. See above."}
          {result.upload && result.download
            ? ` Upload ${formatBytes(result.upload)}/s · download ${formatBytes(result.download)}/s.`
            : ""}
        </p>
      )}
      {error && (
        <p className="muted" style={{ color: "var(--red)", margin: "8px 0 0" }}>
          {error}
        </p>
      )}
    </>
  );
}

function PrivacyWarning() {
  const privacy = useStore((s) => s.privacy);
  if (!privacy) return null;
  return (
    <div className="auth-warning" role="alert" style={{ margin: "16px 0 0", maxWidth: "none" }}>
      {privacyText(privacy)}
      <button className="btn sm" onClick={() => openInTelegram()}>
        <ExternalLink size={13} /> Open channel in Telegram
      </button>
    </div>
  );
}
