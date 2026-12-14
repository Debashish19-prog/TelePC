import { create } from "zustand";
import { baseName, defaultColor, parentOf } from "../lib/folders";
import { extOf, kindOf } from "../lib/kinds";
import { DEFAULT_FILTERS } from "../lib/search";
import { takenMs } from "../lib/meta";
import type {
  BaseRecord, CleanupKind, FileOverride, FileRecord, Filters, FolderColor, FolderMeta, Route, SavedSearch, SyncedSettings,
} from "../lib/types";
import type { StorageChannel } from "../telegram/storage";

export type Phase = "boot" | "setup" | "login" | "ready" | "error";

export interface UploadTask {
  id: string;
  name: string;
  size: number;
  folder: string;
  status: "queued" | "preparing" | "uploading" | "done" | "skipped" | "error" | "cancelled";
  progress: number;
  error?: string;
  file?: File;
  url?: string;
  controller?: AbortController;
}

export interface Toast {
  id: string;
  text: string;
  tone?: "error" | "success";
  action?: { label: string; run: () => void };
}

export type Dialog =
  | { type: "prompt"; title: string; message?: string; placeholder?: string; initial?: string; confirm: string; onSubmit: (value: string) => void }
  | { type: "confirm"; title: string; message: string; confirm: string; danger?: boolean; onConfirm: () => void }
  | { type: "move"; ids: number[]; folder?: string } // files, or a whole folder
  | { type: "folder"; path: string; focus?: "tags" } // folder settings: name, colour, tags
  | { type: "link" };

export interface CleanupStep {
  kind: CleanupKind;
  title: string;
  bytes: number;
  count: number;
  progress: number;
  state: "waiting" | "moving" | "done";
}

export interface ThemePrefs {
  style: "playful" | "minimal";
  mode: "system" | "light" | "dark";
}

export const DEFAULT_SETTINGS: SyncedSettings = {
  readText: true,
  rules: { fileScreenshots: false, trashOldInstallers: false, trashForgottenDownloads: false, emptyTrashAfter30: false },
  u: 0,
};


function loadTheme(): ThemePrefs {
  try {
    const t = JSON.parse(localStorage.getItem("telepc.theme") ?? "null") as ThemePrefs | null;
    if (t?.style && t.mode) return t;
  } catch {
    /* default */
  }
  return { style: "playful", mode: "system" };
}

function loadView(): "grid" | "list" {
  try {
    return localStorage.getItem("telepc.view") === "list" ? "list" : "grid";
  } catch {
    return "grid";
  }
}

export interface AppState {
  phase: Phase;
  bootError?: string;
  online: boolean; // connected to Telegram
  me?: { name: string; username?: string; phone?: string };
  channel?: StorageChannel;

  base: Record<number, BaseRecord>;
  ov: Record<string, FileOverride>;
  folders: Record<string, number>;
  fmeta: Record<string, FolderMeta>;
  saved: Record<string, SavedSearch>;
  settings: SyncedSettings;
  dupKeep: Record<string, number>;

  syncing: boolean;
  syncCount: number;
  syncedAt?: number;
  syncError?: string;
  textIndex: { running: boolean; done: number; total: number; current?: string };
  similar: { scanning: boolean; progress: number; groups: number[][]; scanned: boolean };

  route: Route;
  query: string;
  filters: Filters;
  viewMode: "grid" | "list";
  inspector: boolean;
  sidebarOpen: boolean; // mobile drawer
  sidebarCollapsed: boolean;
  selection: number[];
  selecting: boolean;
  focused?: number;
  preview?: { ids: number[]; index: number };
  quick: boolean;
  settingsOpen: boolean;
  recentOpen: boolean;
  cleanupRun?: { steps: CleanupStep[]; finished: boolean; freed: number };
  uploads: UploadTask[];
  uploadsCollapsed: boolean;
  toasts: Toast[];
  dialog?: Dialog;
  menu?: { x: number; y: number; ids: number[] };
  theme: ThemePrefs;
  dragging: boolean;
  downloading: Record<number, number>; // id → progress 0..1
  expanded: string[]; // open folders in the sidebar tree
  privacy?: { public: boolean; others: string[] }; // set when the channel isn't private to you alone
}

