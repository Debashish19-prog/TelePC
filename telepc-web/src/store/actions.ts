import { Api } from "telegram";
import { Raw } from "telegram/events";
import { computeCleanup } from "../lib/cleanup";
import { clearAll, kvGet, kvSet, thumbGet, thumbSet } from "../lib/db";
import {
  baseName, cleanName, cleanTag, folderLabel, isWithin, joinPath, parentOf, sameTag, STARTER_FOLDERS,
} from "../lib/folders";
import { DAY, formatBytes, plural } from "../lib/format";
import { guessMime, looksLikeScreenshot } from "../lib/kinds";
import { extractPdfText, prepareFile, sha256 } from "../lib/media";
import { PIECE_MIME, pieceName, planPieces } from "../lib/pieces";
import { safeMime } from "../lib/safeMime";
import { cleanSidecar, MAX_SIDECAR_BYTES } from "../lib/validate";
import { compact, readExif, readVideoDate, type ByteSource, type FileMeta } from "../lib/meta";
import { readTags } from "../lib/id3";
import { recognizeText, shutdownOcr } from "../lib/ocr";
import { DEFAULT_FILTERS } from "../lib/search";
import { dHash, groupSimilar } from "../lib/similar";
import { sourceFromName, sourceFromUrl } from "../lib/sources";
import type {
  BaseRecord, CleanupKind, FileOverride, FileRecord, FolderColor, FolderMeta, Kind, Route, SavedSearch, Sidecar, SyncedSettings,
} from "../lib/types";
import { connect, getApiCreds, hasSession, signIn, signOut, tg, type LoginHandlers } from "../telegram/client";
import { RemoteFile, fileLoc } from "../telegram/download";
import { closeUploadLanes } from "../telegram/upload";
import * as st from "../telegram/storage";
import { playQueue, stopPlayer } from "./player";
import {
  DEFAULT_SETTINGS, get, selectLibrary, set, type Dialog, type ThemePrefs, type Toast, type UploadTask,
} from "./store";

// ---------------------------------------------------------------------------
// module state (not rendered, so it lives outside the store)
// ---------------------------------------------------------------------------

const messages = new Map<number, Api.Message>();
let maxId = 0;
let sidecarMsgId = 0;
let knownStates = new Set<number>();
let sidecarDirty = false;
let saveTimer: ReturnType<typeof setTimeout> | undefined;
let cacheTimer: ReturnType<typeof setTimeout> | undefined;
let backgroundStarted = false;
let onlineWaiters: (() => void)[] = [];

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

interface IndexCache {
  channelId: string;
  base: BaseRecord[];
  maxId: number;
  sidecar: Sidecar;
  sidecarMsgId: number;
  knownStates: number[];
  dirty: boolean;
  me?: { name: string; username?: string; phone?: string };
}

export function whenOnline(): Promise<void> {
  if (get().online) return Promise.resolve();
  return new Promise((r) => onlineWaiters.push(r));
}

function setOnline(online: boolean) {
  set({ online });
  if (online) {
    const waiters = onlineWaiters;
    onlineWaiters = [];
    waiters.forEach((r) => r());
  }
}

// ---------------------------------------------------------------------------
// boot & sign-in
// ---------------------------------------------------------------------------

let booted = false;

export async function boot(): Promise<void> {
  if (booted) return; // React StrictMode runs effects twice in development
  booted = true;
  set({ route: hashToRoute(location.hash) });
  if (!getApiCreds()) return set({ phase: "setup" });
  if (!hasSession()) return set({ phase: "login" });

  const cache = await kvGet<IndexCache>("index");
  if (cache) applyCache(cache);
  for (let attempt = 0; ; attempt++) {
    try {
      const client = await connect();
      if (!(await client.checkAuthorization())) return set({ phase: "login" });
      await afterAuth();
      return;
    } catch (e) {
      if (!cache && attempt >= 1) return set({ phase: "error", bootError: errText(e) });
      set({ syncError: "Can't reach Telegram. Retrying…" });
      await sleep(Math.min(30_000, 3000 * (attempt + 1)));
    }
  }
}

function applyCache(cache: IndexCache) {
  const base: Record<number, BaseRecord> = {};
  for (const r of cache.base) base[r.id] = r;
  maxId = cache.maxId;
  sidecarMsgId = cache.sidecarMsgId;
  knownStates = new Set(cache.knownStates);
  sidecarDirty = cache.dirty;
  const sc = cache.sidecar;
  set({
    phase: "ready",
    base,
    ov: sc.files,
    folders: sc.folders,
    fmeta: sc.fmeta ?? {},
    saved: sc.saved,
    settings: { ...DEFAULT_SETTINGS, ...sc.settings, rules: { ...DEFAULT_SETTINGS.rules, ...sc.settings.rules } },
    me: cache.me,
    channel: { id: cache.channelId, accessHash: "", title: st.CHANNEL_TITLE },
  });
}

async function afterAuth(): Promise<void> {
  const client = tg();
  const user = await client.getMe();
  const me = {
    name: [user.firstName, user.lastName].filter(Boolean).join(" ") || user.username || "You",
    username: user.username ?? undefined,
    phone: user.phone ?? undefined,
  };
  const channel = await st.ensureChannel(client);
  if (get().channel?.id && get().channel?.id !== channel.id) {
    // A different account or a recreated channel: drop the stale cache.
    messages.clear();
    maxId = 0;
    sidecarMsgId = 0;
    knownStates = new Set();
    set({ base: {}, ov: {}, folders: {}, fmeta: {}, saved: {} });
  }
  set({ me, channel, phase: "ready", syncError: undefined });
  setOnline(true);
  watchChannel();
  void st.checkPrivacy(client, channel).then(
    (r) => {
      if (!r.public && !r.others.length) return set({ privacy: undefined });
      set({ privacy: r });
      toast(privacyText(r), { label: "Open channel", run: () => openInTelegram() }, "error");
    },
    () => undefined,
  );
  await sync(true);
  seedStarterFolders();
  startBackgroundWork();
}

export function privacyText(r: { public: boolean; others: string[] }): string {
  if (r.public) return "Your TelePC channel is public: anyone with its link can see your files. Make it private in Telegram (channel info → Channel type).";
  return `Your TelePC channel isn't private to you: ${r.others.slice(0, 3).join(", ")}${r.others.length > 3 ? ` and ${r.others.length - 3} more` : ""} can see your files. Remove them in Telegram (channel info → Subscribers).`;
}

export async function login(handlers: LoginHandlers): Promise<void> {
  await signIn(handlers);
  await afterAuth();
}

export async function logout(): Promise<void> {
  stopPlayer();
  closeUploadLanes();
  await signOut();
  st.forgetChannel();
  await clearAll();
  await shutdownOcr();
  location.hash = "";
  location.reload();
}

// ---------------------------------------------------------------------------
// syncing with the channel
// ---------------------------------------------------------------------------

function sidecarSnapshot(): Sidecar {
  const s = get();
  return {
    v: 1,
    updatedAt: Date.now(),
    files: s.ov,
    folders: s.folders,
    fmeta: s.fmeta,
    saved: s.saved,
    settings: s.settings,
    paths: selectLibrary(s).folderPaths, // read by the Telegram bot's folder picker
  };
}

function scheduleCache() {
  clearTimeout(cacheTimer);
  cacheTimer = setTimeout(() => void saveCache(), 800);
}

