// Ported from Tele-Photo (web/src/engine/nativeCrypto.ts, uncommitted work on branch faster-uploads). Only the Buffer class differs: GramJS's own is used.
import "telegram"; // GramJS's deep modules import each other in a cycle that only works once its entry has loaded
import { IGE } from 'telegram/crypto/IGE.js';
import { generateRandomBytes, mod, readBufferFromBigInt, sha256, toSignedLittleBuffer } from 'telegram/Helpers.js';
import { ConnectionTCPObfuscated } from 'telegram/network/connection/TCPObfuscated.js';
import { MTProtoState } from 'telegram/network/MTProtoState.js';
import type { Buffer } from "buffer";
import { generateRandomBytes as tgRandomBytes } from "telegram/Helpers.js";

/**
 * GramJS checks bytes against the Buffer class bundled with it, which in this app is not the
 * global one the polyfill plugin installs, so its own class is borrowed for everything handed back.
 */
const TgBuf = tgRandomBytes(1).constructor as typeof Buffer;

/**
 * Hands the two ciphers that every byte sent to Telegram goes through to the browser's own AES.
 *
 * GramJS does both in JavaScript on the page's one thread. Measured in Brave and Chrome on a
 * desktop, a 512 KB upload part spent about 11 ms in AES-IGE (MTProto's message encryption) and
 * 9 ms in AES-CTR (the obfuscation layer of the WebSocket), which alone held uploads under about
 * 16 MB/s. The browser's AES does the same work in well under a millisecond each, off the page's
 * thread. The output is byte for byte what GramJS produces, which the tests check against
 * GramJS's own code and against Node's AES.
 *
 * Only sending is changed. Replies to uploads are tiny, and reading is left exactly as it was.
 */

const subtle: SubtleCrypto | undefined = globalThis.crypto?.subtle;

const copy = (bytes: Uint8Array) => Uint8Array.from(bytes);

/**
 * AES-256-IGE encryption, through one AES-CBC call.
 *
 * IGE is y_i = E(x_i ^ y_(i-1)) ^ x_(i-1), and CBC is c_i = E(p_i ^ c_(i-1)). Feeding CBC with
 * p_i = x_i ^ x_(i-2), starting from the first half of the IV, makes every c_i equal to
 * E(x_i ^ y_(i-1)). One more pass, y_i = c_i ^ x_(i-1), gives IGE's output. The block CBC adds as
 * padding is dropped.
 */
export async function igeEncrypt(key: Uint8Array, iv: Uint8Array, plain: Uint8Array): Promise<Buffer> {
  if (!subtle) return new IGE(TgBuf.from(key), TgBuf.from(iv)).encryptIge(TgBuf.from(plain));
  if (plain.length % 16 !== 0) throw new Error('IGE encrypts whole 16-byte blocks only');
  const n = plain.length >>> 2;
  // Fresh copies, so the words line up whatever offset the inputs start at. XOR works byte by
  // byte, so the machine's word order does not matter.
  const x = new Uint32Array(n);
  new Uint8Array(x.buffer).set(plain);
  const v = new Uint32Array(8);
  new Uint8Array(v.buffer).set(iv.subarray(0, 32));
  // x_(-1) is the second half of the IV.
  const p = new Uint32Array(n);
  for (let i = 0; i < 4 && i < n; i++) p[i] = x[i]!;
  for (let i = 4; i < 8 && i < n; i++) p[i] = x[i]! ^ v[i]!;
  for (let i = 8; i < n; i++) p[i] = x[i]! ^ x[i - 8]!;
  const cbcKey = await subtle.importKey('raw', copy(key), 'AES-CBC', false, ['encrypt']);
  const c = new Uint32Array(await subtle.encrypt({ name: 'AES-CBC', iv: copy(iv.subarray(0, 16)) }, cbcKey, p), 0, n);
  const y = new Uint32Array(n);
  for (let i = 0; i < 4 && i < n; i++) y[i] = c[i]! ^ v[i + 4]!;
  for (let i = 4; i < n; i++) y[i] = c[i]! ^ x[i - 4]!;
  return TgBuf.from(y.buffer);
}

/** The parts of GramJS's MTProtoState that encrypting a message reads. */
interface StateInternals {
  authKey?: {
    waitForKey(): Promise<void>;
    getKey(): Buffer | undefined;
    keyId?: unknown;
  };
  salt: unknown;
  id: unknown;
  _calcKey(authKey: Buffer, msgKey: Buffer, client: boolean): Promise<{ key: Buffer; iv: Buffer }>;
}

/**
 * GramJS's `MTProtoState.encryptMessageData` (2.26.22), line for line, except that the IGE step
 * awaits the browser's AES. Any GramJS upgrade must recheck it against the original.
 */
