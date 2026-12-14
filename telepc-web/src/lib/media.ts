import { createSHA256 } from "hash-wasm";
import { readTags } from "./id3";
import { extOf, isTextLike, kindOf } from "./kinds";
import { compact, embeddedPreview, readExif, readVideoDate, sniffType, type FileMeta } from "./meta";

/**
 * Work done in the browser before a file goes to Telegram: content hash (for
 * duplicates), a small JPEG thumbnail, dimensions/duration, and any text we can
 * pull out cheaply (PDF text layer, plain-text files). OCR runs later.
 */

export interface Prepared {
  hash: string;
  thumb?: Blob;
  width?: number;
  height?: number;
  duration?: number;
  text?: string;
  /** Song tags, for Telegram's audio attribute. */
  title?: string;
  artist?: string;
  /** Date taken, camera, album, pages…: goes in the caption (see lib/meta.ts). */
  meta?: FileMeta;
  /** The type the file's bytes say it is, when the browser didn't know or got it wrong. */
  mime?: string;
}

const THUMB_MAX = 320;
const TEXT_LIMIT = 6000;

export async function sha256(file: Blob, onProgress?: (p: number) => void, signal?: AbortSignal): Promise<string> {
  const hasher = await createSHA256();
  hasher.init();
  const reader = file.stream().getReader();
  let done = 0;
  for (;;) {
    if (signal?.aborted) throw new DOMException("Cancelled", "AbortError");
    const { value, done: end } = await reader.read();
    if (end) break;
    hasher.update(value);
    done += value.byteLength;
    onProgress?.(file.size ? done / file.size : 1);
  }
  return `sha256:${hasher.digest("hex")}`;
}

function canvasToJpeg(canvas: HTMLCanvasElement, maxBytes = 190_000): Promise<Blob | undefined> {
  return new Promise((resolve) => {
    const attempt = (q: number) =>
      canvas.toBlob(
        (blob) => {
          if (!blob) return resolve(undefined);
          if (blob.size > maxBytes && q > 0.4) attempt(q - 0.15);
          else resolve(blob);
        },
        "image/jpeg",
        q,
      );
    attempt(0.84);
  });
}

function drawScaled(source: CanvasImageSource, w: number, h: number): HTMLCanvasElement {
  const scale = Math.min(1, THUMB_MAX / Math.max(w, h));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(w * scale));
  canvas.height = Math.max(1, Math.round(h * scale));
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
  return canvas;
}

async function imageInfo(file: Blob): Promise<Partial<Prepared>> {
  const bmp = await createImageBitmap(file, { imageOrientation: "from-image" });
  try {
    return { width: bmp.width, height: bmp.height, thumb: await canvasToJpeg(drawScaled(bmp, bmp.width, bmp.height)) };
  } finally {
    bmp.close();
  }
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return Promise.race([p, new Promise<T>((_, rej) => setTimeout(() => rej(new Error("timeout")), ms))]);
}

async function videoInfo(file: Blob): Promise<Partial<Prepared>> {
  const url = URL.createObjectURL(file);
  const video = document.createElement("video");
  video.muted = true;
  video.preload = "auto";
  video.playsInline = true;
  video.src = url;
  try {
    await withTimeout(new Promise<void>((res, rej) => {
      video.onloadeddata = () => res();
      video.onerror = () => rej(new Error("video"));
    }), 10_000);
    const duration = Number.isFinite(video.duration) ? video.duration : undefined;
    video.currentTime = Math.min(1, (duration ?? 2) * 0.1);
    await withTimeout(new Promise<void>((res) => (video.onseeked = () => res())), 6_000);
    const thumb = await canvasToJpeg(drawScaled(video, video.videoWidth, video.videoHeight));
    return { width: video.videoWidth, height: video.videoHeight, duration, thumb };
  } finally {
    URL.revokeObjectURL(url);
    video.removeAttribute("src");
  }
}

async function audioInfo(file: Blob): Promise<Partial<Prepared>> {
  const url = URL.createObjectURL(file);
  const audio = document.createElement("audio");
  audio.preload = "metadata";
  audio.src = url;
  try {
    await withTimeout(new Promise<void>((res, rej) => {
      audio.onloadedmetadata = () => res();
      audio.onerror = () => rej(new Error("audio"));
    }), 8_000);
    return { duration: Number.isFinite(audio.duration) ? audio.duration : undefined };
  } finally {
    URL.revokeObjectURL(url);
  }
}

let pdfjsPromise: Promise<typeof import("pdfjs-dist")> | null = null;
export function loadPdfjs() {
  pdfjsPromise ??= Promise.all([import("pdfjs-dist"), import("pdfjs-dist/build/pdf.worker.min.mjs?url")]).then(([lib, worker]) => {
    lib.GlobalWorkerOptions.workerSrc = worker.default;
    return lib;
  });
  return pdfjsPromise;
}