async function saveCache(): Promise<void> {
  const s = get();
  if (!s.channel) return;
  const cache: IndexCache = {
    channelId: s.channel.id,
    base: Object.values(s.base),
    maxId,
    sidecar: sidecarSnapshot(),
    sidecarMsgId,
    knownStates: [...knownStates],
    dirty: sidecarDirty,
    me: s.me,
  };
  await kvSet("index", cache);
}

function ingest(msg: Api.Message): BaseRecord | undefined {
  const parsed = st.parseMessage(msg);
  maxId = Math.max(maxId, msg.id);
  if (parsed?.type !== "file") return undefined;
  messages.set(msg.id, msg);
  set({ base: { ...get().base, [msg.id]: parsed.rec } });
  scheduleCache();
  return parsed.rec;
}

function mergeSidecar(remote: Sidecar) {
  const s = get();
  const ov = { ...s.ov };
  for (const [k, r] of Object.entries(remote.files ?? {})) {
    const l = ov[k];
    if (!l || r.u > l.u) ov[k] = r;
  }
  const folders = { ...s.folders };
  for (const [k, v] of Object.entries(remote.folders ?? {})) {
    const l = folders[k];
    if (l === undefined || Math.abs(v) > Math.abs(l)) folders[k] = v;
  }
  const fmeta = { ...s.fmeta };
  for (const [k, r] of Object.entries(remote.fmeta ?? {})) {
    const l = fmeta[k];
    if (!l || r.u > l.u) fmeta[k] = r;
  }
  const saved = { ...s.saved };
  for (const [k, r] of Object.entries(remote.saved ?? {})) {
    const l = saved[k];
    if (!l || r.u > l.u) saved[k] = r;
  }
  const rs = remote.settings;
  const settings: SyncedSettings =
    rs && rs.u > s.settings.u ? { ...DEFAULT_SETTINGS, ...rs, rules: { ...DEFAULT_SETTINGS.rules, ...rs.rules } } : s.settings;
  set({ ov, folders, fmeta, saved, settings });
}

let syncing: Promise<void> | null = null;

export function sync(full = false): Promise<void> {
  syncing ??= doSync(full).finally(() => (syncing = null));
  return syncing;
}

async function doSync(full: boolean): Promise<void> {
  const { channel } = get();
  if (!channel || !get().online) return;
  set({ syncing: true, syncCount: 0 });
  try {
    const client = tg();
    const res = await st.listMessages(client, channel, full ? 0 : maxId, (n) => set({ syncCount: n }));
    let base: Record<number, BaseRecord>;
    if (full) {
      base = {};
      messages.clear();
    } else {
      base = { ...get().base };
    }
    for (const [id, m] of res.messages) messages.set(id, m);
    for (const r of res.files) base[r.id] = r;
    maxId = Math.max(maxId, res.maxId);
    set({ base });

    const states = res.states.sort((a, b) => a - b);
    if (full) knownStates = new Set(states);
    else states.forEach((id) => knownStates.add(id));
    for (const id of states) {
      if (id <= sidecarMsgId && !full) continue;
      if (id === sidecarMsgId) continue;
      try {
        const rf = await remoteFile(id);
        if (rf.size > MAX_SIDECAR_BYTES) continue; // not a real state file: never downloaded
        const remote = cleanSidecar(JSON.parse(await (await rf.all(client)).text()));
        if (remote) mergeSidecar(remote);
      } catch {
        /* a broken state file is ignored; the next save replaces it */
      }
    }
    if (states.length) sidecarMsgId = Math.max(sidecarMsgId, states[states.length - 1]);
    if (knownStates.size > 1 || sidecarDirty) await flushSidecar();
    set({ syncedAt: Date.now(), syncError: undefined });
    await saveCache();
    if (res.files.length && backgroundStarted) setTimeout(() => void runMetaIndex(), 2_000);
  } catch (e) {
    set({ syncError: `Sync failed: ${errText(e)}` });
  } finally {
    set({ syncing: false });
  }
}

let watching = false;
let liveTimer: ReturnType<typeof setTimeout> | undefined;

/**
 * Telegram pushes new channel posts to the client, so files the bot files (or
 * that you post into the channel) show up within a second instead of at the
 * next 45-second poll.
 */
function watchChannel() {
  if (watching) return;
  watching = true;
  tg().addEventHandler(
    (u: Api.TypeUpdate) => {
      const ch = get().channel;
      if (!ch) return;
      const channelId =
        u instanceof Api.UpdateChannelTooLong
          ? u.channelId
          : u instanceof Api.UpdateNewChannelMessage && u.message.peerId instanceof Api.PeerChannel
            ? u.message.peerId.channelId
            : undefined;
      if (channelId?.toString() !== ch.id) return;
      clearTimeout(liveTimer);
      liveTimer = setTimeout(() => void sync(false), 700);
    },
    new Raw({ types: [Api.UpdateNewChannelMessage, Api.UpdateChannelTooLong] }),
  );
}

function markDirty(delay = 4000) {
  sidecarDirty = true;
  scheduleCache();
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => void flushSidecar(), delay);
}

let flushing: Promise<void> | null = null;

async function flushSidecar(): Promise<void> {
  if (flushing) {
    await flushing;
    if (!sidecarDirty) return;
  }
  const { channel } = get();
  if (!channel || !get().online) return;
  flushing = (async () => {
    sidecarDirty = false;
    try {
      const body = JSON.stringify(sidecarSnapshot());
      const msg = await st.sendDocument(tg(), channel, {
        file: new Blob([body], { type: "application/json" }),
        name: st.SIDECAR_NAME,
        mime: "application/json",
        caption: st.encodeCaption({ v: 1, k: "state" }),
      });
      maxId = Math.max(maxId, msg.id);
      const old = [...knownStates].filter((id) => id !== msg.id);
      knownStates = new Set([msg.id]);
      sidecarMsgId = msg.id;
      if (old.length) await st.deleteMessages(tg(), channel, old).catch(() => undefined);
      await saveCache();
    } catch (e) {
      sidecarDirty = true;
      set({ syncError: `Couldn't save changes to Telegram (${errText(e)}). Retrying…` });
      clearTimeout(saveTimer);
      saveTimer = setTimeout(() => void flushSidecar(), 20_000);
    }
  })();
  await flushing;
  flushing = null;
}

function startBackgroundWork() {
  if (backgroundStarted) return;
  backgroundStarted = true;
  setInterval(() => {
    if (!document.hidden && get().online) void sync(false);
  }, 45_000);
  setTimeout(() => runAutoCleanup(), 20_000);
  setInterval(() => runAutoCleanup(), 3_600_000);
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && get().online) void sync(false);
  });
  window.addEventListener("beforeunload", () => {
    if (sidecarDirty) void saveCache();
  });
  void runTextIndex();
  setTimeout(() => void runMetaIndex(), 5_000);
}

// ---------------------------------------------------------------------------
// per-file state
// ---------------------------------------------------------------------------

function patchFiles(ids: number[], patch: Partial<FileOverride>, delay?: number) {
  const now = Date.now();
  const ov = { ...get().ov };
  for (const id of ids) {
    const k = String(id);
    ov[k] = { ...(ov[k] ?? { u: 0 }), ...patch, u: now };
  }
  set({ ov });
  markDirty(delay);
}

const lib = () => selectLibrary(get());

export function trashFiles(ids: number[], opts: { silent?: boolean } = {}) {
  if (!ids.length) return;
  patchFiles(ids, { t: Date.now() });
  set({ selection: get().selection.filter((id) => !ids.includes(id)), menu: undefined });
  if (!opts.silent) {
    toast(`Moved ${plural(ids.length, "item")} to the Trash`, { label: "Undo", run: () => restoreFiles(ids, true) });
  }
}

