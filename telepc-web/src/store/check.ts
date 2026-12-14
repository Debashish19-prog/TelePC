import { sha256 } from "../lib/media";
import { formatBytes } from "../lib/format";
import { tg } from "../telegram/client";
import { fileLoc, RemoteFile } from "../telegram/download";
import * as st from "../telegram/storage";
import { whenOnline } from "./actions";
import { get } from "./store";

/**
 * "Check Telegram storage", adapted from Tele-Photo (web/src/engine/verify.ts). Sends a few freshly
 * made files to your channel the way TelePC stores real ones, downloads each back, compares their
 * SHA-256, and deletes them. It proves the round trip works with your account (which automated
 * tests can't), catches Telegram treating a file type differently, and measures your real upload
 * and download speeds while it's at it.
 */

export interface CheckLine {
  name: string;
  why: string;
  ok: boolean;
  detail: string;
}

export interface CheckResult {
  ok: boolean;
  upload?: number; // bytes a second
  download?: number;
}

function randomBytes(size: number): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(size);
  // getRandomValues refuses more than 64 KB in one call.
  for (let at = 0; at < size; at += 65536) crypto.getRandomValues(bytes.subarray(at, at + 65536));
  return bytes;
}

/** Noise, so every run makes new bytes and nothing can match an earlier upload. */
async function randomJpeg(): Promise<Blob> {
  const canvas = new OffscreenCanvas(600, 400);
  const ctx = canvas.getContext("2d")!;
  const image = ctx.createImageData(600, 400);
  image.data.set(randomBytes(image.data.length));
  for (let a = 3; a < image.data.length; a += 4) image.data[a] = 255;
  ctx.putImageData(image, 0, 0);
  return canvas.convertToBlob({ type: "image/jpeg", quality: 0.92 });
}

/** A canvas can't write a GIF: this one is a single pixel and some random comment bytes. */
function randomGif(): Blob {
  const comment = randomBytes(200);
  return new Blob(
    [
      new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 1, 0, 1, 0, 0x80, 0, 0, 0, 0, 0, 0xff, 0xff, 0xff]),
      new Uint8Array([0x21, 0xfe, comment.length]),
      comment,
      new Uint8Array([0, 0x2c, 0, 0, 0, 0, 1, 0, 1, 0, 0, 2, 2, 0x44, 1, 0, 0x3b]),
    ],
    { type: "image/gif" },
  );
}

/** Starts the way an MP4 does, which is all that decides how Telegram treats it. */
function randomMp4(): Blob {
  const brand = new Uint8Array([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x70, 0x34, 0x32, 0, 0, 0, 0, 0x6d, 0x70, 0x34, 0x32, 0x69, 0x73, 0x6f, 0x6d]);
  return new Blob([brand, randomBytes(1024 * 1024)], { type: "video/mp4" });
}

export async function checkStorage(onLine: (line: CheckLine) => void): Promise<CheckResult> {
  await whenOnline();
  const channel = get().channel;
  if (!channel) throw new Error("Not signed in");
  const client = tg();
  const samples: { name: string; why: string; blob: Blob; timed?: boolean }[] = [
    { name: "check.jpg", why: "A photo stays a byte-for-byte file, not a recompressed picture", blob: await randomJpeg() },
    { name: "check.gif", why: "A GIF isn't turned into an animation", blob: randomGif() },
    { name: "check.mp4", why: "A video isn't re-encoded", blob: randomMp4() },
    { name: "check.bin", why: "A file over 10 MB takes Telegram's big-file path", blob: new Blob([randomBytes(12 * 1024 * 1024)], { type: "application/octet-stream" }), timed: true },
  ];

  let ok = true;
  let upload: number | undefined;
  let download: number | undefined;
  for (const s of samples) {
    let sent: number | undefined;
    try {
      const want = await sha256(s.blob);
      const t0 = performance.now();
      const msg = await st.sendDocument(client, channel, {
        file: s.blob,
        name: s.name,
        mime: s.blob.type,
        caption: st.encodeCaption({ v: 1, k: "check" }),
      });
      sent = msg.id;
      const t1 = performance.now();
      const loc = fileLoc(msg);
      if (!loc) throw new Error("Telegram kept no file");
      const rf = new RemoteFile(loc, async () => {
        const [m] = await st.fetchMessages(client, channel, [msg.id]);
        const l = m && fileLoc(m);
        if (!l) throw new Error("The test file disappeared");
        return l;
      });
      const back = await rf.all(client);
      const t2 = performance.now();
      const got = await sha256(back);
      const same = got === want && back.size === s.blob.size;
      if (s.timed) {
        upload = (s.blob.size * 1000) / (t1 - t0);
        download = (s.blob.size * 1000) / (t2 - t1);
      }
      ok &&= same;
      onLine({
        name: s.name,
        why: s.why,
        ok: same,
        detail: same
          ? `${formatBytes(s.blob.size)} came back identical`
          : `came back different (${formatBytes(back.size)} instead of ${formatBytes(s.blob.size)})`,
      });
    } catch (e) {
      ok = false;
      onLine({ name: s.name, why: s.why, ok: false, detail: e instanceof Error ? e.message : String(e) });
    } finally {
      if (sent) await st.deleteMessages(client, channel, [sent]).catch(() => undefined);
    }
  }
  return { ok, upload, download };
}
