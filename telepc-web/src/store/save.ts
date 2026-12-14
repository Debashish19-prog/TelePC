import { downloadZip } from "client-zip";
import { createSHA256 } from "hash-wasm";
import { isWithin } from "../lib/folders";
import { formatBytes, plural } from "../lib/format";
import type { FileRecord } from "../lib/types";
import { tg } from "../telegram/client";
import { cachedBlob, getFileUrl, markOpened, missingText, remoteFile, toast, whenOnline } from "./actions";
import { get, selectLibrary } from "./store";
import { streamUrl } from "./stream";

/**
 * Saving files to this device, adapted from Tele-Photo (web/src/engine/download.ts):
 *
 * - Past 200 MB, the file streams from Telegram straight to disk through the browser's save
 *   dialog, never all in memory, and its SHA-256 is checked on the way: a file that doesn't match
 *   what was uploaded is abandoned rather than left damaged.
 * - Several files, or a whole folder, save as one zip. Files are already compressed, so the zip
 *   only stores them, which is fast.
 */

const STREAM_TO_DISK = 200 * 1024 * 1024;
const AHEAD = 6;

type SavePicker = (o: { suggestedName: string }) => Promise<{ createWritable(): Promise<WritableStream<Uint8Array>> }>;
const savePicker = (): SavePicker | null => (window as unknown as { showSaveFilePicker?: SavePicker }).showSaveFilePicker ?? null;

const lib = () => selectLibrary(get());

function saveBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  clickDownload(url, filename);
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

function clickDownload(url: string, filename: string) {
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
}

/** A file's bytes in order, a chunk at a time, with a few chunks fetched ahead. Pieces follow one another. */
async function* fileBytes(f: FileRecord): AsyncGenerator<Uint8Array> {
  const cached = cachedBlob(f.id);
  if (cached) {
    const reader = cached.blob.stream().getReader();
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return;
      yield value;
    }
  }
  await whenOnline();
  for (const piece of f.pieces ?? [{ id: f.id, size: f.size }]) {
    const rf = await remoteFile(piece.id);
    const ahead = new Map<number, Promise<Uint8Array>>();
    const want = (i: number) => {
      if (i < rf.chunks && !ahead.has(i)) {
        const p = rf.chunk(tg(), i);
        p.catch(() => undefined);
        ahead.set(i, p);
      }
    };
    for (let i = 0; i < rf.chunks; i++) {
      for (let k = i; k < i + AHEAD; k++) want(k);
      const chunk = await ahead.get(i)!;
      ahead.delete(i);
      yield chunk;
    }
  }
}

/** Passes bytes along while hashing them, and fails at the very end if they aren't what was uploaded. */
async function* checked(f: FileRecord, source: AsyncIterable<Uint8Array>, onBytes?: (n: number) => void): AsyncGenerator<Uint8Array> {
  const want = f.hash?.startsWith("sha256:") ? f.hash.slice(7) : undefined;
  const hasher = want ? await createSHA256() : undefined;
  hasher?.init();
  for await (const chunk of source) {
    hasher?.update(chunk);
    onBytes?.(chunk.byteLength);
    yield chunk;
  }
  if (hasher && hasher.digest("hex") !== want) {
    throw new Error(`${f.name} came back from Telegram different from what was uploaded, so it wasn't saved.`);
  }
}

function toStream(source: AsyncIterable<Uint8Array>): ReadableStream<Uint8Array> {
  const it = source[Symbol.asyncIterator]();
  return new ReadableStream({
    async pull(controller) {
      const { done, value } = await it.next();
      if (done) controller.close();
      else controller.enqueue(value);
    },
    async cancel() {
      await it.return?.(undefined);
    },
  });
}

/** Two files with one name in a zip would overwrite each other. */
function uniqueNamer() {
  const used = new Set<string>();
  return (path: string): string => {
    const dot = path.lastIndexOf(".");
    const [base, ext] = dot > path.lastIndexOf("/") + 1 ? [path.slice(0, dot), path.slice(dot)] : [path, ""];
    let name = path;
    for (let n = 1; used.has(name.toLowerCase()); n++) name = `${base} (${n})${ext}`;
    used.add(name.toLowerCase());
    return name;
  };
}

