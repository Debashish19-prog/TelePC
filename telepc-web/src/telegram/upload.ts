import type { Buffer } from "buffer";
import { Api, errors, type TelegramClient } from "telegram";
import { generateRandomBytes, readBigIntFromBuffer } from "telegram/Helpers";
import { MTProtoSender } from "telegram/network";
import "./fastCtr";
import "./nativeCrypto";
import { UploadLanes, type LaneSender } from "./lanes";

/**
 * Fast uploads, ported from Tele-Photo (web/src/engine/telegram.ts on branch faster-uploads).
 *
 * - Parts go over up to 4 connections to the account's home data centre, with 16 parts (8 MB) in
 *   flight, as Telegram's Android app does. The oldest upload gets turns first, so files finish in
 *   the order they were sent.
 * - The two ciphers every byte goes through run on the browser's own AES (nativeCrypto.ts), and
 *   the reading side's AES-CTR is the faster one from fastCtr.ts.
 * - When Telegram asks for a pause (FLOOD_WAIT), every connection pauses.
 */

const PART = 512 * 1024;
const LARGE_FILE = 10 * 1024 * 1024;
const LANES = 4;
const SLOTS = 16;
/** GramJS closes its own upload connection after 30 quiet seconds, and the extra ones match it. */
const LANE_IDLE_MS = 30_000;
const LANE_RETRY_MS = 60_000;
const DISCONNECT_SLEEP_MS = 1000;

const TgBuf = generateRandomBytes(1).constructor as typeof Buffer;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The parts of GramJS's client that building a connection needs. They are not in its typings. */
interface ClientInternals {
  _log: unknown;
  _connectionRetries: number;
  _reconnectRetries: number;
  _retryDelay: number;
  _timeout: number;
  _autoReconnect: boolean;
  _securityChecks: boolean;
  _proxy: unknown;
  _connection: new (options: object) => unknown;
  _authKeyCallback: (...args: unknown[]) => unknown;
  testServers: boolean;
  networkSocket: unknown;
  getDC(dcId: number, downloadDC?: boolean): Promise<{ ipAddress: string; port: number }>;
}

/**
 * Opens one more connection to the account's home data centre, for upload parts only. Built the
 * way GramJS builds its own upload connection (`_createExportedSender` and `_connectSender` in
 * telegramBaseClient.js, 2.26.22), except that a drop doesn't tear down GramJS's connection and it
 * gives up after the usual retries, since the upload carries on without it.
 */
export async function openUploadSender(client: TelegramClient): Promise<LaneSender> {
  const dcId = client.session.dcId;
  const authKey = client.session.getAuthKey(dcId);
  if (!dcId || !authKey?.getKey()) throw new Error("This session has no key for its home data centre");
  const c = client as unknown as ClientInternals;
  const sender = new MTProtoSender(authKey, {
    logger: c._log,
    dcId,
    retries: c._connectionRetries,
    delay: c._retryDelay,
    autoReconnect: c._autoReconnect,
    connectTimeout: c._timeout,
    authKeyCallback: c._authKeyCallback.bind(client),
    isMainSender: true,
    client,
    securityChecks: c._securityChecks,
    _exportedSenderPromises: new Map(),
    reconnectRetries: c._reconnectRetries,
  } as unknown as ConstructorParameters<typeof MTProtoSender>[1]);
  // The same media endpoint GramJS's own upload connection goes to.
  const dc = await c.getDC(dcId, true);
  const connection = new c._connection({
    ip: dc.ipAddress, port: dc.port, dcId, loggers: c._log, proxy: c._proxy, testServers: c.testServers, socket: c.networkSocket,
  });
  const connected = await sender.connect(connection as never, false);
  if (!connected) {
    await sender.disconnect().catch(() => undefined);
    throw new Error("Could not open another upload connection");
  }
  return sender as unknown as LaneSender;
}

let current: { client: TelegramClient; lanes: UploadLanes } | undefined;

function lanesFor(client: TelegramClient): UploadLanes {
  if (current?.client === client) return current.lanes;
  current?.lanes.close();
  const lanes = new UploadLanes(
    // Uploads always go to the account's home data centre, and a reconnect can replace this sender.
    async () => (await client.getSender(client.session.dcId)) as unknown as LaneSender,
    () => openUploadSender(client),
    { lanes: LANES, slots: SLOTS, idleMs: LANE_IDLE_MS, retryMs: LANE_RETRY_MS },
  );
  current = { client, lanes };
  return lanes;
}

