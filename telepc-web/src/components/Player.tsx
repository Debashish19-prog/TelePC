import {
  ChevronDown, Download, ListMusic, LoaderCircle, Maximize2, Music, Pause, Play, Repeat, Repeat1, Shuffle, SkipBack,
  SkipForward, Volume1, Volume2, VolumeX, X,
} from "lucide-react";
import { useEffect, useRef, useState, type CSSProperties } from "react";
import { useShallow } from "zustand/react/shallow";
import { formatDuration } from "../lib/format";
import { saveToDevice } from "../store/actions";
import {
  attachAudio, currentFile, cycleRate, cycleRepeat, isLoading, next, onEnded, playAt, prev, seek, setClock, setExpanded,
  setPlaybackError, setPlaying, setVolume, skipBy, stopPlayer, toggleMute, togglePlay, toggleQueue, toggleShuffle,
  trackArtist, trackTitle, usePlayer, type NowPlayingTags,
} from "../store/player";
import { selectLibrary, useStore } from "../store/store";
import type { FileRecord } from "../lib/types";
import { useThumb } from "./Thumb";

// ---------------------------------------------------------------------------
// artwork
// ---------------------------------------------------------------------------

const ART_PALETTE: [string, string][] = [
  ["#7c66e8", "#c56cf0"], ["#3d6ff0", "#5ac8fa"], ["#e2764d", "#f5b84b"], ["#2f9d5a", "#7fd6a0"],
  ["#dc4f87", "#ff8fbc"], ["#3aa6b9", "#7c66e8"], ["#c4951a", "#e2764d"],
];

function placeholderColors(seed: string): [string, string] {
  let h = 0;
  for (const ch of seed) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return ART_PALETTE[h % ART_PALETTE.length];
}

/** Cover from the song's tags, else Telegram's thumbnail, else a coloured tile. */
function useArtUrl(file: FileRecord | undefined, tags?: NowPlayingTags): string | undefined {
  const { url } = useThumb(file);
  return tags?.artUrl ?? url;
}

function Artwork({ file, tags, className, iconSize = 28 }: { file?: FileRecord; tags?: NowPlayingTags; className: string; iconSize?: number }) {
  const { ref, url } = useThumb(file);
  const art = tags?.artUrl ?? url;
  const [a, b] = placeholderColors(file?.name ?? "telepc");
  return (
    <span
      className={`${className} art`}
      ref={(el) => {
        ref.current = el;
      }}
      style={art ? undefined : { background: `linear-gradient(135deg, ${a}, ${b})` }}
    >
      {art ? <img src={art} alt="" draggable={false} /> : <Music size={iconSize} color="#fff" strokeWidth={1.8} />}
    </span>
  );
}

/** Average colour of the artwork, used to tint the Now Playing window. */
function useTint(src: string | undefined, fallback: string): string {
  const [tint, setTint] = useState(fallback);
  useEffect(() => {
    setTint(fallback);
    if (!src) return;
    let alive = true;
    const img = new Image();
    img.onload = () => {
      try {
        const c = document.createElement("canvas");
        c.width = c.height = 8;
        const ctx = c.getContext("2d")!;
        ctx.drawImage(img, 0, 0, 8, 8);
        const d = ctx.getImageData(0, 0, 8, 8).data;
        let r = 0, g = 0, b = 0;
        for (let i = 0; i < d.length; i += 4) {
          r += d[i];
          g += d[i + 1];
          b += d[i + 2];
        }
        const n = d.length / 4;
        if (alive) setTint(`rgb(${Math.round(r / n)}, ${Math.round(g / n)}, ${Math.round(b / n)})`);
      } catch {
        /* keep fallback */
      }
    };
    img.src = src;
    return () => {
      alive = false;
    };
  }, [src, fallback]);
  return tint;
}

// ---------------------------------------------------------------------------
// controls
// ---------------------------------------------------------------------------