export function restoreFiles(ids: number[], quiet = false) {
  patchFiles(ids, { t: null });
  if (!quiet) toast(`Put back ${plural(ids.length, "item")}`);
}

export async function deleteForever(ids: number[]): Promise<void> {
  const { channel } = get();
  if (!channel || !ids.length) return;
  await whenOnline();
  // A file stored in pieces is several messages.
  const messageIds = ids.flatMap((id) => lib().byId.get(id)?.pieces?.map((p) => p.id) ?? [id]);
  try {
    await st.deleteMessages(tg(), channel, messageIds);
  } catch (e) {
    toast(`Couldn't delete: ${errText(e)}`, undefined, "error");
    return;
  }
  const base = { ...get().base };
  const ov = { ...get().ov };
  for (const id of ids) {
    delete base[id];
    delete ov[String(id)];
    messages.delete(id);
  }
  set({ base, ov, selection: [] });
  markDirty();
  toast(`Deleted ${plural(ids.length, "item")} from Telegram`);
}

export function confirmEmptyTrash() {
  const trash = lib().trash;
  if (!trash.length) return;
  openDialog({
    type: "confirm",
    title: "Empty the Trash?",
    message: `${plural(trash.length, "item")} (${formatBytes(trash.reduce((n, f) => n + f.size, 0))}) will be deleted from your Telegram channel for good. This can't be undone.`,
    confirm: "Empty Trash",
    danger: true,
    onConfirm: () => void deleteForever(trash.map((f) => f.id)),
  });
}

export function moveFiles(ids: number[], folder: string) {
  // Inbox files count as moved even into the folder they already sit in: that files them.
  const moving = ids.filter((id) => {
    const f = lib().byId.get(id);
    return f && (f.folder !== folder || f.inbox);
  });
  if (!moving.length) return;
  const from = moving.map((id) => [id, get().ov[String(id)]?.f] as const);
  const filing = moving.every((id) => lib().byId.get(id)?.inbox);
  patchFiles(moving, { f: folder });
  set({ selection: [], menu: undefined });
  toast(`${filing ? "Filed" : "Moved"} ${plural(moving.length, "item")} ${filing && !folder ? "at" : "to"} ${folderLabel(folder)}`, {
    label: "Undo",
    run: () => {
      for (const [id, f] of from) patchFiles([id], { f });
    },
  });
}

/** Takes Inbox files out of the Inbox, leaving them where they are (Home). */
export function keepInPlace(ids: number[]) {
  const files = ids.map((id) => lib().byId.get(id)).filter((f): f is FileRecord => !!f?.inbox);
  if (!files.length) return;
  for (const f of files) patchFiles([f.id], { f: f.folder });
  toast(`Kept ${plural(files.length, "item")} at ${folderLabel(files[0].folder)}`, {
    label: "Undo",
    run: () => patchFiles(files.map((f) => f.id), { f: undefined }),
  });
}

// ---------------------------------------------------------------------------
// the Telegram bot
// ---------------------------------------------------------------------------

/** Makes the bot an admin of the channel, then saves the library state so the bot learns your folders. */
export async function connectBot(username: string): Promise<void> {
  const ch = get().channel;
  if (!ch) throw new Error("Not signed in");
  await whenOnline();
  const handle = await st.connectBot(tg(), ch, username);
  updateSettings({ bot: handle });
  clearTimeout(saveTimer);
  await flushSidecar();
  toast(`Connected @${handle}. Send it a file to try it.`, undefined, "success");
}

export async function disconnectBot(): Promise<void> {
  const ch = get().channel;
  const bot = get().settings.bot;
  if (!ch || !bot) return;
  await whenOnline();
  await st.disconnectBot(tg(), ch, bot);
  updateSettings({ bot: undefined });
  toast(`Disconnected @${bot}`);
}

export function renameFile(id: number, name: string) {
  const clean = name.trim().replace(/[/\\]/g, "-");
  if (clean) patchFiles([id], { n: clean });
}

export function toggleFavourite(ids: number[]) {
  const all = ids.every((id) => lib().byId.get(id)?.fav);
  patchFiles(ids, { fav: !all });
  toast(all ? "Removed from Favourites" : "Added to Favourites");
}

export function createFolder(path: string, opts: { open?: boolean; color?: FolderColor; tags?: string[] } = {}): string | undefined {
  const clean = path.split("/").map(cleanName).filter(Boolean).join("/");
  if (!clean) return undefined;
  if (lib().folders.has(clean)) {
    toast(`There's already a folder called “${baseName(clean)}” here`, undefined, "error");
    return undefined;
  }
  const now = Date.now();
  set({ folders: { ...get().folders, [clean]: now } });
  if (opts.color || opts.tags?.length) {
    set({ fmeta: { ...get().fmeta, [clean]: { color: opts.color, tags: opts.tags, u: now } } });
  }
  markDirty();
  if (opts.open !== false) navigate({ name: "folder", path: clean });
  return clean;
}

function patchFolderMeta(path: string, patch: Partial<Omit<FolderMeta, "u">>) {
  const cur = get().fmeta[path];
  const base = cur && !cur.deleted ? cur : { u: 0 };
  set({ fmeta: { ...get().fmeta, [path]: { ...base, ...patch, deleted: undefined, u: Date.now() } } });
  markDirty();
}

export function setFolderColor(path: string, color: FolderColor) {
  patchFolderMeta(path, { color });
}

export function setFolderTags(path: string, tags: string[]) {
  const out: string[] = [];
  for (const t of tags.map(cleanTag)) if (t && !out.some((x) => sameTag(x, t))) out.push(t);
  patchFolderMeta(path, { tags: out });
}

/** Moves a folder (with everything inside it) to a new path. */
function relocateFolder(from: string, to: string) {
  const now = Date.now();
  const rewrite = (p: string) => to + p.slice(from.length);
  // files, including ones in the Trash so they come back to the right place
  const ov = { ...get().ov };
  for (const f of lib().all) {
    if (!isWithin(f.folder, from)) continue;
    const k = String(f.id);
    ov[k] = { ...(ov[k] ?? { u: 0 }), f: rewrite(f.folder), u: now };
  }
  const folders = { ...get().folders };
  const fmeta = { ...get().fmeta };
  for (const p of lib().folderPaths) {
    if (!isWithin(p, from)) continue;
    folders[rewrite(p)] = now;
    folders[p] = -now;
    const meta = fmeta[p];
    if (meta && !meta.deleted) {
      fmeta[rewrite(p)] = { ...meta, u: now };
      fmeta[p] = { deleted: true, u: now };
    }
  }
  set({ ov, folders, fmeta });
  markDirty();
  // keep the sidebar tree and the current page pointing at the moved folder
  renameExpanded(from, to);
  const r = get().route;
  if (r.name === "folder" && isWithin(r.path, from)) navigate({ name: "folder", path: rewrite(r.path) }, { replace: true });
}

export function renameFolder(path: string, name: string) {
  const clean = cleanName(name);
  if (!clean || clean === baseName(path)) return;
  const to = joinPath(parentOf(path), clean);
  if (lib().folders.has(to)) return toast(`There's already a folder called “${clean}” here`, undefined, "error");
  relocateFolder(path, to);
}