function zipOf(entries: { file: FileRecord; path: string }[], onBytes?: (n: number) => void): Response {
  const name = uniqueNamer();
  async function* items() {
    for (const { file, path } of entries) {
      yield { name: name(path), input: toStream(checked(file, fileBytes(file), onBytes)), size: file.size, lastModified: new Date(file.createdAt) };
    }
  }
  return downloadZip(items());
}

/** Shows progress in a toast that updates as bytes arrive. */
function progressToast(what: string, total: number) {
  let done = 0;
  let last = 0;
  return (n: number) => {
    done += n;
    const now = Date.now();
    if (now - last > 1500) {
      last = now;
      toast(`${what}… ${formatBytes(done)} of ${formatBytes(total)}`);
    }
  };
}

async function saveAll(entries: { file: FileRecord; path: string }[], filename: string): Promise<void> {
  const files = entries.map((e) => e.file);
  const broken = files.find((f) => f.missing);
  if (broken) {
    toast(`Can't download ${broken.name}: ${missingText(broken)}`, undefined, "error");
    return;
  }
  const single = entries.length === 1 ? files[0] : null;
  const total = files.reduce((n, f) => n + f.size, 0);
  const picker = total > STREAM_TO_DISK ? savePicker() : null;

  try {
    if (picker) {
      // Opened before anything else is awaited: browsers allow the save dialog only during a click.
      let handle;
      try {
        handle = await picker({ suggestedName: filename });
      } catch (e) {
        if (e instanceof DOMException && e.name === "AbortError") return;
        throw e;
      }
      const writable = await handle.createWritable();
      const onBytes = progressToast(`Saving ${filename}`, total);
      const body = single ? toStream(checked(single, fileBytes(single), onBytes)) : zipOf(entries, onBytes).body!;
      await body.pipeTo(writable);
      toast(`Saved ${filename} (${formatBytes(total)})`, undefined, "success");
    } else if (single && total > STREAM_TO_DISK && !cachedBlob(single.id) && streamUrl(single.id)) {
      // No save dialog in this browser: the streaming service worker hands it to the browser's own
      // download manager, a piece at a time.
      clickDownload(`${streamUrl(single.id)}?download=1`, single.name);
    } else if (single) {
      clickDownload(await getFileUrl(single.id), single.name);
    } else {
      toast(`Preparing ${filename}…`);
      saveBlob(await zipOf(entries).blob(), filename);
    }
    for (const f of files) markOpened(f.id);
  } catch (e) {
    toast(`Couldn't download: ${e instanceof Error ? e.message : String(e)}`, undefined, "error");
  }
}

/** Downloads files: one as itself, several as a zip. */
export function saveToDevice(ids: number[]): Promise<void> {
  const files = ids.map((id) => lib().byId.get(id)).filter((f): f is FileRecord => !!f);
  if (!files.length) return Promise.resolve();
  const name = files.length === 1 ? files[0].name : `TelePC-${files.length}-files.zip`;
  return saveAll(files.map((file) => ({ file, path: file.name })), name);
}

/** Downloads a whole folder, sub-folders included, as one zip. */
export function downloadFolder(path: string): Promise<void> {
  const files = lib().live.filter((f) => isWithin(f.folder, path) && !f.missing);
  if (!files.length) {
    toast("This folder is empty");
    return Promise.resolve();
  }
  const base = path ? path.slice(path.lastIndexOf("/") + 1) : "TelePC";
  const prefix = path ? `${path}/` : "";
  toast(`Downloading ${plural(files.length, "file")} from ${base}`);
  return saveAll(
    files.map((file) => ({ file, path: `${file.folder.startsWith(prefix) ? file.folder.slice(prefix.length) : ""}/${file.name}`.replace(/^\//, "") })),
    `${base}.zip`,
  );
}
