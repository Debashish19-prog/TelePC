import exifr from "exifr";

/**
 * What a file says about itself, read in the browser before upload and stored in the file's
 * caption, so every device sees it and nothing is lost if the local cache is. Adapted from
 * Tele-Photo (web/src/engine/media.ts): EXIF for photos, the movie header for videos, plus song
 * tags and PDF properties for the other kinds of file TelePC keeps.
 *
 * Keys are short because a Telegram caption holds only 1024 characters.
 */
export interface FileMeta {
  t?: string; // when it was taken or recorded: the local wall-clock time, "2024-07-01T18:22:10"
  mk?: string; // camera make
  md?: string; // camera model
  ln?: string; // lens
  iso?: number;
  fn?: number; // f-number
  ex?: number; // exposure time, seconds
  fl?: number; // focal length, mm
  gp?: [number, number]; // latitude, longitude
  al?: string; // album (songs)
  pg?: number; // pages (PDF)
  ti?: string; // document title
  au?: string; // document author
}

/** Cameras put EXIF, and their embedded preview, near the start of a file. */
const EXIF_SEARCH_BYTES = 32 * 1024 * 1024;
/** Seconds between the MP4 epoch of 1904 and the Unix one. */
const MP4_EPOCH_OFFSET = 2_082_844_800;
/** No real file has more boxes than this before its metadata, so this only ever stops a damaged one. */
const MP4_MAX_BOXES = 256;

const text = (v: unknown, max = 80): string | undefined => {
  if (typeof v !== "string") return undefined;
  const trimmed = v.replace(/\0/g, "").replace(/\s+/g, " ").trim();
  return trimmed ? trimmed.slice(0, max) : undefined;
};
const num = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
const round = (v: number | undefined, digits: number) => (v === undefined ? undefined : Number(v.toFixed(digits)));

/** EXIF dates have no zone and mean the local time at the camera, so they are kept exactly as written. */
export function parseExifDate(v: unknown): string | undefined {
  if (typeof v !== "string") return undefined;
  const m = /^(\d{4})[:-](\d{2})[:-](\d{2})[ T](\d{2}):(\d{2}):(\d{2})/.exec(v.trim());
  if (!m) return undefined;
  const [, y, mo, d, h, mi, s] = m;
  if (Number(y) < 1800 || mo === "00" || d === "00") return undefined;
  return `${y}-${mo}-${d}T${h}:${mi}:${s}`;
}

/** A wall-clock time as this device's milliseconds, or undefined if it isn't one. */
export function takenMs(t: string | undefined): number | undefined {
  if (!t) return undefined;
  const ms = new Date(t).getTime(); // no zone in the string, so it's read as local time
  return Number.isFinite(ms) ? ms : undefined;
}

/** Drops empty fields, so the caption stays short. */
export function compact(meta: FileMeta): FileMeta | undefined {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(meta)) if (v !== undefined && v !== null && v !== "") out[k] = v;
  return Object.keys(out).length ? (out as FileMeta) : undefined;
}

/** Date taken, camera, lens, exposure and location, from a photo's EXIF. Width and height too. */
export async function readExif(file: Blob): Promise<{ meta?: FileMeta; width?: number; height?: number }> {
  try {
    const t = await exifr.parse(new Uint8Array(await file.slice(0, EXIF_SEARCH_BYTES).arrayBuffer()), {
      tiff: true, exif: true, gps: true, ifd1: false, interop: false, xmp: false, icc: false,
      iptc: false, jfif: false, ihdr: false, reviveValues: false, translateValues: false, mergeOutput: true,
    });
    if (!t) return {};
    const lat = num(t.latitude);
    const lon = num(t.longitude);
    return {
      meta: compact({
        t: parseExifDate(t.DateTimeOriginal) ?? parseExifDate(t.CreateDate) ?? parseExifDate(t.DateTime) ?? parseExifDate(t.ModifyDate),
        mk: text(t.Make, 40),
        md: text(t.Model, 60),
        ln: text(t.LensModel, 60),
        iso: num(t.ISO),
        fn: round(num(t.FNumber), 1),
        ex: num(t.ExposureTime),
        fl: round(num(t.FocalLength), 1),
        // Five decimals is about a metre, which is all a phone's GPS manages anyway.
        gp: lat !== undefined && lon !== undefined && (lat !== 0 || lon !== 0) ? [round(lat, 5)!, round(lon, 5)!] : undefined,
      }),
      width: num(t.ExifImageWidth) ?? num(t.ImageWidth),
      height: num(t.ExifImageHeight) ?? num(t.ImageHeight),
    };
  } catch {
    return {};
  }
}

/**
 * The preview JPEG a camera or phone embeds in its files. It is how HEIC and RAW photos get a
 * thumbnail without a full decoder. (Tele-Photo also decodes HEIC with libheif, but its security
 * audit found that decoder version vulnerable, so TelePC doesn't ship it.)
 */