export async function encryptMessageData(this: StateInternals, data: Buffer): Promise<Buffer> {
  if (!this.authKey) throw new Error('Auth key unset');
  await this.authKey.waitForKey();
  const authKey = this.authKey.getKey();
  if (!authKey) throw new Error('Auth key unset');
  if (!this.salt || !this.id || !authKey || !this.authKey.keyId) throw new Error('Unset params');
  const s = toSignedLittleBuffer(this.salt as never, 8);
  const i = toSignedLittleBuffer(this.id as never, 8);
  data = TgBuf.concat([TgBuf.concat([s, i]), data]);
  const padding = generateRandomBytes(mod(-(data.length + 12), 16) + 12);
  // "msg_key_large = SHA256(substr(auth_key, 88+x, 32) + pt + padding)", with x = 0 for a client.
  const msgKeyLarge = await sha256(TgBuf.concat([authKey.slice(88, 88 + 32), data, padding]));
  const msgKey = msgKeyLarge.slice(8, 24);
  const { iv, key } = await this._calcKey(authKey, msgKey, true);
  const keyId = readBufferFromBigInt(this.authKey.keyId as never, 8);
  return TgBuf.concat([keyId, msgKey, await igeEncrypt(key, iv, TgBuf.concat([data, padding]))]);
}

/** The parts of GramJS's ObfuscatedIO (network/connection/TCPObfuscated.js) that sending uses. */
interface ObfuscatedIOInternals {
  /** The 64 bytes that open the connection. Bytes 8 to 40 are the sending key and 40 to 56 its IV, in the clear. */
  header?: Buffer;
  connection: { write(data: Buffer): void; close(): Promise<unknown> };
  _nativeWriter?: NativeWriter;
}

interface NativeWriter {
  key: Promise<CryptoKey>;
  /** The IV as one 128-bit number, which AES-CTR counts up from. */
  iv: bigint;
  /** How far into the key stream the next write starts. */
  offset: number;
  /** The previous write, which the next one waits for, so bytes leave in the order they were given. */
  tail: Promise<void>;
  /** Set once a write has failed, after which nothing more can be sent on this connection. */
  broken: boolean;
}

const COUNTER_MASK = (1n << 128n) - 1n;
/** The connection's opening header takes the first 64 bytes of the key stream. */
const HEADER_BYTES = 64;

function counterBlock(iv: bigint, block: number): Uint8Array<ArrayBuffer> {
  let value = (iv + BigInt(block)) & COUNTER_MASK;
  const out = new Uint8Array(16);
  for (let i = 15; i >= 0; i--) {
    out[i] = Number(value & 0xffn);
    value >>= 8n;
  }
  return out;
}

function writerFor(io: ObfuscatedIOInternals): NativeWriter {
  if (io._nativeWriter) return io._nativeWriter;
  const header = io.header;
  if (!header || header.length < HEADER_BYTES) throw new Error('The connection has not sent its header yet');
  let iv = 0n;
  for (const byte of header.subarray(40, 56)) iv = (iv << 8n) | BigInt(byte);
  io._nativeWriter = {
    key: subtle!.importKey('raw', copy(header.subarray(8, 40)), 'AES-CTR', false, ['encrypt']),
    iv,
    offset: HEADER_BYTES,
    tail: Promise.resolve(),
    broken: false,
  };
  return io._nativeWriter;
}

/**
 * Takes the place of `ObfuscatedIO.write`. GramJS's version encrypts and sends straight away.
 * This one claims its stretch of the key stream straight away, so the stream stays exact whatever
 * order the browser finishes in, and sends strictly in the order it was called.
 */
export function nativeObfuscatedWrite(this: ObfuscatedIOInternals, data: Uint8Array): Promise<void> {
  const writer = writerFor(this);
  const offset = writer.offset;
  writer.offset += data.length;
  // AES-CTR starts at a whole block, so the data sits after the part of its first block already used.
  const skip = offset % 16;
  const padded = new Uint8Array(skip + data.length);
  padded.set(data, skip);
  const encrypted = writer.key.then((key) =>
    subtle!.encrypt({ name: 'AES-CTR', counter: counterBlock(writer.iv, Math.floor(offset / 16)), length: 128 }, key, padded),
  );
  // Settled here too, so a failure is handled below rather than reported as unhandled.
  encrypted.catch(() => undefined);
  writer.tail = writer.tail.then(async () => {
    if (writer.broken) return;
    let bytes: ArrayBuffer;
    try {
      bytes = await encrypted;
    } catch {
      // A gap in the stream would turn everything after it into garbage, so the connection is
      // closed instead. GramJS sees it drop and opens a new one, resending what was not answered.
      writer.broken = true;
      await this.connection.close().catch(() => undefined);
      return;
    }
    try {
      this.connection.write(TgBuf.from(bytes, skip));
    } catch {
      // The socket closed under it. GramJS notices on the reading side and reconnects.
      writer.broken = true;
    }
  });
  return writer.tail;
}

let installed: boolean | null = null;

/**
 * Puts both into the exact classes GramJS uses, found through real instances, as fastCtr.ts does.
 * Returns whether they are in place: without the browser's crypto, GramJS's own code stays.
 */
export function installNativeCrypto(): boolean {
  if (installed !== null) return installed;
  installed = false;
  if (!subtle) return installed;
  const probe = new ConnectionTCPObfuscated({
    ip: '', port: 0, dcId: 0, loggers: undefined, proxy: undefined, socket: class {}, testServers: false,
  } as never) as unknown as { ObfuscatedIO?: { prototype: { write?: unknown } } };
  const io = probe.ObfuscatedIO?.prototype;
  const state = MTProtoState.prototype as unknown as { encryptMessageData?: unknown };
  if (!io || typeof io.write !== 'function' || typeof state.encryptMessageData !== 'function') return installed;
  io.write = nativeObfuscatedWrite;
  state.encryptMessageData = encryptMessageData;
  installed = true;
  return installed;
}

installNativeCrypto();
