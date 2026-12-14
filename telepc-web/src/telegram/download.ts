import bigInt from "big-integer";
import { Api, type TelegramClient } from "telegram";
import { safeMime } from "../lib/safeMime";

/**
 * Fast downloads. GramJS's own downloader asks for one 128 KB piece at a time
 * and waits for each before asking for the next, so a download crawls at one
 * round-trip per piece. Here the file is split into 1 MB chunks (the largest
 * Telegram allows) and several are requested at once from the data centre
 * that stores the file. A chunk can also be fetched on its own, which is what
 * video and audio streaming use.
 */

export const CHUNK = 1024 * 1024;
const SMALL = 64 * 1024;
const WORKERS = 6;

export interface FileLoc {
  location: Api.TypeInputFileLocation;
  dcId: number;
  size: number;
  mime: string;
}

/** Where a message's file lives, or undefined if it holds no file. */
export function fileLoc(msg: Api.Message): FileLoc | undefined {
  const media = msg.media;
  if (media instanceof Api.MessageMediaDocument && media.document instanceof Api.Document) {
    const d = media.document;
    return {
      location: new Api.InputDocumentFileLocation({ id: d.id, accessHash: d.accessHash, fileReference: d.fileReference, thumbSize: "" }),
      dcId: d.dcId,
      size: d.size.toJSNumber(),
      mime: d.mimeType || "application/octet-stream",
    };
  }
  if (media instanceof Api.MessageMediaPhoto && media.photo instanceof Api.Photo) {
    const p = media.photo;
    let best: { type: string; size: number; w: number } | undefined;
    for (const s of p.sizes) {
      const cand =
        s instanceof Api.PhotoSize
          ? { type: s.type, size: s.size, w: s.w }
          : s instanceof Api.PhotoSizeProgressive
            ? { type: s.type, size: s.sizes[s.sizes.length - 1] ?? 0, w: s.w }
            : undefined;
      if (cand && cand.w > (best?.w ?? -1)) best = cand;
    }
    if (!best) return undefined;
    return {
      location: new Api.InputPhotoFileLocation({ id: p.id, accessHash: p.accessHash, fileReference: p.fileReference, thumbSize: best.type }),
      dcId: p.dcId,
      size: best.size,
      mime: "image/jpeg",
    };
  }
  return undefined;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

export const isFileRefError = (e: unknown) => /FILE_REFERENCE/i.test(errText(e));

/**
 * A file handle that heals itself: when Telegram says the file reference has
 * expired (they do after a while), `refresh` fetches the message again and every
 * waiting request retries with the new reference.
 */
export class RemoteFile {
  private refreshing?: Promise<void>;

  constructor(
    public loc: FileLoc,
    private readonly refresh: () => Promise<FileLoc>,
  ) {}

  get size(): number {
    return this.loc.size;
  }

  get chunks(): number {
    return Math.max(1, Math.ceil(this.loc.size / CHUNK));
  }

  /** Bytes of chunk `index` (the last one may be shorter than CHUNK). */
  chunk(client: TelegramClient, index: number, signal?: AbortSignal): Promise<Uint8Array> {
    return this.fetch(client, index * CHUNK, CHUNK, signal);
  }

  /** One GetFile request. `limit` must divide 1 MB and `offset` be a multiple of it. */
  private async fetch(client: TelegramClient, offset: number, limit: number, signal?: AbortSignal): Promise<Uint8Array> {
    let refreshed = false;
    for (let attempt = 0; ; attempt++) {
      if (signal?.aborted) throw new DOMException("Cancelled", "AbortError");
      const loc = this.loc;
      try {
        const res = await client.invoke(
          new Api.upload.GetFile({ location: loc.location, offset: bigInt(offset), limit, precise: false, cdnSupported: false }),
          loc.dcId,
        );
        if (!(res instanceof Api.upload.File)) throw new Error("Telegram sent this file through a CDN, which isn't supported");
        return new Uint8Array(res.bytes.buffer, res.bytes.byteOffset, res.bytes.byteLength);
      } catch (e) {
        if (isFileRefError(e) && !refreshed) {
          refreshed = true;
          if (this.loc !== loc) continue; // another request already fetched a fresh reference
          this.refreshing ??= this.refresh()
            .then((l) => void (this.loc = l))
            .finally(() => (this.refreshing = undefined));
          await this.refreshing;
          continue;
        }
        const migrate = (e as { newDc?: number }).newDc;
        if (migrate) {
          this.loc = { ...this.loc, dcId: migrate };
          continue;
        }
        const wait = (e as { seconds?: number }).seconds;
        if (attempt >= 3 && !wait) throw e;
        if (attempt >= 6) throw e;
        await sleep(wait ? wait * 1000 : 600 * (attempt + 1));
      }
    }
  }

  private small = new Map<number, Promise<Uint8Array>>();

  /**
   * Bytes `start` to `end` of the file, in small 64 KB reads, for looking at a file's headers
   * (EXIF, a video's movie header, song tags) without downloading it.
   */
  async read(client: TelegramClient, start: number, end: number): Promise<Uint8Array> {
    end = Math.min(end, this.loc.size);
    if (end <= start) return new Uint8Array(0);
    const first = Math.floor(start / SMALL);
    const last = Math.floor((end - 1) / SMALL);
    const blocks = await Promise.all(Array.from({ length: last - first + 1 }, (_, i) => this.smallBlock(client, first + i)));
    const out = new Uint8Array(end - start);
    let at = 0;
    for (let i = 0; i < blocks.length; i++) {
      const blockStart = (first + i) * SMALL;
      const from = Math.max(start, blockStart) - blockStart;
      const to = Math.min(end, blockStart + blocks[i].byteLength) - blockStart;
      if (to > from) out.set(blocks[i].subarray(from, to), at);
      at += Math.max(0, to - from);
    }
    return out.subarray(0, at);
  }

  private smallBlock(client: TelegramClient, index: number): Promise<Uint8Array> {
    let p = this.small.get(index);
    if (!p) {
      p = this.fetch(client, index * SMALL, SMALL);
      p.catch(() => this.small.delete(index));
      this.small.set(index, p);
      if (this.small.size > 64) this.small.delete(this.small.keys().next().value!);
    }
    return p;
  }

  /** The whole file, several chunks at a time. `have` can supply chunks already in memory. */
  async all(
    client: TelegramClient,
    opts: { onProgress?: (p: number) => void; signal?: AbortSignal; have?: (index: number) => Uint8Array | undefined } = {},
  ): Promise<Blob> {
    const total = this.chunks;
    const parts: Uint8Array[] = new Array(total);
    let next = 0;
    let done = 0;
    const worker = async () => {
      for (;;) {
        const i = next++;
        if (i >= total) return;
        parts[i] = opts.have?.(i) ?? (await this.chunk(client, i, opts.signal));
        done++;
        opts.onProgress?.(done / total);
      }
    };
    await Promise.all(Array.from({ length: Math.min(WORKERS, total) }, worker));
    return new Blob(parts as BlobPart[], { type: safeMime(this.loc.mime) });
  }
}