function SeekBar({ compact = false }: { compact?: boolean }) {
  const { time, duration, loading } = usePlayer(useShallow((s) => ({ time: s.time, duration: s.duration, loading: s.loading })));
  const [scrub, setScrub] = useState<number | null>(null);
  const shown = scrub ?? time;
  const pct = duration ? Math.min(100, (shown / duration) * 100) : 0;
  return (
    <div className={`seek${compact ? " compact" : ""}`}>
      <span className="seek-time">{formatDuration(shown)}</span>
      <input
        type="range"
        className="range"
        min={0}
        max={duration || 1}
        step={0.1}
        value={shown}
        disabled={loading || !duration}
        aria-label="Seek"
        aria-valuetext={`${formatDuration(shown)} of ${formatDuration(duration)}`}
        style={{ "--pct": `${pct}%` } as CSSProperties}
        onPointerDown={() => setScrub(time)}
        onChange={(e) => {
          const v = Number(e.target.value);
          if (scrub !== null) setScrub(v);
          else seek(v); // keyboard
        }}
        onPointerUp={(e) => {
          seek(Number((e.target as HTMLInputElement).value));
          setScrub(null);
        }}
        onPointerCancel={() => setScrub(null)}
      />
      <span className="seek-time end">-{formatDuration(Math.max(0, duration - shown))}</span>
    </div>
  );
}

function PlayButton({ size }: { size: "sm" | "lg" }) {
  const { playing, loading } = usePlayer(useShallow((s) => ({ playing: s.playing, loading: s.loading })));
  const icon = size === "lg" ? 26 : 16;
  return (
    <button className={`play-btn ${size}`} aria-label={playing ? "Pause" : "Play"} title={playing ? "Pause (Space)" : "Play (Space)"} onClick={togglePlay}>
      {loading ? (
        <LoaderCircle size={icon} className="spin" />
      ) : playing ? (
        <Pause size={icon} fill="currentColor" strokeWidth={0} />
      ) : (
        <Play size={icon} fill="currentColor" strokeWidth={0} style={{ marginLeft: size === "lg" ? 3 : 2 }} />
      )}
    </button>
  );
}

function TransportControls({ size }: { size: "sm" | "lg" }) {
  const { shuffle, repeat } = usePlayer(useShallow((s) => ({ shuffle: s.shuffle, repeat: s.repeat })));
  const icon = size === "lg" ? 22 : 16;
  return (
    <div className={`transport ${size}`}>
      <button className={`ctl toggle${shuffle ? " on" : ""}`} aria-pressed={shuffle} aria-label="Shuffle" title={shuffle ? "Shuffle on (S)" : "Shuffle (S)"} onClick={toggleShuffle}>
        <Shuffle size={icon - 3} />
      </button>
      <button className="ctl" aria-label="Previous" title="Previous (P)" onClick={prev}>
        <SkipBack size={icon} fill="currentColor" />
      </button>
      <PlayButton size={size} />
      <button className="ctl" aria-label="Next" title="Next (N)" onClick={() => next()}>
        <SkipForward size={icon} fill="currentColor" />
      </button>
      <button
        className={`ctl toggle${repeat !== "off" ? " on" : ""}`}
        aria-label={`Repeat: ${repeat}`}
        title={repeat === "off" ? "Repeat (R)" : repeat === "all" ? "Repeat all (R)" : "Repeat one (R)"}
        onClick={cycleRepeat}
      >
        {repeat === "one" ? <Repeat1 size={icon - 3} /> : <Repeat size={icon - 3} />}
      </button>
    </div>
  );
}

function VolumeControl() {
  const { volume, muted } = usePlayer(useShallow((s) => ({ volume: s.volume, muted: s.muted })));
  const level = muted ? 0 : volume;
  const Icon = level === 0 ? VolumeX : level < 0.5 ? Volume1 : Volume2;
  return (
    <div className="volume">
      <button className="ctl" aria-label={muted ? "Unmute" : "Mute"} title={muted ? "Unmute (M)" : "Mute (M)"} onClick={toggleMute}>
        <Icon size={17} />
      </button>
      <input
        type="range"
        className="range"
        min={0}
        max={1}
        step={0.01}
        value={level}
        aria-label="Volume"
        style={{ "--pct": `${level * 100}%` } as CSSProperties}
        onChange={(e) => setVolume(Number(e.target.value))}
      />
    </div>
  );
}

