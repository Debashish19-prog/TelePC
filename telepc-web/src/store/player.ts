import { create } from "zustand";
import { readTags } from "../lib/id3";
import type { FileRecord } from "../lib/types";
import { getFileBlob, getFileUrl, markOpened } from "./actions";
import { audioHead, canStream, prefetchStart, streamUrl } from "./stream";
import { get as getMain, selectLibrary } from "./store";

/**
 * Music playback: a queue built from the list you opened a song in, with
 * shuffle, repeat, seeking, volume and speed. One <audio> element (see
 * components/Player.tsx) is driven from here.
 */

export type Repeat = "off" | "all" | "one";

export interface NowPlayingTags {
  title?: string;
  artist?: string;
  album?: string;
  artUrl?: string;
}

export interface PlayerState {
  queue: number[]; // file ids, in list order
  order: number[]; // play order: indexes into queue (shuffled or not)
  pos: number; // position in `order`
  playing: boolean;
  expanded: boolean; // Now Playing window open
  showQueue: boolean;
  shuffle: boolean;
  repeat: Repeat;
  volume: number; // 0..1
  muted: boolean;
  rate: number;
  time: number;
  duration: number;
  loading: boolean;
  error?: string;
  url?: string;
  tags?: NowPlayingTags;
  context?: string; // "Music", "Downloads", search text…
}

interface Prefs {
  volume: number;
  muted: boolean;
  repeat: Repeat;
  shuffle: boolean;
  rate: number;
}

function loadPrefs(): Prefs {
  const fallback: Prefs = { volume: 0.9, muted: false, repeat: "off", shuffle: false, rate: 1 };
  try {
    return { ...fallback, ...(JSON.parse(localStorage.getItem("telepc.player") ?? "{}") as Partial<Prefs>) };
  } catch {
    return fallback;
  }
}

const prefs = loadPrefs();

export const usePlayer = create<PlayerState>()(() => ({
  queue: [],
  order: [],
  pos: 0,
  playing: false,
  expanded: false,
  showQueue: false,
  shuffle: prefs.shuffle,
  repeat: prefs.repeat,
  volume: prefs.volume,
  muted: prefs.muted,
  rate: prefs.rate,
  time: 0,
  duration: 0,
  loading: false,
}));

const st = usePlayer.getState;
const put = usePlayer.setState;

function savePrefs() {
  const { volume, muted, repeat, shuffle, rate } = st();
  try {
    localStorage.setItem("telepc.player", JSON.stringify({ volume, muted, repeat, shuffle, rate }));
  } catch {
    /* ignore */
  }
}

let audio: HTMLAudioElement | null = null;
export function attachAudio(el: HTMLAudioElement | null) {
  audio = el;
}

export function currentId(s: PlayerState = st()): number | undefined {
  return s.queue.length ? s.queue[s.order[s.pos]] : undefined;
}

export function currentFile(s: PlayerState = st()): FileRecord | undefined {
  const id = currentId(s);
  return id === undefined ? undefined : selectLibrary(getMain()).byId.get(id);
}

/** Display title/artist: song tags first, then Telegram's, then the file name. */
export function trackTitle(f: FileRecord | undefined, tags?: NowPlayingTags): string {
  return tags?.title || f?.audio?.title || (f ? f.name.replace(/\.[^.]+$/, "") : "");
}
export function trackArtist(f: FileRecord | undefined, tags?: NowPlayingTags): string {
  return tags?.artist || f?.audio?.artist || f?.source?.name || (f ? f.folder.split("/").pop() ?? "" : "");
}

function makeOrder(n: number, start: number, shuffle: boolean): number[] {
  const all = [...Array(n).keys()];
  if (!shuffle) return all;
  const rest = all.filter((i) => i !== start);
  for (let i = rest.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [rest[i], rest[j]] = [rest[j], rest[i]];
  }
  return [start, ...rest];
}

let artUrl: string | undefined;
let loadToken = 0;

async function load(): Promise<void> {
  const id = currentId();
  if (id === undefined) return;
  const token = ++loadToken;
  const f = currentFile();
  if (artUrl) URL.revokeObjectURL(artUrl);
  artUrl = undefined;
  put({ loading: true, error: undefined, url: undefined, time: 0, duration: f?.duration ?? 0, tags: undefined });
  try {
    // Stream when the service worker is up; otherwise download the whole song first.
    const streamed = streamUrl(id);
    const url = streamed ?? (await getFileUrl(id));
    if (token !== loadToken) return;
    put({ url, loading: false });
    markOpened(id);
    void (streamed ? audioHead(id) : getFileBlob(id)).then(readTags).then((tags) => {
      if (token !== loadToken) return;
      artUrl = tags.picture ? URL.createObjectURL(tags.picture) : undefined;
      put({ tags: { title: tags.title, artist: tags.artist, album: tags.album, artUrl } });
    });
    prefetchNext();
  } catch (e) {
    if (token === loadToken) put({ loading: false, playing: false, error: e instanceof Error ? e.message : String(e) });
  }
}