export async function embeddedPreview(file: Blob): Promise<Blob | undefined> {
  try {
    const head = new Uint8Array(await file.slice(0, EXIF_SEARCH_BYTES).arrayBuffer());
    const jpeg = await exifr.thumbnail(head);
    return jpeg ? new Blob([jpeg as BlobPart], { type: "image/jpeg" }) : undefined;
  } catch {
    return undefined;
  }
}

/** Somewhere bytes can be read from: a local file, or one still in Telegram (read a little at a time). */
export interface ByteSource {
  size: number;
  read(start: number, end: number): Promise<Uint8Array>;
}

export function blobSource(file: Blob): ByteSource {
  return { size: file.size, read: async (start, end) => new Uint8Array(await file.slice(start, end).arrayBuffer()) };
}

const view = (bytes: Uint8Array) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

/** Walks a run of MP4 boxes looking for one type, reading only their headers, as a box can be gigabytes long. */
async function findMp4Box(file: ByteSource, type: string, from: number, to: number): Promise<{ start: number; end: number } | null> {
  let at = from;
  for (let seen = 0; seen < MP4_MAX_BOXES && at + 8 <= to; seen++) {
    const bytes = await file.read(at, at + 16);
    if (bytes.byteLength < 8) return null;
    const header = view(bytes);
    const name = String.fromCharCode(header.getUint8(4), header.getUint8(5), header.getUint8(6), header.getUint8(7));
    const short = header.getUint32(0);
    const wide = short === 1;
    if (wide && bytes.byteLength < 16) return null;
    const size = wide ? Number(header.getBigUint64(8)) : short === 0 ? to - at : short;
    const start = at + (wide ? 16 : 8);
    if (size < start - at) return null;
    if (name === type) return { start, end: at + size };
    at += size;
  }
  return null;
}

/**
 * When an MP4 or MOV was recorded, from its movie header: the nearest thing a video has to a
 * photo's EXIF date. It is stored as UTC, unlike EXIF, so this converts it to the local wall clock.
 */
export async function readVideoDate(input: Blob | ByteSource): Promise<string | undefined> {
  try {
    const file = input instanceof Blob ? blobSource(input) : input;
    const moov = await findMp4Box(file, "moov", 0, file.size);
    const mvhd = moov && (await findMp4Box(file, "mvhd", moov.start, moov.end));
    if (!mvhd) return undefined;
    const bytes = await file.read(mvhd.start, mvhd.start + 12);
    if (bytes.byteLength < 12) return undefined;
    const header = view(bytes);
    const seconds = header.getUint8(0) === 1 ? Number(header.getBigUint64(4)) : header.getUint32(4);
    const unix = seconds - MP4_EPOCH_OFFSET;
    // Devices with no clock set write zero, or a date from long before they were made.
    if (unix < Date.UTC(1990, 0, 1) / 1000 || unix * 1000 > Date.now() + 86_400_000) return undefined;
    const date = new Date(unix * 1000);
    return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 19);
  } catch {
    return undefined;
  }
}

/** A file's real type, from its first bytes rather than its name, which can say anything. */
export async function sniffType(file: Blob): Promise<{ mime: string; ext: string } | undefined> {
  try {
    const { fileTypeFromBlob } = await import("file-type");
    const type = await fileTypeFromBlob(file);
    return type ? { mime: type.mime, ext: type.ext } : undefined;
  } catch {
    return undefined;
  }
}

// ---- showing it -----------------------------------------------------------------

/** "Apple iPhone 15 Pro", without the make twice when the model already starts with it. */
export function cameraName(m: FileMeta): string | undefined {
  if (!m.mk && !m.md) return undefined;
  if (m.mk && m.md && m.md.toLowerCase().startsWith(m.mk.toLowerCase().split(" ")[0])) return m.md;
  return [m.mk, m.md].filter(Boolean).join(" ");
}

/** "ƒ/1.8 · 1/120 s · ISO 100 · 26 mm" */
export function exposureLine(m: FileMeta): string | undefined {
  const parts: string[] = [];
  if (m.fn) parts.push(`ƒ/${m.fn}`);
  if (m.ex) parts.push(m.ex >= 1 ? `${m.ex} s` : `1/${Math.round(1 / m.ex)} s`);
  if (m.iso) parts.push(`ISO ${m.iso}`);
  if (m.fl) parts.push(`${m.fl} mm`);
  return parts.length ? parts.join(" · ") : undefined;
}

/** Words search should find a file by: its camera, lens, album, title and author. */
export function metaWords(m: FileMeta | undefined): string {
  if (!m) return "";
  return [m.mk, m.md, m.ln, m.al, m.ti, m.au].filter(Boolean).join(" ");
}
