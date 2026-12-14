/*
 * TelePC's streaming service worker. It answers range requests for
 * /__telepc/stream/<channel>/<id>/<name> by asking the TelePC page (which is signed
 * in to Telegram) for those bytes. Everything else goes to the network as usual.
 * See src/store/stream.ts.
 *
 * These answers are on TelePC's own address, and the bytes and their claimed type come from files
 * in Telegram that anyone may have made. So an answer must never become a page that runs as TelePC:
 * - the type is reduced to one the browser only plays or draws (safeMime);
 * - a file opened as a page, not as a <video>/<audio> source, is always downloaded instead;
 * - every answer carries a sandboxing CSP and nosniff, in case a browser renders it anyway.
 */

const PREFIX = new URL("__telepc/stream/", self.registration.scope).pathname;
const TIMEOUT = 90_000;
const DOWNLOAD = "application/octet-stream";
const PAGE_DESTINATIONS = ["document", "iframe", "frame", "object", "embed"];
const GUARD = {
  "Content-Security-Policy": "default-src 'none'; sandbox",
  "X-Content-Type-Options": "nosniff",
  "Cache-Control": "no-store",
};

/** The same check as src/lib/safeMime.ts (a service worker can't import app code): keep them in step. */
function safeMime(mime) {
  const m = String(mime || "").split(";")[0].trim().toLowerCase();
  if (!/^[a-z0-9.+-]+\/[a-z0-9.+-]+$/.test(m) || /xml|html|script/.test(m)) return DOWNLOAD;
  if (m.startsWith("image/") || m.startsWith("video/") || m.startsWith("audio/")) return m;
  if (m === "application/pdf" || m === "application/ogg" || m === "text/plain") return m;
  return DOWNLOAD;
}

function fileName(url) {
  try {
    return decodeURIComponent(url.pathname.split("/").pop() || "") || "file";
  } catch {
    return "file";
  }
}

/** Headers for a file's bytes: a safe type, the guard, and "download it" unless a player asked. */
function fileHeaders(event, url, mime, extra) {
  const headers = { ...GUARD, "Content-Type": safeMime(mime), "Accept-Ranges": "bytes", ...extra };
  if (url.searchParams.has("download") || PAGE_DESTINATIONS.includes(event.request.destination)) {
    headers["Content-Disposition"] = `attachment; filename*=UTF-8''${encodeURIComponent(fileName(url))}`;
  }
  return headers;
}

function textResponse(text, status, extra) {
  return new Response(text, { status, headers: { ...GUARD, "Content-Type": "text/plain; charset=utf-8", ...extra } });
}

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin || !url.pathname.startsWith(PREFIX)) return;
  event.respondWith(stream(event, url));
});

async function pickClient(event) {
  if (event.clientId) {
    const c = await self.clients.get(event.clientId);
    if (c) return c;
  }
  const all = await self.clients.matchAll({ type: "window" });
  return all.find((c) => c.focused) || all.find((c) => c.visibilityState === "visible") || all[0];
}

function ask(client, msg) {
  return new Promise((resolve, reject) => {
    const channel = new MessageChannel();
    const timer = setTimeout(() => reject(new Error("TelePC didn't answer in time")), TIMEOUT);
    channel.port1.onmessage = (ev) => {
      clearTimeout(timer);
      if (ev.data && ev.data.ok) resolve(ev.data);
      else reject(new Error((ev.data && ev.data.error) || "Streaming failed"));
    };
    client.postMessage({ type: "telepc-range", ...msg }, [channel.port2]);
  });
}

async function stream(event, url) {
  const [channel, idText] = url.pathname.slice(PREFIX.length).split("/");
  const id = Number(idText);
  const client = await pickClient(event);
  if (!client || !id) return textResponse("Open TelePC to play this file", 503);

  const range = event.request.headers.get("range");
  const match = range && /^bytes=(\d+)-(\d*)$/.exec(range.trim());
  try {
    if (match) {
      const start = Number(match[1]);
      const end = match[2] ? Number(match[2]) : undefined;
      const r = await ask(client, { channel, id, start, end });
      if (start >= r.size) {
        return textResponse("", 416, { "Content-Range": `bytes */${r.size}` });
      }
      const len = r.data.byteLength;
      return new Response(r.data, {
        status: 206,
        headers: fileHeaders(event, url, r.mime, {
          "Content-Length": String(len),
          "Content-Range": `bytes ${start}-${start + len - 1}/${r.size}`,
        }),
      });
    }

    // No Range header: send the whole file, piece by piece.
    const first = await ask(client, { channel, id, start: 0 });
    let offset = first.data.byteLength;
    const body = new ReadableStream({
      start(controller) {
        controller.enqueue(new Uint8Array(first.data));
        if (offset >= first.size) controller.close();
      },
      async pull(controller) {
        const r = await ask(client, { channel, id, start: offset });
        if (!r.data.byteLength) return controller.close();
        controller.enqueue(new Uint8Array(r.data));
        offset += r.data.byteLength;
        if (offset >= r.size) controller.close();
      },
    });
    // ?download=1 (browsers without a save dialog) hands it to the browser's download manager.
    return new Response(body, { status: 200, headers: fileHeaders(event, url, first.mime, { "Content-Length": String(first.size) }) });
  } catch (err) {
    return textResponse(String((err && err.message) || err), 502);
  }
}