export function moveFolder(path: string, intoParent: string) {
  if (parentOf(path) === intoParent) return;
  if (isWithin(intoParent, path)) return toast("A folder can't go inside itself", undefined, "error");
  const to = joinPath(intoParent, baseName(path));
  if (lib().folders.has(to)) return toast(`${folderLabel(intoParent)} already has a folder called “${baseName(path)}”`, undefined, "error");
  relocateFolder(path, to);
  toast(`Moved “${baseName(path)}” to ${folderLabel(intoParent)}`, { label: "Undo", run: () => relocateFolder(to, path) });
}

export function confirmDeleteFolder(path: string) {
  const node = lib().folders.get(path);
  if (!node) return;
  const inside = node.total;
  openDialog({
    type: "confirm",
    title: `Delete “${node.name}”?`,
    message: inside
      ? `${plural(inside, "file")} (${formatBytes(node.bytes)}) in it and its sub-folders will move to the Trash. You can put them back from there.`
      : "The folder is empty.",
    confirm: "Delete folder",
    danger: true,
    onConfirm: () => deleteFolder(path),
  });
}

export function deleteFolder(path: string) {
  const now = Date.now();
  const ids = lib().live.filter((f) => isWithin(f.folder, path)).map((f) => f.id);
  const paths = lib().folderPaths.filter((p) => isWithin(p, path));
  const before = Object.fromEntries(paths.map((p) => [p, get().folders[p]]));
  if (ids.length) patchFiles(ids, { t: now });
  const folders = { ...get().folders };
  for (const p of paths) folders[p] = -now;
  set({ folders });
  markDirty();
  const r = get().route;
  if (r.name === "folder" && isWithin(r.path, path)) navigate({ name: "folder", path: parentOf(path) }, { replace: true });
  toast(`Deleted “${baseName(path)}”${ids.length ? ` · ${plural(ids.length, "file")} in the Trash` : ""}`, {
    label: "Undo",
    run: () => {
      if (ids.length) restoreFiles(ids, true);
      const restored = { ...get().folders };
      for (const p of paths) restored[p] = before[p] && before[p] > 0 ? before[p] : Date.now();
      set({ folders: restored });
      markDirty();
    },
  });
}

/** Creates Images, Videos, Music, Documents, Archives and Apps once, as plain folders. */
function seedStarterFolders() {
  const s = get();
  if (Object.keys(s.folders).length || Object.keys(s.fmeta).length) return;
  const now = Date.now();
  const folders = { ...s.folders };
  const fmeta = { ...s.fmeta };
  for (const f of STARTER_FOLDERS) {
    folders[f.name] = now;
    fmeta[f.name] = { color: f.color, u: now };
  }
  set({ folders, fmeta });
  markDirty();
}

/** One-off tidy: top-level files go into the starter folder for their type. */
export function sortTopLevelByType() {
  const files = lib().rootFiles;
  const plan = new Map<string, number[]>();
  for (const f of files) {
    const target = STARTER_FOLDERS.find((x) => x.kind === f.kind)?.name;
    if (target) plan.set(target, [...(plan.get(target) ?? []), f.id]);
  }
  if (!plan.size) return toast("Nothing to sort — these files don't match a type folder");
  for (const [folder, ids] of plan) {
    if (!lib().folders.has(folder)) createFolder(folder, { open: false, color: STARTER_FOLDERS.find((x) => x.name === folder)?.color });
    patchFiles(ids, { f: folder });
  }
  const moved = [...plan.values()].reduce((n, l) => n + l.length, 0);
  toast(`Sorted ${plural(moved, "file")} into ${plural(plan.size, "folder")}`, {
    label: "Undo",
    run: () => patchFiles([...plan.values()].flat(), { f: "" }),
  });
}

// expanded folders in the sidebar tree (per device)
function loadExpanded(): string[] {
  try {
    return JSON.parse(localStorage.getItem("telepc.expanded") ?? "[]") as string[];
  } catch {
    return [];
  }
}
export function setExpanded(paths: string[]) {
  set({ expanded: paths });
  try {
    localStorage.setItem("telepc.expanded", JSON.stringify(paths));
  } catch {
    /* ignore */
  }
}
export function toggleExpanded(path: string, open?: boolean) {
  const cur = get().expanded;
  const isOpen = cur.includes(path);
  const want = open ?? !isOpen;
  if (want === isOpen) return;
  setExpanded(want ? [...cur, path] : cur.filter((p) => p !== path));
}
function renameExpanded(from: string, to: string) {
  setExpanded(get().expanded.map((p) => (isWithin(p, from) ? to + p.slice(from.length) : p)));
}
set({ expanded: loadExpanded() });

export function markOpened(id: number) {
  patchFiles([id], { o: Date.now() }, 15_000);
}

export function setFileText(id: number, text: string) {
  patchFiles([id], { x: text }, 30_000);
}

export function keepCopy(setKey: string, id: number) {
  set({ dupKeep: { ...get().dupKeep, [setKey]: id } });
}

// ---------------------------------------------------------------------------
// saved searches & settings
// ---------------------------------------------------------------------------

export function saveSearch(query: string) {
  const id = uid();
  const now = Date.now();
  const entry: SavedSearch = { id, name: query, query, createdAt: now, u: now };
  set({ saved: { ...get().saved, [id]: entry } });
  markDirty();
  toast("Saved to the sidebar");
}

export function removeSaved(id: string) {
  const cur = get().saved[id];
  if (!cur) return;
  set({ saved: { ...get().saved, [id]: { ...cur, deleted: true, u: Date.now() } } });
  markDirty();
  if (get().route.name === "saved") navigate({ name: "home" });
}

export function updateSettings(patch: Partial<Omit<SyncedSettings, "u">>) {
  const s = get().settings;
  set({ settings: { ...s, ...patch, rules: { ...s.rules, ...patch.rules }, u: Date.now() } });
  markDirty();
  if (patch.readText) void runTextIndex();
}

export function setTheme(patch: Partial<ThemePrefs>) {
  const theme = { ...get().theme, ...patch };
  set({ theme });
  try {
    localStorage.setItem("telepc.theme", JSON.stringify(theme));
  } catch {
    /* ignore */
  }
}

export function setViewMode(viewMode: "grid" | "list") {
  set({ viewMode });
  try {
    localStorage.setItem("telepc.view", viewMode);
  } catch {
    /* ignore */
  }
}

// ---------------------------------------------------------------------------
// thumbnails & file contents
// ---------------------------------------------------------------------------

const thumbUrls = new Map<number, string>();
const thumbPending = new Map<number, Promise<string | undefined>>();
let thumbActive = 0;
const thumbQueue: (() => void)[] = [];

async function thumbSlot<T>(fn: () => Promise<T>): Promise<T> {
  if (thumbActive >= 8) await new Promise<void>((r) => thumbQueue.push(r));
  thumbActive++;
  try {
    return await fn();
  } finally {
    thumbActive--;
    thumbQueue.shift()?.();
  }
}

const thumbKey = (id: number) => `${get().channel?.id ?? "x"}:${id}`;

export async function getMessage(id: number): Promise<Api.Message> {
  const cached = messages.get(id);
  if (cached) return cached;
  await whenOnline();
  const [msg] = await st.fetchMessages(tg(), get().channel!, [id]);
  if (!msg) throw new Error("This file is no longer in your Telegram channel");
  messages.set(id, msg);
  return msg;
}

/** "2 of the 5 pieces of this file aren't in your Telegram channel…" */
export function missingText(f: FileRecord): string {
  const n = f.missing ?? 0;
  return `${n} of the ${(f.pieces?.length ?? 0) + n} pieces of this file aren't in your Telegram channel, so it can't be opened. Its upload didn't finish: add the file again to complete it.`;
}

