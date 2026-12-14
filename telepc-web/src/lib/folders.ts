import type { FolderColor, Kind } from "./types";

/**
 * Folders are plain paths, like on Linux: "" is the top level (Home),
 * "Work" is a folder, "Work/Invoices" is a folder inside it.
 */

export const ROOT = "";

export function parentOf(path: string): string {
  const i = path.lastIndexOf("/");
  return i < 0 ? ROOT : path.slice(0, i);
}

export function baseName(path: string): string {
  return path ? path.slice(path.lastIndexOf("/") + 1) : "Home";
}

export function joinPath(parent: string, name: string): string {
  return parent ? `${parent}/${name}` : name;
}

/** True when `path` is `folder` itself or somewhere inside it. */
export function isWithin(path: string, folder: string): boolean {
  if (folder === ROOT) return true;
  return path === folder || path.startsWith(`${folder}/`);
}

export function folderLabel(path: string): string {
  return path || "Home";
}

/** A folder name: no slashes, trimmed, sensible length. */
export function cleanName(name: string): string {
  return name.replace(/[/\\]/g, "-").replace(/\s+/g, " ").trim().slice(0, 80);
}

// ---- colours ----------------------------------------------------------------

export const FOLDER_COLORS: FolderColor[] = ["lavender", "blue", "peach", "mint", "butter", "pink", "gray"];

export const COLOR_LABEL: Record<FolderColor, string> = {
  lavender: "Lavender",
  blue: "Blue",
  peach: "Peach",
  mint: "Mint",
  butter: "Butter",
  pink: "Pink",
  gray: "Gray",
};

/** Saturated tone for small glyphs (sidebar tree, swatches). */
export const COLOR_INK: Record<FolderColor, string> = {
  lavender: "#9b8cf0",
  blue: "#5aaaf2",
  peach: "#f2a07b",
  mint: "#5cc08a",
  butter: "#e2b33c",
  pink: "#ee7aa8",
  gray: "#9aa0a6",
};

export function defaultColor(path: string): FolderColor {
  let h = 0;
  for (const ch of baseName(path)) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return FOLDER_COLORS[h % 6];
}

/** The folders a new TelePC starts with. They're ordinary folders. */
export const STARTER_FOLDERS: { name: string; color: FolderColor; kind: Exclude<Kind, "other"> }[] = [
  { name: "Images", color: "lavender", kind: "images" },
  { name: "Videos", color: "blue", kind: "videos" },
  { name: "Music", color: "peach", kind: "music" },
  { name: "Documents", color: "mint", kind: "documents" },
  { name: "Archives", color: "butter", kind: "archives" },
  { name: "Apps", color: "pink", kind: "apps" },
];

// ---- tags -------------------------------------------------------------------

export function cleanTag(tag: string): string {
  return tag.replace(/^#+/, "").replace(/[,\s]+/g, " ").trim().slice(0, 32);
}

const TAG_PALETTE = ["#7c66e8", "#3d6ff0", "#e2764d", "#2f9d5a", "#c4951a", "#dc4f87", "#3aa6b9", "#8a6d3b"];

export function tagColor(tag: string): string {
  let h = 0;
  for (const ch of tag.toLowerCase()) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return TAG_PALETTE[h % TAG_PALETTE.length];
}

export function sameTag(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase();
}