function RateButton() {
  const rate = usePlayer((s) => s.rate);
  return (
    <button className={`rate-btn${rate !== 1 ? " on" : ""}`} title="Playback speed" aria-label={`Playback speed ${rate}×`} onClick={cycleRate}>
      {rate}×
    </button>
  );
}

function useNowPlaying() {
  const s = usePlayer(useShallow((p) => ({ queue: p.queue, order: p.order, pos: p.pos, tags: p.tags, error: p.error, loading: p.loading })));
  useStore(selectLibrary); // re-render when the library changes (renames, etc.)
  const file = currentFile();
  const progress = useStore((m) => (file ? m.downloading[file.id] : undefined));
  return { ...s, file, progress, title: trackTitle(file, s.tags), artist: trackArtist(file, s.tags) };
}

// ---------------------------------------------------------------------------
// the <audio> element + system media controls
// ---------------------------------------------------------------------------

export function AudioEngine() {
  const { url, playing, volume, muted, rate } = usePlayer(
    useShallow((s) => ({ url: s.url, playing: s.playing, volume: s.volume, muted: s.muted, rate: s.rate })),
  );
  const ref = useRef<HTMLAudioElement>(null);
  const np = useNowPlaying();
  const art = useArtUrl(np.file, np.tags);

  useEffect(() => {
    attachAudio(ref.current);
    return () => attachAudio(null);
  }, []);

  useEffect(() => {
    const el = ref.current;
    if (!el || !url) return;
    if (playing) {
      el.play().catch((e: Error) => {
        if (e.name !== "AbortError") setPlaying(false);
      });
    } else el.pause();
  }, [playing, url]);

  useEffect(() => {
    if (!ref.current) return;
    ref.current.volume = volume;
    ref.current.muted = muted;
  }, [volume, muted]);

  useEffect(() => {
    if (ref.current) ref.current.playbackRate = rate;
  }, [rate, url]);

  // Media Session: lock screen, notification centre, keyboard media keys.
  useEffect(() => {
    if (!("mediaSession" in navigator)) return;
    const ms = navigator.mediaSession;
    const handlers: [MediaSessionAction, MediaSessionActionHandler][] = [
      ["play", () => setPlaying(true)],
      ["pause", () => setPlaying(false)],
      ["previoustrack", () => prev()],
      ["nexttrack", () => next()],
      ["seekbackward", (d) => skipBy(-(d.seekOffset ?? 10))],
      ["seekforward", (d) => skipBy(d.seekOffset ?? 10)],
      ["seekto", (d) => d.seekTime !== undefined && seek(d.seekTime)],
      ["stop", () => stopPlayer()],
    ];
    for (const [action, fn] of handlers) {
      try {
        ms.setActionHandler(action, fn);
      } catch {
        /* unsupported action */
      }
    }
    return () => {
      for (const [action] of handlers) {
        try {
          ms.setActionHandler(action, null);
        } catch {
          /* ignore */
        }
      }
    };
  }, []);

  useEffect(() => {
    if (!("mediaSession" in navigator)) return;
    if (!np.file) {
      navigator.mediaSession.metadata = null;
      return;
    }
    navigator.mediaSession.metadata = new MediaMetadata({
      title: np.title,
      artist: np.artist,
      album: np.tags?.album ?? "TelePC",
      artwork: art ? [{ src: art, sizes: "512x512" }] : [],
    });
  }, [np.file?.id, np.title, np.artist, np.tags?.album, art]);

  useEffect(() => {
    if ("mediaSession" in navigator) navigator.mediaSession.playbackState = np.file ? (playing ? "playing" : "paused") : "none";
  }, [playing, np.file]);

  const syncPosition = (el: HTMLAudioElement) => {
    if (!("mediaSession" in navigator) || !Number.isFinite(el.duration)) return;
    try {
      navigator.mediaSession.setPositionState({ duration: el.duration, playbackRate: el.playbackRate, position: Math.min(el.currentTime, el.duration) });
    } catch {
      /* ignore */
    }
  };

  return (
    <audio
      ref={ref}
      src={url}
      preload="auto"
      onTimeUpdate={(e) => setClock(e.currentTarget.currentTime)}
      onLoadedMetadata={(e) => {
        setClock(e.currentTarget.currentTime, e.currentTarget.duration);
        syncPosition(e.currentTarget);
      }}
      onDurationChange={(e) => setClock(e.currentTarget.currentTime, e.currentTarget.duration)}
      onSeeked={(e) => syncPosition(e.currentTarget)}
      onRateChange={(e) => syncPosition(e.currentTarget)}
      onPlay={() => setPlaying(true)}
      onPause={(e) => {
        // Pauses caused by switching songs aren't the listener's choice.
        if (!isLoading() && !e.currentTarget.ended && e.currentTarget.getAttribute("src")) setPlaying(false);
      }}
      onEnded={onEnded}
      onError={(e) => {
        if (e.currentTarget.getAttribute("src")) setPlaybackError("Your browser can't play this audio format.");
      }}
    />
  );
}