const remotes = new Map<number, RemoteFile>();

/** A handle for downloading a file in parallel chunks (and re-fetching its message if the reference expires). */
export async function remoteFile(id: number): Promise<RemoteFile> {
  const hit = remotes.get(id);
  if (hit) return hit;
  await whenOnline();
  const loc = fileLoc(await getMessage(id));
  if (!loc) throw new Error("This message holds no file");
  const rf = new RemoteFile(loc, async () => {
    const [msg] = await st.fetchMessages(tg(), get().channel!, [id]);
    const fresh = msg && fileLoc(msg);
    if (!fresh) throw new Error("This file is no longer in your Telegram channel");
    messages.set(id, msg);
    return fresh;
  });
  remotes.set(id, rf);
  return rf;
}

export function cachedThumb(id: number): string | undefined {
  return thumbUrls.get(id);
}

export async function getThumbBlob(id: number): Promise<Blob | undefined> {
  const key = thumbKey(id);
  const hit = await thumbGet(key);
  if (hit) return hit;
  const rec = get().base[id];
  if (!rec?.thumb) return undefined;
  await whenOnline();
  const blob = await thumbSlot(async () => {
    const bytes = await st.downloadThumb(tg(), await getMessage(id));
    return bytes ? new Blob([bytes as BlobPart], { type: "image/jpeg" }) : undefined;
  });
  if (blob) void thumbSet(key, blob);
  return blob;
}

export function loadThumb(id: number): Promise<string | undefined> {
  const hit = thumbUrls.get(id);
  if (hit) return Promise.resolve(hit);
  let p = thumbPending.get(id);
  if (!p) {
    p = getThumbBlob(id)
      .then((blob) => {
        if (!blob) return undefined;
        const url = URL.createObjectURL(blob);
        thumbUrls.set(id, url);
        return url;
      })
      .catch(() => undefined)
      .finally(() => thumbPending.delete(id));
    thumbPending.set(id, p);
  }
  return p;
}

const blobCache = new Map<number, { blob: Blob; url: string }>();

/** Streaming registers a lookup here so a full download can reuse chunks it already holds. */
let chunkSource: ((id: number) => (index: number) => Uint8Array | undefined) | undefined;
export function setChunkSource(fn: typeof chunkSource) {
  chunkSource = fn;
}

/** The whole file, if it's already downloaded. */
export function cachedBlob(id: number): { blob: Blob; url: string } | undefined {
  return blobCache.get(id);
}
const blobPending = new Map<number, Promise<Blob>>();
const BLOB_BUDGET = 400e6;

function remember(id: number, blob: Blob): { blob: Blob; url: string } {
  // The URL belongs to this site: a file's claimed type must never turn it into a page (safeMime.ts).
  const type = safeMime(blob.type);
  if (blob.type !== type) blob = new Blob([blob], { type });
  const entry = { blob, url: URL.createObjectURL(blob) };
  blobCache.set(id, entry);
  let total = 0;
  for (const e of blobCache.values()) total += e.blob.size;
  for (const [k, e] of blobCache) {
    if (total <= BLOB_BUDGET || k === id) break;
    URL.revokeObjectURL(e.url);
    blobCache.delete(k);
    total -= e.blob.size;
  }
  return entry;
}

function setDownloadProgress(id: number, p: number | undefined) {
  const downloading = { ...get().downloading };
  if (p === undefined) delete downloading[id];
  else downloading[id] = p;
  set({ downloading });
}

export function getFileBlob(id: number): Promise<Blob> {
  const hit = blobCache.get(id);
  if (hit) {
    blobCache.delete(id);
    blobCache.set(id, hit); // most recently used
    return Promise.resolve(hit.blob);
  }
  let p = blobPending.get(id);
  if (!p) {
    p = (async () => {
      await whenOnline();
      setDownloadProgress(id, 0);
      const rec = lib().byId.get(id);
      if (rec?.missing) throw new Error(missingText(rec));
      if (rec?.pieces) {
        // Pieces one after another, each downloaded in parallel chunks, joined without copying.
        const parts: Blob[] = [];
        let before = 0;
        for (const p of rec.pieces) {
          const rf = await remoteFile(p.id);
          parts.push(await rf.all(tg(), { onProgress: (x) => setDownloadProgress(id, (before + x * p.size) / rec.size) }));
          before += p.size;
        }
        return remember(id, new Blob(parts, { type: rec.mime })).blob;
      }
      const rf = await remoteFile(id);
      const blob = await rf.all(tg(), { onProgress: (x) => setDownloadProgress(id, x), have: chunkSource?.(id) });
      return remember(id, rec?.mime && rec.mime !== blob.type ? new Blob([blob], { type: rec.mime }) : blob).blob;
    })().finally(() => {
      blobPending.delete(id);
      setDownloadProgress(id, undefined);
    });
    blobPending.set(id, p);
  }
  return p;
}

export async function getFileUrl(id: number): Promise<string> {
  await getFileBlob(id);
  return blobCache.get(id)!.url;
}

// Downloading to this device (big files straight to disk, several as a zip) lives in save.ts.
export { downloadFolder, saveToDevice } from "./save";

export function openInTelegram(id?: number) {
  const ch = get().channel;
  if (ch) window.open(st.messageLink(ch, id ?? maxId), "_blank", "noopener");
}

export async function copyText(text: string, what = "Copied text") {
  try {
    await navigator.clipboard.writeText(text);
    toast(what);
  } catch {
    toast("Your browser blocked the clipboard", undefined, "error");
  }
}

// ---------------------------------------------------------------------------
// uploads
// ---------------------------------------------------------------------------

const MAX_PARALLEL = 3; // as Tele-Photo: parts of all three share the same connections, oldest first
let activeUploads = 0;

function updateTask(id: string, patch: Partial<UploadTask>) {
  set({ uploads: get().uploads.map((t) => (t.id === id ? { ...t, ...patch } : t)) });
}

/**
 * Progress, at most every half percent: hashing and sending report every few hundred KB, and each
 * report re-renders the upload list, which for a big folder holds thousands of files.
 */
const shownProgress = new Map<string, number>();
function setProgress(id: string, p: number) {
  if (p < 1 && Math.abs(p - (shownProgress.get(id) ?? -1)) < 0.005) return;
  shownProgress.set(id, p);
  updateTask(id, { progress: p });
}

const ALREADY_THERE = "Already in TelePC";

/** Files in TelePC by folder and name, rebuilt only when the library changes. */
let known: { lib: ReturnType<typeof lib>; byPath: Map<string, FileRecord[]> } | null = null;
function filesAt(folder: string, name: string): FileRecord[] {
  const l = lib();
  if (known?.lib !== l) {
    const byPath = new Map<string, FileRecord[]>();
    for (const f of l.live) {
      if (f.missing) continue; // a big file whose upload didn't finish: upload carries it on
      const k = `${f.folder}\0${f.name}`;
      const list = byPath.get(k);
      if (list) list.push(f);
      else byPath.set(k, [f]);
    }
    known = { lib: l, byPath };
  }
  return known.byPath.get(`${folder}\0${name}`) ?? [];
}

/**
 * Same folder, name, size and modified time as a file uploaded from this or another device: the
 * same file, so it is skipped without reading it. This is what makes uploading a folder again,
 * after an upload broke off, quick. Anything less certain is hashed (sameContent).
 */
function alreadyUploaded(folder: string, file: File): boolean {
  if (!file.lastModified) return false;
  return filesAt(folder, file.name).some((f) => f.size === file.size && f.modified === file.lastModified);
}

