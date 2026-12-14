/*
 * TelePC's streaming service worker. It answers range requests for
 * /__telepc/stream/<channel>/<id>/<name> by asking the TelePC page (which is signed
 * in to Telegram) for those bytes. Everything else goes to the network as usual.
 * See src/store/stream.ts.
 */

const PREFIX = new URL("__telepc/stream/", self.registration.scope).pathname;
const TIMEOUT = 90_000;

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
  if (!client || !id) return new Response("Open TelePC to play this file", { status: 503 });

  const range = event.request.headers.get("range");
  const match = range && /^bytes=(\d+)-(\d*)$/.exec(range.trim());
  try {
    if (match) {
      const start = Number(match[1]);
      const end = match[2] ? Number(match[2]) : undefined;
      const r = await ask(client, { channel, id, start, end });
      if (start >= r.size) {
        return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${r.size}` } });
      }
      const len = r.data.byteLength;
      return new Response(r.data, {
        status: 206,
        headers: {
          "Content-Type": r.mime,
          "Content-Length": String(len),
          "Content-Range": `bytes ${start}-${start + len - 1}/${r.size}`,
          "Accept-Ranges": "bytes",
          "Cache-Control": "no-store",
        },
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
    const headers = { "Content-Type": first.mime, "Content-Length": String(first.size), "Accept-Ranges": "bytes", "Cache-Control": "no-store" };
    // ?download=1: hand it to the browser's download manager, for browsers without a save dialog.
    if (url.searchParams.has("download")) {
      const name = decodeURIComponent(url.pathname.split("/").pop() || "file");
      headers["Content-Disposition"] = `attachment; filename*=UTF-8''${encodeURIComponent(name)}`;
    }
    return new Response(body, { status: 200, headers });
  } catch (err) {
    return new Response(String((err && err.message) || err), { status: 502 });
  }
}