// ---------------------------------------------------------------------------
// docked player bar
// ---------------------------------------------------------------------------

export function PlayerBar() {
  const active = usePlayer((s) => s.queue.length > 0);
  const np = useNowPlaying();
  const { time, duration } = usePlayer(useShallow((s) => ({ time: s.time, duration: s.duration })));
  if (!active || !np.file) return null;
  const status = np.error ? np.error : np.loading ? `Downloading from Telegram${np.progress ? ` · ${Math.round(np.progress * 100)}%` : "…"}` : np.artist;
  return (
    <div className="player-bar" role="region" aria-label="Music player">
      <div className="pb-progress" style={{ width: `${duration ? (time / duration) * 100 : 0}%` }} />
      <button className="pb-track" onClick={() => setExpanded(true)} title="Open Now Playing">
        <Artwork file={np.file} tags={np.tags} className="pb-art" iconSize={18} />
        <span className="pb-text">
          <span className="pb-title ellipsis">{np.title}</span>
          <span className={`pb-artist ellipsis${np.error ? " err" : ""}`}>{status}</span>
        </span>
      </button>
      <div className="pb-center">
        <TransportControls size="sm" />
        <SeekBar compact />
      </div>
      <div className="pb-right">
        <RateButton />
        <VolumeControl />
        <button className="ctl" aria-label="Up next" title="Up next (Q)" onClick={() => (setExpanded(true), usePlayer.setState({ showQueue: true }))}>
          <ListMusic size={17} />
        </button>
        <button className="ctl" aria-label="Open Now Playing" title="Open Now Playing" onClick={() => setExpanded(true)}>
          <Maximize2 size={16} />
        </button>
        <button className="ctl" aria-label="Stop and close player" title="Stop and close" onClick={stopPlayer}>
          <X size={17} />
        </button>
      </div>
      <div className="pb-mobile">
        <PlayButton size="sm" />
        <button className="ctl" aria-label="Next" onClick={() => next()}>
          <SkipForward size={18} fill="currentColor" />
        </button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Now Playing window
// ---------------------------------------------------------------------------

function UpNext() {
  const { queue, order, pos, tags } = usePlayer(useShallow((s) => ({ queue: s.queue, order: s.order, pos: s.pos, tags: s.tags })));
  const lib = useStore(selectLibrary);
  const currentRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    // Braces matter: newer browsers return a Promise from scrollIntoView, and
    // React would treat a returned value as the effect's cleanup function.
    void currentRef.current?.scrollIntoView({ block: "nearest" });
  }, []);
  return (
    <div className="np-queue" role="list" aria-label="Up next">
      <div className="np-queue-label">Up Next · {queue.length} {queue.length === 1 ? "song" : "songs"}</div>
      {order.map((qi, p) => {
        const f = lib.byId.get(queue[qi]);
        if (!f) return null;
        const current = p === pos;
        return (
          <button
            key={`${qi}-${f.id}`}
            ref={current ? currentRef : undefined}
            role="listitem"
            className={`np-row${current ? " current" : ""}${p < pos ? " played" : ""}`}
            onClick={() => playAt(qi)}
          >
            <Artwork file={f} tags={current ? tags : undefined} className="np-row-art" iconSize={14} />
            <span className="np-row-text">
              <span className="ellipsis">{trackTitle(f, current ? tags : undefined)}</span>
              <small className="ellipsis">{current ? "Now playing" : trackArtist(f)}</small>
            </span>
            <span className="np-row-time">{f.duration ? formatDuration(f.duration) : ""}</span>
          </button>
        );
      })}
    </div>
  );
}

