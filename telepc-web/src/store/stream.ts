import { tg } from "../telegram/client";
import { CHUNK } from "../telegram/download";
import { locate } from "../lib/pieces";
import { safeMime } from "../lib/safeMime";
import { cachedBlob, missingText, remoteFile, setChunkSource } from "./actions";
import { get, selectLibrary } from "./store";

/**
 * Streaming for video and audio, so playback starts after the first megabyte
 * instead of after the whole file.
 *
 * A service worker (public/telepc-sw.js) answers the media element's HTTP range
 * requests for /__telepc/stream/<channel>/<id>/<name>. It can't talk to Telegram
 * itself, so it asks this page for the bytes. The page fetches them in 1 MB
 * chunks, keeps recent chunks in memory and fetches a few ahead of the playhead.
 */

const BASE = import.meta.env.BASE_URL;
const BUDGET = 128 * 1024 * 1024; // chunks kept in memory
const AHEAD = 3; // chunks fetched ahead of what the player asked for

const cache = new Map<string, Uint8Array>(); // `${id}:${index}`, least recently used first
const pending = new Map<string, Promise<Uint8Array>>();
let cached = 0;
let ready = false;

function remember(key: string, data: Uint8Array) {
  cache.set(key, data);
  cached += data.byteLength;
  for (const [k, v] of cache) {
    if (cached <= BUDGET) break;
    cache.delete(k);
    cached -= v.byteLength;
  }
}

function peek(id: number, index: number): Uint8Array | undefined {
  const key = `${id}:${index}`;
  const hit = cache.get(key);
  if (hit) {
    cache.delete(key);
    cache.set(key, hit);
  }
  return hit;
}

export function getChunk(id: number, index: number): Promise<Uint8Array> {
  const hit = peek(id, index);
  if (hit) return Promise.resolve(hit);
  const key = `${id}:${index}`;
  let p = pending.get(key);
  if (!p) {
    p = (async () => {
      const rf = await remoteFile(id);
      const data = await rf.chunk(tg(), index);
      remember(key, data);
      return data;
    })().finally(() => pending.delete(key));
    pending.set(key, p);
  }
  return p;
}

/** `raw`: `id` is one message (a single piece), not a library record that may be several. */
export async function readRange(id: number, start: number, end?: number, raw = false): Promise<{ data: Uint8Array; size: number; mime: string }> {
  const rec = raw ? undefined : selectLibrary(get()).byId.get(id);
  if (rec?.missing) throw new Error(missingText(rec));
  if (rec?.pieces) {
    // A file in pieces: answer from whichever piece holds `start`, never past that piece's end.
    const spot = locate(rec.pieces, start);
    if (!spot) return { data: new Uint8Array(0), size: rec.size, mime: rec.mime };
    const pieceEnd = start - spot.inner + spot.size - 1;
    const inner = await readRange(spot.id, spot.inner, Math.min(end ?? rec.size - 1, pieceEnd) - (start - spot.inner), true);
    return { data: inner.data, size: rec.size, mime: rec.mime };
  }
  const rf = await remoteFile(id);
  const size = rf.size;
  const mime = rec?.mime || rf.loc.mime;
  if (start >= size) return { data: new Uint8Array(0), size, mime };
  const last = Math.min(size - 1, end ?? size - 1);

  const full = cachedBlob(id);
  if (full) {
    const stop = Math.min(last + 1, start + 4 * CHUNK);
    return { data: new Uint8Array(await full.blob.slice(start, stop).arrayBuffer()), size, mime };
  }

  const index = Math.floor(start / CHUNK);
  const chunk = await getChunk(id, index);
  for (let k = 1; k <= AHEAD && index + k < rf.chunks; k++) void getChunk(id, index + k).catch(() => undefined);
  const from = start - index * CHUNK;
  const to = Math.min(chunk.byteLength, last - index * CHUNK + 1);
  return { data: chunk.slice(from, to), size, mime };
}

/**
 * The start of an audio file, long enough to hold its ID3 tag (title, artist,
 * cover art), without downloading the song.
 */
export async function audioHead(id: number): Promise<Blob> {
  const full = cachedBlob(id);
  if (full) return full.blob;
  const first = await getChunk(id, 0);
  const parts: Uint8Array[] = [first];
  if (first[0] === 0x49 && first[1] === 0x44 && first[2] === 0x33) {
    const tagSize = 10 + (((first[6] & 0x7f) << 21) | ((first[7] & 0x7f) << 14) | ((first[8] & 0x7f) << 7) | (first[9] & 0x7f));
    const need = Math.min(Math.ceil(tagSize / CHUNK), 16);
    for (let i = 1; i < need; i++) parts.push(await getChunk(id, i));
  }
  return new Blob(parts as BlobPart[]);
}

/** Warm up the first chunks so the next song starts instantly. */
export function prefetchStart(id: number) {
  void getChunk(id, 0).catch(() => undefined);
}

/** A URL a <video>/<audio> element can play while it downloads, or undefined if streaming isn't available. */
export function streamUrl(id: number): string | undefined {
  const full = cachedBlob(id);
  if (full) return full.url;
  const ch = get().channel;
  const f = selectLibrary(get()).byId.get(id);
  if (!ready || !navigator.serviceWorker?.controller || !ch || !f) return undefined;
  return `${BASE}__telepc/stream/${ch.id}/${id}/${encodeURIComponent(f.name)}`;
}

export function canStream(): boolean {
  return ready && !!navigator.serviceWorker?.controller;
}

interface RangeRequest {
  type: "telepc-range";
  channel: string;
  id: number;
  start: number;
  end?: number;
}

export function initStreaming() {
  setChunkSource((id) => (index) => peek(id, index));
  if (!("serviceWorker" in navigator) || !window.isSecureContext) return;
  navigator.serviceWorker.addEventListener("message", (ev: MessageEvent) => {
    const req = ev.data as RangeRequest | undefined;
    const port = ev.ports[0];
    if (req?.type !== "telepc-range" || !port) return;
    if (req.channel !== get().channel?.id) {
      port.postMessage({ ok: false, error: "This file belongs to another TelePC account" });
      return;
    }
    readRange(req.id, req.start, req.end).then(
      (r) => {
        const buf = r.data.buffer.byteLength === r.data.byteLength ? r.data.buffer : r.data.slice().buffer;
        port.postMessage({ ok: true, size: r.size, mime: safeMime(r.mime), data: buf }, [buf as ArrayBuffer]);
      },
      (e: unknown) => port.postMessage({ ok: false, error: e instanceof Error ? e.message : String(e) }),
    );
  });
  navigator.serviceWorker.startMessages();
  navigator.serviceWorker
    .register(`${BASE}telepc-sw.js`, { scope: BASE })
    .then(() => navigator.serviceWorker.ready)
    .then(() => {
      ready = true;
    })
    .catch(() => {
      /* no streaming: files download in full before playing, as before */
    });
}
