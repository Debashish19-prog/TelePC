import type { Kind } from "./types";

const EXT: Record<Exclude<Kind, "other">, string[]> = {
  images: ["jpg", "jpeg", "png", "gif", "webp", "heic", "heif", "bmp", "tif", "tiff", "svg", "avif", "raw", "dng", "cr2", "nef", "arw", "ico", "psd"],
  videos: ["mp4", "mov", "m4v", "mkv", "webm", "avi", "wmv", "flv", "3gp", "mpg", "mpeg", "ts"],
  music: ["mp3", "m4a", "aac", "wav", "flac", "ogg", "oga", "opus", "aiff", "aif", "alac", "wma", "mid", "midi"],
  documents: [
    "pdf", "doc", "docx", "pages", "txt", "md", "markdown", "rtf", "odt", "xls", "xlsx", "csv", "tsv", "numbers", "ods",
    "ppt", "pptx", "key", "odp", "epub", "json", "xml", "html", "htm", "yaml", "yml", "log", "tex", "ics", "vcf",
  ],
  archives: ["zip", "rar", "7z", "tar", "gz", "tgz", "bz2", "xz", "zst", "lz", "lzma", "cab", "iso"],
  apps: ["dmg", "pkg", "mpkg", "app", "exe", "msi", "apk", "aab", "ipa", "deb", "rpm", "appimage", "snap", "flatpak", "xip"],
};

const BY_EXT = new Map<string, Kind>();
for (const [kind, list] of Object.entries(EXT)) for (const ext of list) BY_EXT.set(ext, kind as Kind);

export function extOf(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
}

export function kindOf(name: string, mime = ""): Kind {
  const byExt = BY_EXT.get(extOf(name));
  if (byExt) return byExt;
  if (mime.startsWith("image/")) return "images";
  if (mime.startsWith("video/")) return "videos";
  if (mime.startsWith("audio/")) return "music";
  if (mime.startsWith("text/") || mime === "application/pdf") return "documents";
  if (/zip|compressed|x-tar|x-7z|x-rar/.test(mime)) return "archives";
  return "other";
}

export const KIND_LABEL: Record<Kind, string> = {
  images: "Images",
  videos: "Videos",
  music: "Music",
  documents: "Documents",
  archives: "Archives",
  apps: "Apps",
  other: "Other",
};

export const LIBRARY_KINDS: Exclude<Kind, "other">[] = ["images", "videos", "music", "documents", "archives", "apps"];

/** Short badge label: "PDF", "PNG", "Word", … */
export function typeLabel(name: string, mime = ""): string {
  const ext = extOf(name);
  const named: Record<string, string> = {
    doc: "Word", docx: "Word", xls: "Excel", xlsx: "Excel", ppt: "PowerPoint", pptx: "PowerPoint",
    key: "Keynote", pages: "Pages", numbers: "Numbers", md: "Markdown", jpeg: "JPEG", dmg: "Disk Image",
    pkg: "Installer", app: "App", apk: "Android App",
  };
  if (named[ext]) return named[ext];
  if (ext) return ext.toUpperCase();
  if (mime) return mime.split("/")[1]?.toUpperCase() ?? "File";
  return "File";
}

/** Badge dot colour per kind. */
export const KIND_DOT: Record<Kind, string> = {
  images: "#8b7cf6",
  videos: "#4f86f7",
  music: "#f08a5d",
  documents: "#34a853",
  archives: "#e2b33c",
  apps: "#ec6a9c",
  other: "#9aa0a6",
};

const SCREENSHOT_RE = /^(screenshot|screen shot|scr-\d|screen recording|capture d.écran|bildschirmfoto|schermafbeelding|cleanshot|screenshot_|img_\d{8}_\d{6}_screenshot|snip|snapshot)/i;

export function looksLikeScreenshot(name: string): boolean {
  if (SCREENSHOT_RE.test(name)) return true;
  // GoFullPage captures: screencapture-site-2026-10-01-22_14_38.png
  return /^screencapture-/i.test(name) && kindOf(name) === "images";
}

export function isTextLike(name: string, mime = ""): boolean {
  return ["txt", "md", "markdown", "csv", "tsv", "json", "xml", "yaml", "yml", "log", "html", "htm", "ics", "vcf", "tex"].includes(extOf(name)) ||
    mime.startsWith("text/");
}

const MIME: Record<string, string> = {
  pdf: "application/pdf", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp",
  svg: "image/svg+xml", heic: "image/heic", mp4: "video/mp4", mov: "video/quicktime", webm: "video/webm", mkv: "video/x-matroska",
  mp3: "audio/mpeg", m4a: "audio/mp4", wav: "audio/wav", flac: "audio/flac", ogg: "audio/ogg", txt: "text/plain",
  md: "text/markdown", csv: "text/csv", json: "application/json", html: "text/html", zip: "application/zip",
  dmg: "application/x-apple-diskimage", doc: "application/msword",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
};

export function guessMime(name: string): string {
  return MIME[extOf(name)] ?? "application/octet-stream";
}