function sameContent(folder: string, name: string, hash: string): boolean {
  return filesAt(folder, name).some((f) => f.hash === hash);
}

/** The folder on screen ("" = top level), or undefined on other pages. */
export function currentFolder(): string | undefined {
  const r = get().route;
  return r.name === "folder" ? r.path : r.name === "home" ? "" : undefined;
}

export function addFiles(files: File[], folder?: string) {
  if (!files.length) return;
  const target = folder ?? currentFolder() ?? "";
  let skipped = 0;
  const tasks: UploadTask[] = files.map((file) => {
    const rel = (file as File & { webkitRelativePath?: string }).webkitRelativePath ?? "";
    const dir = rel.split("/").slice(0, -1).join("/");
    const into = dir ? joinPath(target, dir) : target;
    const task: UploadTask = { id: uid(), name: file.name, size: file.size, folder: into, status: "queued", progress: 0, file };
    if (!alreadyUploaded(into, file)) return task;
    skipped++;
    return { ...task, status: "skipped", progress: 1, error: ALREADY_THERE, file: undefined };
  });
  set({ uploads: [...get().uploads, ...tasks], uploadsCollapsed: false });
  if (skipped) toast(skipped === files.length ? `All ${plural(skipped, "file")} are already in TelePC` : `Skipped ${plural(skipped, "file")} already in TelePC`);
  pump();
}

export function addFromUrl(url: string, folder?: string) {
  let name = url;
  try {
    name = decodeURIComponent(new URL(url).pathname.split("/").pop() || new URL(url).hostname);
  } catch {
    return toast("That doesn't look like a link", undefined, "error");
  }
  const task: UploadTask = { id: uid(), name, size: 0, folder: folder ?? currentFolder() ?? "", status: "queued", progress: 0, url };
  set({ uploads: [...get().uploads, task], uploadsCollapsed: false });
  pump();
}

function pump() {
  while (activeUploads < MAX_PARALLEL) {
    const next = get().uploads.find((t) => t.status === "queued");
    if (!next) return;
    activeUploads++;
    updateTask(next.id, { status: "preparing" });
    void runUpload(next.id).finally(() => {
      activeUploads--;
      pump();
    });
  }
}

async function runUpload(id: string): Promise<void> {
  const task = get().uploads.find((t) => t.id === id);
  if (!task) return;
  const controller = new AbortController();
  updateTask(id, { controller });
  try {
    await whenOnline();
    const channel = get().channel!;
    if (task.url) {
      const source = sourceFromUrl(task.url);
      const caption = st.encodeCaption({ v: 1, f: task.folder, m: Date.now(), s: source && { n: source.name, k: "web", d: source.domain, u: task.url } });
      updateTask(id, { status: "uploading", progress: 0.4 });
      const msg = await st.sendFromUrl(tg(), channel, task.url, caption);
      const rec = ingest(msg);
      updateTask(id, { status: "done", progress: 1, name: rec?.name ?? task.name, size: rec?.size ?? 0 });
      return;
    }
    const file = task.file!;
    // Checked again here: the library may have finished loading, or grown, since the file was added.
    const hash = alreadyUploaded(task.folder, file) ? undefined : await sha256(file, (p) => setProgress(id, p * 0.12), controller.signal);
    if (!hash || sameContent(task.folder, file.name, hash)) {
      updateTask(id, { status: "skipped", progress: 1, error: ALREADY_THERE, file: undefined });
      return;
    }
    const prepared = await prepareFile(file, hash);
    const source = sourceFromName(file.name);
    const captionMeta: st.CaptionMeta = {
      v: 1,
      f: task.folder,
      m: file.lastModified || Date.now(),
      h: prepared.hash,
      s: source && { n: source.name, k: source.kind },
      ss: looksLikeScreenshot(file.name) ? 1 : undefined,
      x: prepared.meta,
    };
    const mime = prepared.mime ?? (file.type || guessMime(file.name));
    const plan = planPieces(file.size);
    if (plan.length > 1) {
      await uploadInPieces(id, file, plan, captionMeta, mime, prepared.thumb, controller.signal);
      updateTask(id, { status: "done", progress: 1, file: undefined });
      return;
    }
    const caption = st.encodeCaption(captionMeta);
    updateTask(id, { status: "uploading", progress: 0.12 });
    const msg = await st.sendDocument(tg(), channel, {
      file,
      name: file.name,
      mime,
      caption,
      thumb: prepared.thumb,
      width: prepared.width,
      height: prepared.height,
      duration: prepared.duration,
      title: prepared.title,
      artist: prepared.artist,
      onProgress: (p) => setProgress(id, 0.12 + p * 0.88),
      signal: controller.signal,
    });
    if (prepared.thumb) {
      await thumbSet(thumbKey(msg.id), prepared.thumb);
      thumbUrls.set(msg.id, URL.createObjectURL(prepared.thumb));
    }
    const rec = ingest(msg);
    if (rec && !rec.thumb && prepared.thumb) set({ base: { ...get().base, [rec.id]: { ...rec, thumb: true } } });
    if (prepared.text !== undefined) patchFiles([msg.id], { x: prepared.text }, 10_000);
    updateTask(id, { status: "done", progress: 1, file: undefined });
    if (get().settings.readText) void runTextIndex();
  } catch (e) {
    const cancelled = (e as Error).name === "AbortError";
    updateTask(id, { status: cancelled ? "cancelled" : "error", error: cancelled ? undefined : errText(e) });
  } finally {
    shownProgress.delete(id);
    updateTask(id, { controller: undefined });
  }
}

/**
 * A file over 1.95 GB, sent as numbered 1 GB pieces (lib/pieces.ts). Pieces already in the channel
 * from an earlier, interrupted try at the same file are kept, so a retry carries on from the first
 * missing piece rather than starting again.
 */
async function uploadInPieces(
  taskId: string,
  file: File,
  plan: { start: number; end: number }[],
  base: st.CaptionMeta,
  mime: string,
  thumb: Blob | undefined,
  signal: AbortSignal,
): Promise<void> {
  const channel = get().channel!;
  const earlier = Object.values(get().base).filter((b) => b.piece && b.hash === base.h && b.piece.n === plan.length && b.piece.z === file.size);
  const g = earlier[0]?.piece?.g ?? uid().slice(0, 10);
  const have = new Set(earlier.filter((b) => b.piece!.g === g).map((b) => b.piece!.i));
  let done = plan.reduce((n, p, i) => n + (have.has(i + 1) ? p.end - p.start : 0), 0);
  for (let i = 0; i < plan.length; i++) {
    if (have.has(i + 1)) continue;
    const { start, end } = plan[i];
    const msg = await st.sendDocument(tg(), channel, {
      file: file.slice(start, end),
      name: pieceName(file.name, i),
      mime: PIECE_MIME,
      caption: st.encodeCaption({ ...base, p: { i: i + 1, n: plan.length, z: file.size, mt: mime, g } }),
      thumb: i === 0 ? thumb : undefined,
      onProgress: (p) => setProgress(taskId, 0.12 + (0.88 * (done + p * (end - start))) / file.size),
      signal,
    });
    if (i === 0 && thumb) {
      await thumbSet(thumbKey(msg.id), thumb);
      thumbUrls.set(msg.id, URL.createObjectURL(thumb));
    }
    ingest(msg);
    done += end - start;
  }
}

export function cancelUpload(id: string) {
  const t = get().uploads.find((x) => x.id === id);
  if (!t) return;
  if (t.status === "queued") updateTask(id, { status: "cancelled", file: undefined });
  else t.controller?.abort();
}

