import { safeMime } from "./safeMime";

/**
 * Minimal ID3v2 (2.2 / 2.3 / 2.4) reader: title, artist, album and the
 * embedded cover picture. Reads only the tag at the start of the file.
 */
export interface AudioTags {
  title?: string;
  artist?: string;
  album?: string;
  picture?: Blob;
}

const latin1 = new TextDecoder("windows-1252");
const utf8 = new TextDecoder("utf-8");
const utf16le = new TextDecoder("utf-16le");
const utf16be = new TextDecoder("utf-16be");

function decode(bytes: Uint8Array, enc: number): string {
  let text: string;
  if (enc === 1) {
    if (bytes[0] === 0xfe && bytes[1] === 0xff) text = utf16be.decode(bytes.subarray(2));
    else if (bytes[0] === 0xff && bytes[1] === 0xfe) text = utf16le.decode(bytes.subarray(2));
    else text = utf16le.decode(bytes);
  } else if (enc === 2) text = utf16be.decode(bytes);
  else if (enc === 3) text = utf8.decode(bytes);
  else text = latin1.decode(bytes);
  // v2.4 can hold several values separated by NUL; keep the first.
  return text.split("\u0000")[0].trim();
}

const ascii = (b: Uint8Array, at: number, len: number) => String.fromCharCode(...b.subarray(at, at + len));
const syncsafe = (b: Uint8Array, at: number) => ((b[at] & 0x7f) << 21) | ((b[at + 1] & 0x7f) << 14) | ((b[at + 2] & 0x7f) << 7) | (b[at + 3] & 0x7f);
const u32 = (b: Uint8Array, at: number) => ((b[at] << 24) | (b[at + 1] << 16) | (b[at + 2] << 8) | b[at + 3]) >>> 0;

/** Undo ID3 "unsynchronisation" (0xFF 0x00 → 0xFF). */
function resync(b: Uint8Array): Uint8Array {
  const out = new Uint8Array(b.length);
  let n = 0;
  for (let i = 0; i < b.length; i++) {
    out[n++] = b[i];
    if (b[i] === 0xff && b[i + 1] === 0x00) i++;
  }
  return out.subarray(0, n);
}

function picture(data: Uint8Array, v22: boolean): { blob: Blob; type: number } | undefined {
  const enc = data[0];
  let p: number;
  let mime: string;
  if (v22) {
    const fmt = ascii(data, 1, 3).toUpperCase();
    mime = fmt === "PNG" ? "image/png" : "image/jpeg";
    p = 4;
  } else {
    const end = data.indexOf(0, 1);
    if (end < 0) return undefined;
    mime = ascii(data, 1, end - 1).toLowerCase() || "image/jpeg";
    p = end + 1;
  }
  const type = data[p++];
  if (enc === 1 || enc === 2) {
    while (p + 1 < data.length && !(data[p] === 0 && data[p + 1] === 0)) p += 2;
    p += 2;
  } else {
    while (p < data.length && data[p] !== 0) p++;
    p++;
  }
  if (p >= data.length) return undefined;
  if (!mime.includes("/")) mime = `image/${mime}`;
  mime = mime.replace("image/jpg", "image/jpeg");
  // The tag names the picture's type itself: only ever let it be an image (safeMime.ts).
  const safe = safeMime(mime);
  return { blob: new Blob([data.slice(p)], { type: safe.startsWith("image/") ? safe : "application/octet-stream" }), type };
}

export async function readTags(file: Blob): Promise<AudioTags> {
  try {
    const head = new Uint8Array(await file.slice(0, 10).arrayBuffer());
    if (ascii(head, 0, 3) !== "ID3") return {};
    const ver = head[3];
    const flags = head[5];
    const size = syncsafe(head, 6);
    if (ver < 2 || ver > 4 || size <= 0 || size > 30_000_000) return {};
    let buf: Uint8Array = new Uint8Array(await file.slice(10, 10 + size).arrayBuffer());
    if (flags & 0x80 && ver < 4) buf = resync(buf);
    let off = 0;
    if (flags & 0x40 && ver >= 3) off = ver === 4 ? syncsafe(buf, 0) : u32(buf, 0) + 4;

    const tags: AudioTags = {};
    let coverType = -1;
    while (off < buf.length) {
      const v22 = ver === 2;
      const hdr = v22 ? 6 : 10;
      if (off + hdr > buf.length) break;
      const id = ascii(buf, off, v22 ? 3 : 4);
      if (!/^[A-Z0-9]{3,4}$/.test(id)) break; // padding
      const fsize = v22 ? (buf[off + 3] << 16) | (buf[off + 4] << 8) | buf[off + 5] : ver === 4 ? syncsafe(buf, off + 4) : u32(buf, off + 4);
      if (fsize <= 0 || off + hdr + fsize > buf.length) break;
      let data: Uint8Array = buf.subarray(off + hdr, off + hdr + fsize);
      if (ver === 4 && buf[off + 9] & 0x02) data = resync(data); // per-frame unsync
      off += hdr + fsize;
      switch (id) {
        case "TIT2":
        case "TT2":
          tags.title ||= decode(data.subarray(1), data[0]) || undefined;
          break;
        case "TPE1":
        case "TP1":
          tags.artist ||= decode(data.subarray(1), data[0]) || undefined;
          break;
        case "TALB":
        case "TAL":
          tags.album ||= decode(data.subarray(1), data[0]) || undefined;
          break;
        case "APIC":
        case "PIC": {
          const pic = picture(data, v22);
          // Prefer the front cover (type 3); otherwise keep the first picture.
          if (pic && (coverType < 0 || (pic.type === 3 && coverType !== 3))) {
            tags.picture = pic.blob;
            coverType = pic.type;
          }
          break;
        }
      }
    }
    return tags;
  } catch {
    return {};
  }
}