async function pdfInfo(file: Blob): Promise<Partial<Prepared>> {
  const pdfjs = await loadPdfjs();
  const task = pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) });
  const doc = await task.promise;
  try {
    const page = await doc.getPage(1);
    const base = page.getViewport({ scale: 1 });
    const viewport = page.getViewport({ scale: THUMB_MAX / Math.max(base.width, base.height) });
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(viewport.width);
    canvas.height = Math.round(viewport.height);
    const ctx = canvas.getContext("2d")!;
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvasContext: ctx, canvas, viewport }).promise;
    const thumb = await canvasToJpeg(canvas);
    const info = (await doc.getMetadata().catch(() => null))?.info as { Title?: unknown; Author?: unknown } | undefined;
    const meta = compact({
      pg: doc.numPages,
      ti: typeof info?.Title === "string" ? info.Title.trim().slice(0, 80) || undefined : undefined,
      au: typeof info?.Author === "string" ? info.Author.trim().slice(0, 60) || undefined : undefined,
    });
    let text = "";
    for (let i = 1; i <= Math.min(doc.numPages, 15) && text.length < TEXT_LIMIT; i++) {
      const p = i === 1 ? page : await doc.getPage(i);
      const content = await p.getTextContent();
      text += content.items.map((it) => ("str" in it ? it.str : "")).join(" ") + "\n";
    }
    return { width: Math.round(base.width), height: Math.round(base.height), thumb, meta, text: text.replace(/\s+/g, " ").trim().slice(0, TEXT_LIMIT) };
  } finally {
    void task.destroy();
  }
}

/** Title/artist and the embedded cover, which becomes the thumbnail. */
async function musicTags(file: Blob): Promise<Partial<Prepared>> {
  const tags = await readTags(file);
  let thumb: Blob | undefined;
  if (tags.picture) {
    try {
      thumb = (await imageInfo(tags.picture)).thumb;
    } catch {
      /* unreadable cover */
    }
  }
  return { title: tags.title, artist: tags.artist, thumb, meta: compact({ al: tags.album?.slice(0, 80) }) };
}

/**
 * A photo: its pixels for the thumbnail and size, and its EXIF for the rest. When the browser
 * can't decode it (HEIC outside Safari, camera RAW), the preview embedded in the file stands in.
 */
async function photoInfo(file: Blob): Promise<Partial<Prepared>> {
  const exif = await readExif(file);
  let info: Partial<Prepared> = {};
  if (file.size < 120e6) info = await imageInfo(file).catch(() => ({}));
  if (!info.thumb) {
    const embedded = await embeddedPreview(file);
    if (embedded) info = { ...(await imageInfo(embedded).catch(() => ({}))), width: undefined, height: undefined };
  }
  return { ...info, width: info.width ?? exif.width, height: info.height ?? exif.height, meta: exif.meta };
}

/** Everything but the hash, which the caller works out first (sha256) so a duplicate is caught before this work. */
export async function prepareFile(file: File, hash: string): Promise<Prepared> {
  // Trust the bytes over the name: a photo saved without an extension, or a PDF called .bin.
  const sniffed = await sniffType(file);
  const mime = sniffed && (!file.type || file.type === "application/octet-stream" || kindOf(file.name, file.type) === "other") ? sniffed.mime : undefined;
  const kind = kindOf(file.name, mime ?? file.type);
  let extra: Partial<Prepared> = {};
  try {
    if (kind === "images" && extOf(file.name) !== "svg") extra = await photoInfo(file);
    else if (kind === "videos") {
      const [info, t] = await Promise.all([videoInfo(file).catch(() => ({})), readVideoDate(file)]);
      extra = { ...info, meta: compact({ t }) };
    } else if (kind === "music") extra = { ...(await audioInfo(file).catch(() => ({}))), ...(await musicTags(file)) };
    else if ((extOf(file.name) === "pdf" || mime === "application/pdf") && file.size < 150e6) extra = await pdfInfo(file);
    else if (isTextLike(file.name, file.type) && file.size < 5e6) {
      extra = { text: (await file.slice(0, 200_000).text()).replace(/\s+/g, " ").slice(0, TEXT_LIMIT) };
    }
  } catch {
    // Unsupported codec, HEIC in a browser without support, broken PDF… the
    // file still uploads, just without a preview.
  }
  return { hash, mime, ...extra };
}

/** Text layer of a PDF that arrived without one recorded (forwarded, or added from another device). */
export async function extractPdfText(file: Blob): Promise<string> {
  const pdfjs = await loadPdfjs();
  const task = pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) });
  const doc = await task.promise;
  try {
    let text = "";
    for (let i = 1; i <= Math.min(doc.numPages, 15) && text.length < TEXT_LIMIT; i++) {
      const content = await (await doc.getPage(i)).getTextContent();
      text += content.items.map((it) => ("str" in it ? it.str : "")).join(" ") + "\n";
    }
    return text.replace(/\s+/g, " ").trim().slice(0, TEXT_LIMIT);
  } finally {
    void task.destroy();
  }
}