export function retryUpload(id: string) {
  updateTask(id, { status: "queued", progress: 0, error: undefined });
  pump();
}

export function clearFinishedUploads() {
  set({ uploads: get().uploads.filter((t) => ["queued", "preparing", "uploading"].includes(t.status)) });
}

// ---------------------------------------------------------------------------
// clean up
// ---------------------------------------------------------------------------

export async function runCleanup(kinds: CleanupKind[]): Promise<void> {
  const groups = computeCleanup(lib().live, Date.now(), get().dupKeep);
  const active = kinds.filter((k) => groups[k].items.length);
  if (!active.length) return;
  set({
    cleanupRun: {
      steps: active.map((k) => ({ kind: k, title: groups[k].title, bytes: groups[k].bytes, count: groups[k].items.length, progress: 0, state: "waiting" })),
      finished: false,
      freed: 0,
    },
  });
  const moved = new Set<number>();
  let freed = 0;
  const step = (i: number, patch: Partial<NonNullable<ReturnType<typeof get>["cleanupRun"]>["steps"][number]>) => {
    const run = get().cleanupRun;
    if (!run) return;
    set({ cleanupRun: { ...run, steps: run.steps.map((s, j) => (j === i ? { ...s, ...patch } : s)) } });
  };
  for (let i = 0; i < active.length; i++) {
    step(i, { state: "moving" });
    const items = groups[active[i]].items.filter((f) => !moved.has(f.id));
    for (let frame = 1; frame <= 20; frame++) {
      await sleep(35);
      step(i, { progress: frame / 20 });
    }
    patchFiles(items.map((f) => f.id), { t: Date.now() });
    for (const f of items) {
      moved.add(f.id);
      freed += f.size;
    }
    step(i, { state: "done", progress: 1 });
    const run = get().cleanupRun;
    if (run) set({ cleanupRun: { ...run, freed } });
  }
  const run = get().cleanupRun;
  if (run) set({ cleanupRun: { ...run, finished: true, freed } });
}

export function runAutoCleanup() {
  const { rules } = get().settings;
  const now = Date.now();
  const live = lib().live;
  let filed = 0;
  let trashed = 0;
  if (rules.fileScreenshots) {
    const byFolder = new Map<string, number[]>();
    for (const f of live) {
      if (!f.screenshot || !["", "Desktop", "Downloads"].includes(f.folder) || f.createdAt > now - DAY) continue;
      const d = new Date(f.createdAt);
      const folder = `Screenshots/${d.toLocaleString("en-US", { month: "long" })} ${d.getFullYear()}`;
      byFolder.set(folder, [...(byFolder.get(folder) ?? []), f.id]);
    }
    for (const [folder, ids] of byFolder) {
      patchFiles(ids, { f: folder });
      filed += ids.length;
    }
  }
  const groups = computeCleanup(lib().live, now, get().dupKeep);
  const toTrash = new Set<number>();
  if (rules.trashOldInstallers) groups.installers.items.forEach((f) => toTrash.add(f.id));
  if (rules.trashForgottenDownloads) groups.downloads.items.forEach((f) => toTrash.add(f.id));
  if (toTrash.size) {
    trashFiles([...toTrash], { silent: true });
    trashed = toTrash.size;
  }
  if (rules.emptyTrashAfter30) {
    const old = lib().trash.filter((f) => (f.trashedAt ?? now) < now - 30 * DAY).map((f) => f.id);
    if (old.length) void deleteForever(old);
  }
  if (filed || trashed) {
    const parts = [filed && `filed ${plural(filed, "screenshot")}`, trashed && `moved ${plural(trashed, "item")} to the Trash`].filter(Boolean);
    toast(`TelePC tidied up: ${parts.join(" and ")}.`);
  }
}

// ---------------------------------------------------------------------------
// recognising text & look-alike photos
// ---------------------------------------------------------------------------

function needsText(f: FileRecord): boolean {
  if (f.textChecked) return false;
  if (f.kind === "images") return !["svg", "heic", "heif", "psd", "raw", "dng", "cr2", "nef", "arw"].includes(f.ext) && f.size <= 10e6;
  return f.ext === "pdf" && f.size <= 30e6;
}

let textLoop = false;

// ---------------------------------------------------------------------------
// metadata for files uploaded without it
// ---------------------------------------------------------------------------

const HEAVY_PHOTO = /^(heic|heif|avif|dng|cr2|cr3|nef|arw|raf|orf|rw2|pef|srw)$/;
let metaRunning = false;

/**
 * Reads a file's metadata straight from Telegram, a few kilobytes at a time: the start of a photo
 * (its EXIF), a video's movie header, a song's tag. Never the whole file.
 */
async function readRemoteMeta(f: FileRecord): Promise<FileMeta | null> {
  const rf = await remoteFile(f.id);
  const src: ByteSource = { size: rf.size, read: (start, end) => rf.read(tg(), start, end) };
  if (f.kind === "images") {
    const head = await src.read(0, HEAVY_PHOTO.test(f.ext) ? 256 * 1024 : 64 * 1024);
    return (await readExif(new Blob([head as BlobPart]))).meta ?? null;
  }
  if (f.kind === "videos") {
    const t = await readVideoDate(src);
    return t ? { t } : null;
  }
  if (f.kind === "music") {
    const head = await src.read(0, 512 * 1024);
    const tags = await readTags(new Blob([head as BlobPart]));
    return compact({ al: tags.album?.slice(0, 80) }) ?? null;
  }
  return null;
}

/** Fills in metadata for photos, videos and songs that arrived without it (from the bot, or older uploads). */
export async function runMetaIndex(): Promise<void> {
  if (metaRunning) return;
  metaRunning = true;
  try {
    const checked = new Set<number>();
    for (;;) {
      const todo = lib()
        .live.filter(
          (f) =>
            !checked.has(f.id) && !f.meta && f.size > 0 && get().ov[String(f.id)]?.mx === undefined &&
            (f.kind === "images" || f.kind === "videos" || f.kind === "music"),
        )
        .sort((a, b) => b.addedAt - a.addedAt) // newest first: what was just sent through the bot
        .slice(0, 12);
      if (!todo.length) return;
      await whenOnline();
      await Promise.all(
        todo.map(async (f) => {
          checked.add(f.id);
          try {
            patchFiles([f.id], { mx: await readRemoteMeta(f) }, 15_000);
          } catch {
            /* network trouble: try again on the next run */
          }
        }),
      );
    }
  } finally {
    metaRunning = false;
  }
}

export async function runTextIndex(): Promise<void> {
  if (textLoop) return;
  textLoop = true;
  let done = 0;
  try {
    for (;;) {
      if (!get().settings.readText) break;
      await whenOnline();
      if (document.hidden) {
        await sleep(4000);
        continue;
      }
      const pending = lib().live.filter(needsText).sort((a, b) => Number(!!b.screenshot) - Number(!!a.screenshot) || b.addedAt - a.addedAt);
      if (!pending.length) break;
      const f = pending[0];
      set({ textIndex: { running: true, done, total: done + pending.length, current: f.name } });
      try {
        const blob = await getFileBlob(f.id);
        setFileText(f.id, f.kind === "images" ? await recognizeText(blob) : await extractPdfText(blob));
      } catch {
        setFileText(f.id, "");
      }
      done++;
      await sleep(250);
    }
  } finally {
    textLoop = false;
    set({ textIndex: { running: false, done, total: done } });
  }
}