export const useStore = create<AppState>()(() => ({
  phase: "boot",
  online: false,
  base: {},
  ov: {},
  folders: {},
  fmeta: {},
  saved: {},
  settings: DEFAULT_SETTINGS,
  dupKeep: {},
  syncing: false,
  syncCount: 0,
  textIndex: { running: false, done: 0, total: 0 },
  similar: { scanning: false, progress: 0, groups: [], scanned: false },
  route: { name: "home" },
  query: "",
  filters: DEFAULT_FILTERS,
  viewMode: loadView(),
  inspector: false,
  sidebarOpen: false,
  sidebarCollapsed: false,
  selection: [],
  selecting: false,
  quick: false,
  settingsOpen: false,
  recentOpen: false,
  uploads: [],
  uploadsCollapsed: false,
  toasts: [],
  theme: loadTheme(),
  dragging: false,
  downloading: {},
  expanded: [],
}));

export const get = useStore.getState;
export const set = useStore.setState;

// ---- the merged library -----------------------------------------------------

export interface FolderNode {
  path: string;
  name: string;
  parent: string;
  children: string[]; // sub-folder paths
  files: number; // files directly inside
  total: number; // files inside, including sub-folders
  bytes: number; // bytes inside, including sub-folders
  recent: FileRecord[]; // a few files inside, for the avatar stack
  color: FolderColor;
  tags: string[];
  createdAt: number;
}

export interface Library {
  all: FileRecord[];
  live: FileRecord[]; // not in the Trash
  trash: FileRecord[];
  inbox: FileRecord[]; // waiting to be filed, newest first
  byId: Map<number, FileRecord>;
  folders: Map<string, FolderNode>; // every folder except the top level
  roots: string[]; // folders at the top level
  rootFiles: FileRecord[]; // files at the top level
  folderPaths: string[]; // every folder, sorted
  tags: Map<string, { name: string; folders: string[] }>; // lower-cased tag → folders
  /** Tags on a folder and on the folders around it. */
  tagsFor: (path: string) => string[];
  /** Kept for older call sites: the top-level folders. */
  topFolders: string[];
  sources: string[];
}

function merge(b: BaseRecord, o: FileOverride | undefined): FileRecord {
  const name = o?.n ?? b.name;
  // Metadata read after upload (files the bot saved, or older uploads) fills in what the caption lacks.
  const late = !b.meta && o?.mx ? o.mx : undefined;
  const lateTaken = late ? takenMs(late.t) : undefined;
  return {
    ...b,
    meta: b.meta ?? late,
    takenAt: b.takenAt ?? lateTaken,
    createdAt: b.takenAt ?? lateTaken ?? b.createdAt,
    name,
    folder: o?.f ?? b.folder,
    ext: extOf(name),
    kind: kindOf(name, b.mime),
    openedAt: o?.o,
    trashedAt: o?.t ?? undefined,
    fav: !!o?.fav,
    text: o?.x || undefined,
    textChecked: o?.x !== undefined,
    inbox: !!b.inbox && o?.f === undefined, // filing it (even into Home) sets a folder
  };
}

/**
 * Files over 1.95 GB are stored as several messages (lib/pieces.ts). They appear as one record,
 * under the first piece's id, with the whole file's size and the list of its pieces.
 */
function joinPieces(records: BaseRecord[]): BaseRecord[] {
  const out: BaseRecord[] = [];
  const groups = new Map<string, BaseRecord[]>();
  for (const r of records) {
    if (!r.piece) out.push(r);
    else groups.set(r.piece.g, [...(groups.get(r.piece.g) ?? []), r]);
  }
  for (const parts of groups.values()) {
    const byIndex = new Map<number, BaseRecord>();
    for (const r of [...parts].sort((a, b) => a.id - b.id)) if (!byIndex.has(r.piece!.i)) byIndex.set(r.piece!.i, r);
    const ordered = [...byIndex.values()].sort((a, b) => a.piece!.i - b.piece!.i);
    const first = ordered[0];
    const info = first.piece!;
    const missing = info.n - ordered.length;
    out.push({
      ...first,
      size: info.z,
      mime: info.mt,
      pieces: ordered.map((r) => ({ id: r.id, size: r.size })),
      missing: missing > 0 ? missing : undefined,
      // Only the first piece carries the thumbnail.
      thumb: ordered[0].piece!.i === 1 ? first.thumb : false,
    });
  }
  return out;
}

type MemoKey = Pick<AppState, "base" | "ov" | "folders" | "fmeta">;
let memo: { key: MemoKey; lib: Library } | null = null;
const byName = (a: string, b: string) => baseName(a).localeCompare(baseName(b), undefined, { numeric: true, sensitivity: "base" });

