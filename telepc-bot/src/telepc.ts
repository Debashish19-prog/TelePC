/**
 * The parts of TelePC's storage format the bot needs. Keep in step with
 * telepc-web/src/telegram/storage.ts (captions) and telepc-web/src/lib/types.ts (sidecar).
 */

const CAPTION_TAG = "#telepc ";

// TelePC used to be called Homy: the website may still post its state file
// under the old names until it reloads, so both are recognised.
const SIDECAR_NAMES = ["telepc-state.json", "homy-state.json"];
const CAPTION_TAGS = [CAPTION_TAG, "#homy "];

export function isSidecarName(name: string | undefined): boolean {
  return !!name && SIDECAR_NAMES.includes(name);
}

export interface CaptionMeta {
  v: 1;
  f?: string; // folder path, "" = Home
  m?: number; // original time (ms)
  s?: { n: string; k: "telegram" };
  t?: string; // the caption you wrote in Telegram
  in?: 1; // waiting in the Inbox for you to file it
}

export function encodeCaption(meta: CaptionMeta): string {
  const head = meta.in ? "📥 Inbox" : `📁 ${meta.f || "Home"}`;
  let text = `${head}\n${CAPTION_TAG}${JSON.stringify(meta)}`;
  if (text.length > 1024 && meta.t) {
    const room = Math.max(0, meta.t.length - (text.length - 1024) - 2);
    text = `${head}\n${CAPTION_TAG}${JSON.stringify({ ...meta, t: `${meta.t.slice(0, room)}…` })}`;
  }
  if (text.length > 1024) {
    const { t: _t, s: _s, ...rest } = meta;
    text = `${head}\n${CAPTION_TAG}${JSON.stringify(rest)}`;
  }
  return text;
}

export function isSidecarCaption(caption: string | undefined): boolean {
  const tag = CAPTION_TAGS.find((t) => caption?.includes(t));
  if (!caption || !tag) return false;
  try {
    return (JSON.parse(caption.slice(caption.indexOf(tag) + tag.length)) as { k?: string }).k === "state";
  } catch {
    return false;
  }
}

// ---- folders ----------------------------------------------------------------

export function parentOf(path: string): string {
  const i = path.lastIndexOf("/");
  return i < 0 ? "" : path.slice(0, i);
}

export function baseName(path: string): string {
  return path ? path.slice(path.lastIndexOf("/") + 1) : "Home";
}

export function joinPath(parent: string, name: string): string {
  return parent ? `${parent}/${name}` : name;
}

/** "Work › Invoices", or "Home". */
export function crumbs(path: string): string {
  return path ? path.split("/").join(" › ") : "Home";
}

export function cleanName(name: string): string {
  return name.replace(/[/\\]/g, "-").replace(/\s+/g, " ").trim().slice(0, 80);
}

interface SidecarLike {
  paths?: unknown;
  folders?: Record<string, number>;
  files?: Record<string, { f?: string; t?: number | null }>;
}

/** Every folder in the library, from the website's synced state file. */
export function folderPaths(sidecar: SidecarLike): string[] {
  const exists = new Set<string>();
  const add = (p: string) => {
    while (p && !exists.has(p)) {
      exists.add(p);
      p = parentOf(p);
    }
  };
  if (Array.isArray(sidecar.paths)) {
    for (const p of sidecar.paths) if (typeof p === "string") add(p);
  } else {
    // Older websites don't write `paths`: rebuild the tree from what the file holds.
    for (const [p, at] of Object.entries(sidecar.folders ?? {})) if (at > 0) add(p);
    for (const o of Object.values(sidecar.files ?? {})) if (o.f && !o.t) add(o.f);
  }
  return [...exists];
}

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

export function childrenOf(paths: string[], parent: string): string[] {
  return paths.filter((p) => parentOf(p) === parent).sort((a, b) => collator.compare(baseName(a), baseName(b)));
}