/** Closes the extra upload connections (on sign-out). */
export function closeUploadLanes(): void {
  current?.lanes.close();
  current = undefined;
}

/** A place in line. A file and its thumbnail share one, so the thumbnail doesn't wait behind later files. */
let tickets = 0;
export function uploadTicket(): number {
  return tickets++;
}

// ---- speed ----------------------------------------------------------------------

const SPEED_WINDOW_MS = 5000;
const SPEED_MIN_SPAN_MS = 1000;
let sentTotal = 0;
const samples: { at: number; total: number }[] = [];

function recordSent(bytes: number) {
  sentTotal += bytes;
  const now = Date.now();
  samples.push({ at: now, total: sentTotal });
  while (samples.length > 1 && now - samples[0].at > SPEED_WINDOW_MS) samples.shift();
}

/** Bytes a second going to Telegram over the last few seconds, over all uploads, or null when too little has moved. */
export function uploadSpeed(): number | null {
  const now = Date.now();
  while (samples.length > 0 && now - samples[0].at > SPEED_WINDOW_MS) samples.shift();
  const oldest = samples[0];
  if (!oldest || now - oldest.at < SPEED_MIN_SPAN_MS) return null;
  return ((sentTotal - oldest.total) * 1000) / (now - oldest.at);
}

// ---- sending a file ---------------------------------------------------------------

/**
 * Sends a Blob a part at a time, over several connections at once. Each part is read only when it
 * has a turn, so no more than a few megabytes are held however large the file.
 */
export async function uploadBlob(
  client: TelegramClient,
  file: Blob,
  name: string,
  opts: { priority?: number; onProgress?: (fraction: number) => void; signal?: AbortSignal } = {},
): Promise<Api.InputFile | Api.InputFileBig> {
  const lanes = lanesFor(client);
  const priority = opts.priority ?? uploadTicket();
  const size = file.size;
  const fileId = readBigIntFromBuffer(generateRandomBytes(8), true, true);
  const isLarge = size > LARGE_FILE;
  const partCount = Math.max(1, Math.ceil(size / PART));

  let nextPart = 0;
  let sentBytes = 0;
  let failed = false;
  opts.onProgress?.(0);

  const sendPart = async (part: number): Promise<number> => {
    let bytes: Buffer | null = null;
    for (;;) {
      if (opts.signal?.aborted) throw new DOMException("Cancelled", "AbortError");
      let used: LaneSender | null = null;
      try {
        await lanes.run(priority, async (sender) => {
          used = sender;
          if (opts.signal?.aborted) throw new DOMException("Cancelled", "AbortError");
          bytes ??= TgBuf.from(await file.slice(part * PART, (part + 1) * PART).arrayBuffer());
          await sender.send(
            isLarge
              ? new Api.upload.SaveBigFilePart({ fileId, filePart: part, fileTotalParts: partCount, bytes })
              : new Api.upload.SaveFilePart({ fileId, filePart: part, bytes }),
          );
        });
        recordSent(bytes!.length);
        return bytes!.length;
      } catch (err) {
        if ((err as Error).name === "AbortError") throw err;
        // Its turn is given up first, so a wait here never holds back other parts.
        if (used && !(used as LaneSender).isConnected()) {
          await sleep(DISCONNECT_SLEEP_MS);
          continue;
        }
        if (err instanceof errors.FloodWaitError) {
          // Telegram refuses every part until then, so every connection waits, not just this part.
          lanes.pause(Math.max(1, err.seconds) * 1000);
          continue;
        }
        throw err;
      }
    }
  };

  const worker = async () => {
    while (!failed && nextPart < partCount) {
      try {
        const sent = await sendPart(nextPart++);
        sentBytes += sent;
      } catch (err) {
        failed = true;
        throw err;
      }
      opts.onProgress?.(sentBytes / Math.max(1, size));
    }
  };
  // More workers than turns, so when a part of this file finishes another is already waiting for
  // its turn before a later file can take it. A waiting worker holds no bytes.
  await Promise.all(Array.from({ length: Math.min(SLOTS * 2, partCount) }, worker));

  return isLarge
    ? new Api.InputFileBig({ id: fileId, parts: partCount, name })
    : new Api.InputFile({ id: fileId, parts: partCount, name, md5Checksum: "" });
}