export function NowPlaying() {
  const { expanded, showQueue, playing, context } = usePlayer(
    useShallow((s) => ({ expanded: s.expanded, showQueue: s.showQueue, playing: s.playing, context: s.context })),
  );
  const np = useNowPlaying();
  const art = useArtUrl(np.file, np.tags);
  const tint = useTint(art, placeholderColors(np.file?.name ?? "telepc")[0]);

  useEffect(() => {
    if (!expanded) return;
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (t.tagName === "INPUT" && (t as HTMLInputElement).type !== "range") return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const onRange = t.tagName === "INPUT";
      const k = e.key.toLowerCase();
      const act: Record<string, () => void> = {
        " ": togglePlay,
        escape: () => setExpanded(false),
        n: () => next(),
        p: prev,
        m: toggleMute,
        s: toggleShuffle,
        r: cycleRepeat,
        q: toggleQueue,
      };
      if (!onRange) {
        act.arrowleft = () => skipBy(e.shiftKey ? -30 : -10);
        act.arrowright = () => skipBy(e.shiftKey ? 30 : 10);
        act.arrowup = () => setVolume(usePlayer.getState().volume + 0.1);
        act.arrowdown = () => setVolume(usePlayer.getState().volume - 0.1);
      }
      const fn = act[k];
      if (!fn) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      fn();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [expanded]);

  if (!expanded || !np.file) return null;
  const f = np.file;

  return (
    <>
      <div className="np-scrim" onClick={() => setExpanded(false)} />
      <div className="np" role="dialog" aria-modal="true" aria-label={`Now playing: ${np.title}`} style={{ "--np-tint": tint } as CSSProperties}>
        <div className="np-head">
          <button className="ctl" aria-label="Minimise player" title="Minimise (Esc)" onClick={() => setExpanded(false)}>
            <ChevronDown size={20} />
          </button>
          <div className="np-context">
            <small>Playing from</small>
            <b className="ellipsis">{context ?? "TelePC"}</b>
          </div>
          <button className={`ctl toggle${showQueue ? " on" : ""}`} aria-pressed={showQueue} aria-label="Up next" title="Up next (Q)" onClick={toggleQueue}>
            <ListMusic size={18} />
          </button>
          <button className="ctl" aria-label="Stop and close" title="Stop and close" onClick={stopPlayer}>
            <X size={18} />
          </button>
        </div>

        {showQueue ? (
          <UpNext />
        ) : (
          <div className={`np-art-wrap${playing ? " playing" : ""}`}>
            <Artwork file={f} tags={np.tags} className="np-art" iconSize={72} />
          </div>
        )}

        <div className="np-meta">
          <div style={{ minWidth: 0, flex: 1 }}>
            <div className="np-title ellipsis" title={np.title}>
              {np.title}
            </div>
            <div className="np-artist ellipsis">
              {np.artist}
              {np.tags?.album ? ` — ${np.tags.album}` : ""}
            </div>
          </div>
          <button className="ctl" aria-label="Download" title="Download" onClick={() => void saveToDevice([f.id])}>
            <Download size={18} />
          </button>
        </div>

        {np.error ? (
          <div className="np-error" role="alert">
            {np.error}{" "}
            <button className="btn sm" onClick={togglePlay}>
              Try again
            </button>
          </div>
        ) : np.loading ? (
          <div className="np-loading">
            <div className="bar">
              <i style={{ width: `${Math.round((np.progress ?? 0) * 100)}%` }} />
            </div>
            <span>Downloading from Telegram{np.progress ? ` · ${Math.round(np.progress * 100)}%` : "…"}</span>
          </div>
        ) : (
          <SeekBar />
        )}

        <TransportControls size="lg" />

        <div className="np-extra">
          <VolumeControl />
          <RateButton />
        </div>
      </div>
    </>
  );
}