export function selectLibrary(s: AppState): Library {
  if (memo && memo.key.base === s.base && memo.key.ov === s.ov && memo.key.folders === s.folders && memo.key.fmeta === s.fmeta) return memo.lib;
  const all: FileRecord[] = [];
  const byId = new Map<number, FileRecord>();
  for (const b of joinPieces(Object.values(s.base))) {
    const f = merge(b, s.ov[String(b.id)]);
    all.push(f);
    byId.set(f.id, f);
  }
  const live = all.filter((f) => !f.trashedAt);
  const trash = all.filter((f) => f.trashedAt).sort((a, b) => (b.trashedAt ?? 0) - (a.trashedAt ?? 0));
  const inbox = live.filter((f) => f.inbox).sort((a, b) => b.addedAt - a.addedAt);

  // A folder exists if it was created, or if a file lives in it (or below it).
  const exists = new Set<string>();
  const addWithParents = (p: string) => {
    while (p && !exists.has(p)) {
      exists.add(p);
      p = parentOf(p);
    }
  };
  for (const f of live) addWithParents(f.folder);
  for (const [p, at] of Object.entries(s.folders)) if (at > 0) addWithParents(p);

  const folders = new Map<string, FolderNode>();
  for (const p of exists) {
    const meta = s.fmeta[p];
    const live_ = meta && !meta.deleted ? meta : undefined;
    folders.set(p, {
      path: p,
      name: baseName(p),
      parent: parentOf(p),
      children: [],
      files: 0,
      total: 0,
      bytes: 0,
      recent: [],
      color: live_?.color ?? defaultColor(p),
      tags: live_?.tags ?? [],
      createdAt: Math.max(0, s.folders[p] ?? 0),
    });
  }
  const roots: string[] = [];
  for (const node of folders.values()) {
    if (node.parent) folders.get(node.parent)?.children.push(node.path);
    else roots.push(node.path);
  }
  roots.sort(byName);
  for (const node of folders.values()) node.children.sort(byName);

  const rootFiles: FileRecord[] = [];
  const ordered = [...live].sort((a, b) => Number(b.thumb) - Number(a.thumb) || b.addedAt - a.addedAt);
  for (const f of ordered) {
    if (!f.folder) {
      rootFiles.push(f);
      continue;
    }
    const direct = folders.get(f.folder);
    if (direct) direct.files++;
    let p = f.folder;
    while (p) {
      const node = folders.get(p);
      if (node) {
        node.total++;
        node.bytes += f.size;
        if (node.recent.length < 3) node.recent.push(f);
      }
      p = parentOf(p);
    }
  }
  rootFiles.sort((a, b) => b.addedAt - a.addedAt);

  const tags = new Map<string, { name: string; folders: string[] }>();
  for (const node of folders.values()) {
    for (const t of node.tags) {
      const key = t.toLowerCase();
      const entry = tags.get(key) ?? { name: t, folders: [] };
      entry.folders.push(node.path);
      tags.set(key, entry);
    }
  }
  const tagsFor = (path: string): string[] => {
    const out: string[] = [];
    let p = path;
    while (p) {
      for (const t of folders.get(p)?.tags ?? []) if (!out.some((x) => x.toLowerCase() === t.toLowerCase())) out.push(t);
      p = parentOf(p);
    }
    return out;
  };

  const sources = [...new Set(live.map((f) => f.source?.name).filter((n): n is string => !!n))];
  const lib: Library = {
    all, live, trash, inbox, byId, folders, roots, rootFiles,
    folderPaths: [...exists].sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" })),
    tags, tagsFor, topFolders: roots, sources,
  };
  memo = { key: { base: s.base, ov: s.ov, folders: s.folders, fmeta: s.fmeta }, lib };
  return lib;
}

/** Sub-folders directly inside `path` ("" = top level). */
export function childFolders(_s: AppState, lib: Library, path: string): string[] {
  return path ? lib.folders.get(path)?.children ?? [] : lib.roots;
}

export function routeKey(r: Route): string {
  switch (r.name) {
    case "kind":
      return `kind:${r.kind}`;
    case "folder":
      return `folder:${r.path}`;
    case "tag":
      return `tag:${r.tag.toLowerCase()}`;
    case "source":
      return `source:${r.source}`;
    case "search":
      return "search";
    case "saved":
      return `saved:${r.id}`;
    default:
      return r.name;
  }
}