function prefetchNext() {
  const s = st();
  const nextPos = s.pos + 1 < s.order.length ? s.pos + 1 : s.repeat === "all" ? 0 : -1;
  if (nextPos < 0) return;
  const id = s.queue[s.order[nextPos]];
  const f = selectLibrary(getMain()).byId.get(id);
  if (canStream()) prefetchStart(id);
  else if (f && f.size < 60e6) void getFileBlob(id).catch(() => undefined);
}

/** Start playing `id`, queueing the other music files from `ids`. */
export function playQueue(ids: number[], id: number, context?: string) {
  const lib = selectLibrary(getMain());
  let queue = ids.filter((x) => lib.byId.get(x)?.kind === "music");
  if (!queue.includes(id)) queue = [id];
  const start = queue.indexOf(id);
  const { shuffle } = st();
  put({
    queue,
    order: makeOrder(queue.length, start, shuffle),
    pos: shuffle ? 0 : start,
    playing: true,
    expanded: true,
    showQueue: false,
    context,
  });
  void load();
}

function go(pos: number) {
  put({ pos, playing: true });
  void load();
}

export function playAt(queueIndex: number) {
  const pos = st().order.indexOf(queueIndex);
  if (pos >= 0) go(pos);
}

export function togglePlay() {
  const s = st();
  if (!s.queue.length) return;
  if (s.error) {
    put({ playing: true });
    void load();
    return;
  }
  put({ playing: !s.playing });
}

export function setPlaying(playing: boolean) {
  if (st().playing !== playing) put({ playing });
}

export function seek(t: number) {
  const { duration } = st();
  const clamped = Math.max(0, Math.min(duration || t, t));
  if (audio && Number.isFinite(clamped)) audio.currentTime = clamped;
  put({ time: clamped });
}

export function skipBy(seconds: number) {
  seek((audio?.currentTime ?? st().time) + seconds);
}

export function next(auto = false) {
  const s = st();
  if (s.pos + 1 < s.order.length) return go(s.pos + 1);
  if (s.repeat === "all" || !auto) return go(0);
  // End of the queue with repeat off: stop at the start of the last song.
  put({ playing: false });
  seek(0);
}

export function prev() {
  const s = st();
  // Standard behaviour: restart the song unless we're near its start.
  if ((audio?.currentTime ?? s.time) > 3 || (s.pos === 0 && s.repeat !== "all")) return seek(0);
  go(s.pos > 0 ? s.pos - 1 : s.order.length - 1);
}

export function onEnded() {
  if (st().repeat === "one") {
    seek(0);
    void audio?.play();
    return;
  }
  next(true);
}

export function toggleShuffle() {
  const s = st();
  const cur = s.order[s.pos] ?? 0;
  const shuffle = !s.shuffle;
  const order = makeOrder(s.queue.length, cur, shuffle);
  put({ shuffle, order, pos: order.indexOf(cur) });
  savePrefs();
}

export function cycleRepeat() {
  const order: Repeat[] = ["off", "all", "one"];
  put({ repeat: order[(order.indexOf(st().repeat) + 1) % order.length] });
  savePrefs();
}

export function setVolume(volume: number) {
  const v = Math.max(0, Math.min(1, volume));
  put({ volume: v, muted: v === 0 });
  savePrefs();
}

export function toggleMute() {
  const s = st();
  put({ muted: !s.muted, volume: s.muted && s.volume === 0 ? 0.5 : s.volume });
  savePrefs();
}

export const RATES = [0.75, 1, 1.25, 1.5, 2];

export function cycleRate() {
  const i = RATES.indexOf(st().rate);
  put({ rate: RATES[(i + 1) % RATES.length] });
  savePrefs();
}

export function setExpanded(expanded: boolean) {
  put({ expanded, showQueue: expanded ? st().showQueue : false });
}

export function toggleQueue() {
  put({ showQueue: !st().showQueue });
}

export function stopPlayer() {
  audio?.pause();
  loadToken++;
  if (artUrl) URL.revokeObjectURL(artUrl);
  artUrl = undefined;
  put({ queue: [], order: [], pos: 0, playing: false, expanded: false, showQueue: false, url: undefined, tags: undefined, time: 0, duration: 0, error: undefined, loading: false });
}

// Fed by the <audio> element.
export function setClock(time: number, duration?: number) {
  const patch: Partial<PlayerState> = { time };
  if (duration !== undefined && Number.isFinite(duration) && duration > 0) patch.duration = duration;
  put(patch);
}

export function setPlaybackError(message: string) {
  put({ error: message, playing: false, loading: false });
}

export function isLoading(): boolean {
  return st().loading;
}