export async function scanSimilar(): Promise<void> {
  const images = lib().live.filter((f) => f.kind === "images" && f.thumb);
  set({ similar: { scanning: true, progress: 0, groups: [], scanned: false } });
  const hashes = new Map<number, bigint>();
  for (let i = 0; i < images.length; i++) {
    try {
      const blob = await getThumbBlob(images[i].id);
      const h = blob && (await dHash(blob));
      if (h !== undefined) hashes.set(images[i].id, h);
    } catch {
      /* skip */
    }
    if (i % 5 === 0) set({ similar: { scanning: true, progress: (i + 1) / images.length, groups: [], scanned: false } });
  }
  const byId = lib().byId;
  const groups = groupSimilar(hashes).filter((g) => new Set(g.map((id) => byId.get(id)?.hash)).size > 1);
  set({ similar: { scanning: false, progress: 1, groups, scanned: true } });
}

// ---------------------------------------------------------------------------
// navigation & UI helpers
// ---------------------------------------------------------------------------

export function routeToHash(r: Route): string {
  switch (r.name) {
    case "kind":
      return `#/kind/${r.kind}`;
    case "folder":
      return `#/folder/${encodeURIComponent(r.path)}`;
    case "tag":
      return `#/tag/${encodeURIComponent(r.tag)}`;
    case "source":
      return `#/source/${encodeURIComponent(r.source)}`;
    case "search":
      return `#/search/${encodeURIComponent(r.q)}`;
    case "saved":
      return `#/saved/${r.id}`;
    case "cleanup":
      return r.focus ? `#/cleanup/${r.focus}` : "#/cleanup";
    default:
      return `#/${r.name}`;
  }
}

export function hashToRoute(hash: string): Route {
  const [, name = "home", arg = ""] = hash.replace(/^#/, "").split("/");
  const value = decodeURIComponent(arg);
  switch (name) {
    case "kind":
      return { name: "kind", kind: (value || "images") as Kind };
    case "folder":
      return { name: "folder", path: value };
    case "tag":
      return value ? { name: "tag", tag: value } : { name: "home" };
    case "source":
      return value ? { name: "source", source: value } : { name: "sources" };
    case "search":
      return value ? { name: "search", q: value } : { name: "home" };
    case "saved":
      return value ? { name: "saved", id: value } : { name: "home" };
    case "cleanup":
      return { name: "cleanup", focus: (value || undefined) as CleanupKind | undefined };
    case "recents":
    case "large":
    case "screenshots":
    case "duplicates":
    case "sources":
    case "favourites":
    case "trash":
      return { name };
    default:
      return { name: "home" };
  }
}

export function navigate(route: Route, opts: { replace?: boolean } = {}) {
  const prev = get().route;
  const stayInSearch = prev.name === "search" && route.name === "search";
  set({
    route,
    selection: [],
    selecting: false,
    focused: undefined,
    sidebarOpen: false,
    menu: undefined,
    recentOpen: false,
    query: route.name === "search" ? route.q : "",
    filters: stayInSearch ? get().filters : DEFAULT_FILTERS,
  });
  const hash = routeToHash(route);
  if (location.hash !== hash) {
    if (opts.replace || stayInSearch) history.replaceState(null, "", hash);
    else history.pushState(null, "", hash);
  }
  document.querySelector(".main-scroll")?.scrollTo({ top: 0 });
}

window.addEventListener("popstate", () => {
  const route = hashToRoute(location.hash);
  set({ route, selection: [], query: route.name === "search" ? route.q : "", filters: DEFAULT_FILTERS });
  document.querySelector(".main-scroll")?.scrollTo({ top: 0 });
});

export function search(q: string) {
  const trimmed = q.trim();
  if (trimmed) navigate({ name: "search", q: trimmed });
  else if (get().route.name === "search") navigate({ name: "home" });
}

export function select(id: number, mods: { meta?: boolean; shift?: boolean }, ordered: number[]) {
  const { selection, focused, selecting } = get();
  let next: number[];
  if (mods.shift && focused !== undefined) {
    const a = ordered.indexOf(focused);
    const b = ordered.indexOf(id);
    if (a < 0 || b < 0) next = [id];
    else next = [...new Set([...selection, ...ordered.slice(Math.min(a, b), Math.max(a, b) + 1)])];
  } else if (mods.meta || selecting) {
    next = selection.includes(id) ? selection.filter((x) => x !== id) : [...selection, id];
  } else {
    next = [id];
  }
  set({ selection: next, focused: id });
}

/** Where a song was started from, shown as "Playing from …". */
function playContext(): string {
  const r = get().route;
  switch (r.name) {
    case "kind":
      return r.kind === "music" ? "Music" : "Library";
    case "folder":
      return folderLabel(baseName(r.path));
    case "tag":
      return `#${r.tag}`;
    case "search":
      return `“${r.q}”`;
    case "source":
      return r.source;
    case "recents":
      return "Recents";
    case "favourites":
      return "Favourites";
    default:
      return "TelePC";
  }
}

export function openPreview(ids: number[], id: number) {
  const index = Math.max(0, ids.indexOf(id));
  const f = lib().byId.get(id);
  if (f?.kind === "music") {
    set({ preview: undefined, focused: id, menu: undefined });
    playQueue(ids, id, playContext());
    return;
  }
  set({ preview: { ids, index }, focused: id, menu: undefined });
  markOpened(id);
}

export function toast(text: string, action?: Toast["action"], tone?: Toast["tone"]) {
  const id = uid();
  set({ toasts: [...get().toasts.slice(-2), { id, text, action, tone }] });
  setTimeout(() => set({ toasts: get().toasts.filter((t) => t.id !== id) }), action ? 6500 : 3800);
}

export function openDialog(dialog: Dialog) {
  set({ dialog, menu: undefined });
}

export function closeDialog() {
  set({ dialog: undefined });
}

export function promptNewFolder(parent?: string) {
  const base = parent ?? currentFolder() ?? "";
  openDialog({
    type: "prompt",
    title: "New folder",
    message: base ? `Inside ${base}` : "At the top level of your TelePC",
    placeholder: "Folder name — anything you like",
    confirm: "Create",
    onSubmit: (v) => {
      createFolder(joinPath(base, cleanName(v)), { open: false });
      if (base) toggleExpanded(base, true);
    },
  });
}

export function promptRenameFolder(path: string) {
  openDialog({ type: "prompt", title: "Rename folder", initial: baseName(path), confirm: "Rename", onSubmit: (v) => renameFolder(path, v) });
}

export function promptRename(id: number) {
  const f = lib().byId.get(id);
  if (!f) return;
  openDialog({ type: "prompt", title: "Rename", initial: f.name, confirm: "Rename", onSubmit: (v) => renameFile(id, v) });
}

export async function readTextNow(id: number): Promise<void> {
  const f = lib().byId.get(id);
  if (!f) return;
  try {
    const blob = await getFileBlob(id);
    const text = f.ext === "pdf" ? await extractPdfText(blob) : await recognizeText(blob);
    setFileText(id, text);
    toast(text ? "Text recognised" : `No text found in ${f.name}`);
  } catch (e) {
    toast(`Couldn't read text: ${errText(e)}`, undefined, "error");
  }
}

export function showInTelePC(id: number) {
  const f = lib().byId.get(id);
  if (!f) return;
  navigate(f.trashedAt ? { name: "trash" } : { name: "folder", path: f.folder });
  set({ selection: [id], focused: id, inspector: true, quick: false, preview: undefined });
}
