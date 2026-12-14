import type { FileMeta } from "./meta";
import type { PieceInfo } from "./pieces";

export type Kind = "images" | "videos" | "music" | "documents" | "archives" | "apps" | "other";

export type SourceKind = "web" | "telegram" | "app" | "device";

export interface Source {
  /** Display name, e.g. "ChatGPT", "X", "Design team chat". */
  name: string;
  kind: SourceKind;
  domain?: string;
  url?: string;
}

/** Facts read from the Telegram message itself. Never edited after upload. */
export interface BaseRecord {
  id: number; // Telegram message id inside the storage channel
  name: string;
  folder: string; // virtual path, "Downloads" or "Documents/Taxes"
  size: number;
  mime: string;
  createdAt: number; // original file time (ms)
  modified?: number; // the file's own modified time when it was uploaded (ms), to skip it when uploaded again
  addedAt: number; // when it reached Telegram (ms)
  source?: Source;
  hash?: string; // "sha256:<hex>" or "doc:<telegram document id>"
  screenshot?: boolean;
  width?: number;
  height?: number;
  duration?: number;
  thumb: boolean; // Telegram holds a thumbnail for it
  note?: string; // caption text written by a person in Telegram
  audio?: { title?: string; artist?: string }; // song tags Telegram knows about
  inbox?: boolean; // arrived without a folder (bot "Decide later", or posted straight into the channel)
  meta?: FileMeta; // date taken, camera, album, pages… from the caption (see lib/meta.ts)
  takenAt?: number; // when a photo or video was taken (ms), from its metadata
  piece?: PieceInfo; // one piece of a file too large for one message (see lib/pieces.ts)
  /** Set by the library on a file stored in pieces: its messages in order. Never stored. */
  pieces?: { id: number; size: number }[];
  /** Set by the library when some of a file's pieces aren't in the channel (an upload that didn't finish). */
  missing?: number;
  strip?: string; // Telegram's tiny inline preview (base64), shown blurred while the real thumbnail loads
}

/** Mutable, per-file state kept in the synced sidecar. */
export interface FileOverride {
  f?: string; // folder
  n?: string; // name
  o?: number; // opened at
  t?: number | null; // trashed at
  fav?: boolean;
  x?: string; // recognised / extracted text ("" = looked, found none)
  mx?: FileMeta | null; // metadata read later, for files uploaded without it (null = looked, none found)
  u: number; // last change, for merging between devices
}

export interface FileRecord extends BaseRecord {
  ext: string;
  kind: Kind;
  openedAt?: number;
  trashedAt?: number;
  fav: boolean;
  text?: string;
  textChecked: boolean;
  inbox: boolean; // still waiting to be filed into a folder
}

export interface SavedSearch {
  id: string;
  name: string;
  query: string;
  createdAt: number;
  deleted?: boolean;
  u: number;
}

export interface CleanupRules {
  fileScreenshots: boolean; // move screenshots into Screenshots/<yyyy-mm>
  trashOldInstallers: boolean;
  trashForgottenDownloads: boolean;
  emptyTrashAfter30: boolean;
}

export interface SyncedSettings {
  readText: boolean;
  rules: CleanupRules;
  bot?: string; // username of the Telegram bot connected to the channel
  u: number;
}

export type FolderColor = "lavender" | "blue" | "peach" | "mint" | "butter" | "pink" | "gray";

/** Per-folder properties, keyed by folder path. */
export interface FolderMeta {
  color?: FolderColor;
  tags?: string[];
  deleted?: boolean;
  u: number;
}

export interface Sidecar {
  v: 1;
  updatedAt: number;
  files: Record<string, FileOverride>;
  folders: Record<string, number>; // path → created at (negative = removed)
  fmeta?: Record<string, FolderMeta>;
  saved: Record<string, SavedSearch>;
  settings: SyncedSettings;
  paths?: string[]; // every folder, for the Telegram bot's folder picker (derived; never merged)
}

export interface Filters {
  from: string; // "" = anywhere, otherwise a top-level folder
  kind: Kind | "screenshots" | "";
  date: "" | "today" | "week" | "month" | "year" | "older";
  size: "" | "small" | "medium" | "large" | "huge";
  sort: "modified" | "added" | "name" | "size" | "kind";
}

export type Route =
  | { name: "home" }
  | { name: "recents" }
  | { name: "kind"; kind: Kind }
  | { name: "large" }
  | { name: "screenshots" }
  | { name: "duplicates" }
  | { name: "cleanup"; focus?: CleanupKind }
  | { name: "sources" }
  | { name: "source"; source: string }
  | { name: "folder"; path: string } // "" = top level
  | { name: "tag"; tag: string }
  | { name: "favourites" }
  | { name: "trash" }
  | { name: "search"; q: string }
  | { name: "saved"; id: string };

export type CleanupKind = "duplicates" | "downloads" | "screenshots" | "installers" | "videos";
