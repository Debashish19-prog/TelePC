/**
 * Files come from Telegram, and the type a file claims (its MIME type) was chosen by whoever first
 * uploaded it, not checked by anyone. A blob: URL, and anything the streaming service worker
 * answers, belongs to this site. A file opened from one with a type like text/html or image/svg+xml
 * would run as TelePC and could read the Telegram login. So before the browser sees a file, its
 * type is reduced to one the browser can only play or draw, never run; anything else becomes a
 * plain download.
 *
 * public/telepc-sw.js has its own copy of this check (it can't import app code): keep them in step.
 */

const DOWNLOAD = "application/octet-stream";

export function safeMime(mime: string | undefined): string {
  const m = (mime ?? "").split(";")[0].trim().toLowerCase();
  // Any XML type (SVG, XHTML, anything "+xml") can carry script, even under image/ or video/.
  if (!/^[a-z0-9.+-]+\/[a-z0-9.+-]+$/.test(m) || /xml|html|script/.test(m)) return DOWNLOAD;
  if (m.startsWith("image/") || m.startsWith("video/") || m.startsWith("audio/")) return m;
  if (m === "application/pdf" || m === "application/ogg" || m === "text/plain") return m;
  return DOWNLOAD;
}

/** A real PDF has "%PDF-" in its first 1 KB. Anything else named .pdf isn't shown as one. */
export async function looksLikePdf(blob: Blob): Promise<boolean> {
  const head = new Uint8Array(await blob.slice(0, 1024).arrayBuffer());
  return String.fromCharCode(...head).includes("%PDF-");
}
