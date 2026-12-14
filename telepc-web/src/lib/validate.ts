import { FOLDER_COLORS } from "./folders";
import type { FileMeta } from "./meta";
import type { FileOverride, FolderMeta, SavedSearch, Sidecar, SyncedSettings } from "./types";

/**
 * The library state file and file captions come from your Telegram channel, so they are checked
 * before use rather than trusted: wrong types, absurd sizes and stray fields are dropped one record
 * at a time, and a file that isn't a state file at all is ignored without touching what's already
 * here (Tele-Photo audit, finding S6).
 */

/** Bigger than any real library's state; anything past this isn't downloaded. */
export const MAX_SIDECAR_BYTES = 32 * 1024 * 1024;

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);
const fin = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const str = (v: unknown, max: number): string | undefined => (typeof v === "string" && v.length <= max ? v : undefined);
const bool = (v: unknown): boolean | undefined => (typeof v === "boolean" ? v : undefined);
const MAX_PATH = 1000;

export function cleanMeta(v: unknown): FileMeta | undefined {
  if (!isObj(v)) return undefined;
  const m: FileMeta = {
    t: typeof v.t === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(v.t) ? v.t : undefined,
    mk: str(v.mk, 80),
    md: str(v.md, 120),
    ln: str(v.ln, 120),
    iso: fin(v.iso) ? v.iso : undefined,
    fn: fin(v.fn) ? v.fn : undefined,
    ex: fin(v.ex) && v.ex > 0 ? v.ex : undefined,
    fl: fin(v.fl) ? v.fl : undefined,
    gp:
      Array.isArray(v.gp) && v.gp.length === 2 && fin(v.gp[0]) && fin(v.gp[1]) && Math.abs(v.gp[0]) <= 90 && Math.abs(v.gp[1]) <= 180
        ? [v.gp[0], v.gp[1]]
        : undefined,
    al: str(v.al, 160),
    pg: fin(v.pg) && v.pg > 0 ? Math.round(v.pg) : undefined,
    ti: str(v.ti, 160),
    au: str(v.au, 120),
  };
  const out = Object.fromEntries(Object.entries(m).filter(([, x]) => x !== undefined)) as FileMeta;
  return Object.keys(out).length ? out : undefined;
}

function cleanOverride(v: unknown): FileOverride | undefined {
  if (!isObj(v) || !fin(v.u)) return undefined;
  const o: FileOverride = { u: v.u };
  const f = str(v.f, MAX_PATH);
  if (f !== undefined) o.f = f;
  const n = str(v.n, 500);
  if (n) o.n = n;
  if (fin(v.o)) o.o = v.o;
  if (v.t === null || fin(v.t)) o.t = v.t;
  const fav = bool(v.fav);
  if (fav !== undefined) o.fav = fav;
  if (typeof v.x === "string") o.x = v.x.slice(0, 20_000);
  if (v.mx === null) o.mx = null;
  else if (isObj(v.mx)) o.mx = cleanMeta(v.mx) ?? null;
  return o;
}

function cleanFolderMeta(v: unknown): FolderMeta | undefined {
  if (!isObj(v) || !fin(v.u)) return undefined;
  const m: FolderMeta = { u: v.u };
  if (typeof v.color === "string" && (FOLDER_COLORS as string[]).includes(v.color)) m.color = v.color as FolderMeta["color"];
  if (Array.isArray(v.tags)) m.tags = v.tags.filter((t): t is string => typeof t === "string" && t.length <= 60).slice(0, 50);
  if (v.deleted === true) m.deleted = true;
  return m;
}

function cleanSaved(v: unknown): SavedSearch | undefined {
  if (!isObj(v) || !fin(v.u) || !fin(v.createdAt)) return undefined;
  const id = str(v.id, 100);
  const name = str(v.name, 200);
  const query = str(v.query, 1000);
  if (!id || name === undefined || query === undefined) return undefined;
  return { id, name, query, createdAt: v.createdAt, u: v.u, deleted: v.deleted === true ? true : undefined };
}

function cleanSettings(v: unknown): SyncedSettings | undefined {
  if (!isObj(v) || !fin(v.u)) return undefined;
  const rules = isObj(v.rules) ? v.rules : {};
  return {
    u: v.u,
    readText: bool(v.readText) ?? true,
    rules: {
      fileScreenshots: rules.fileScreenshots === true,
      trashOldInstallers: rules.trashOldInstallers === true,
      trashForgottenDownloads: rules.trashForgottenDownloads === true,
      emptyTrashAfter30: rules.emptyTrashAfter30 === true,
    },
    bot: typeof v.bot === "string" && /^[A-Za-z0-9_]{5,32}$/.test(v.bot) ? v.bot : undefined,
  };
}

function cleanMap<T>(v: unknown, clean: (x: unknown) => T | undefined, key: (k: string) => boolean, limit = 200_000): Record<string, T> {
  const out: Record<string, T> = {};
  if (!isObj(v)) return out;
  let n = 0;
  for (const [k, x] of Object.entries(v)) {
    if (n++ >= limit) break;
    if (!key(k)) continue;
    const c = clean(x);
    if (c !== undefined) out[k] = c;
  }
  return out;
}

/** A checked copy of a state file, or undefined if it isn't one. */
export function cleanSidecar(raw: unknown): Sidecar | undefined {
  if (!isObj(raw) || raw.v !== 1) return undefined;
  const path = (k: string) => k.length > 0 && k.length <= MAX_PATH;
  return {
    v: 1,
    updatedAt: fin(raw.updatedAt) ? raw.updatedAt : 0,
    files: cleanMap(raw.files, cleanOverride, (k) => /^\d{1,12}$/.test(k)),
    folders: cleanMap(raw.folders, (x) => (fin(x) ? x : undefined), path),
    fmeta: cleanMap(raw.fmeta, cleanFolderMeta, path),
    saved: cleanMap(raw.saved, cleanSaved, (k) => k.length <= 100),
    settings: cleanSettings(raw.settings) ?? { readText: true, rules: { fileScreenshots: false, trashOldInstallers: false, trashForgottenDownloads: false, emptyTrashAfter30: false }, u: 0 },
  };
}
