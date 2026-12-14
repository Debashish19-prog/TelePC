// Ported from Tele-Photo (web/src/engine/fastCtr.ts). Only the Buffer class differs: GramJS's own is used.
import "telegram"; // GramJS's deep modules import each other in a cycle that only works once its entry has loaded
import { CTR as TransportCtr } from 'telegram/crypto/CTR.js';
import type { Buffer } from "buffer";
import { generateRandomBytes as tgRandomBytes } from "telegram/Helpers.js";

/**
 * GramJS checks bytes against the Buffer class bundled with it, which in this app is not the
 * global one the polyfill plugin installs, so its own class is borrowed for everything handed back.
 */
const TgBuf = tgRandomBytes(1).constructor as typeof Buffer;

/**
 * A faster AES-CTR for GramJS's connection to Telegram.
 *
 * Every byte sent to or received from Telegram passes through AES-CTR, the obfuscation layer of
 * the WebSocket transport. GramJS's browser version of it allocates several arrays for every
 * 16 bytes and works a byte at a time, which manages about 15 MB/s on a desktop and far less on
 * a phone. That alone held uploads back. This version produces the identical keystream, using the
 * same AES block cipher, with the counter and output handled as whole words.
 */

interface AesBlock {
  encrypt(words: Uint32Array): Uint32Array;
}

/** The fields of GramJS's polyfill CTR (telegram/crypto/crypto.js) that hold its position. */
interface PolyfillCtr {
  _counter: { _counter: Uint8Array };
  _remainingCounter?: Uint8Array;
  _remainingCounterIndex: number;
  _aes: AesBlock;
  _fast?: FastState;
}

interface FastState {
  /** The next counter block to encrypt, as big-endian words. */
  counter: Uint32Array;
  /** The keystream block in use. */
  stream: Uint8Array;
  /** How much of `stream` has been used: 16 means none is left. */
  used: number;
}

/** Takes over from wherever the original left off, so it is exact even mid-block. */
function stateOf(ctr: PolyfillCtr): FastState {
  if (ctr._fast) return ctr._fast;
  const bytes = ctr._counter._counter;
  const counter = new Uint32Array(4);
  for (let w = 0; w < 4; w++) {
    counter[w] = ((bytes[w * 4] << 24) | (bytes[w * 4 + 1] << 16) | (bytes[w * 4 + 2] << 8) | bytes[w * 4 + 3]) >>> 0;
  }
  const stream = new Uint8Array(16);
  let used = 16;
  if (ctr._remainingCounter && ctr._remainingCounterIndex < 16) {
    stream.set(ctr._remainingCounter.subarray(0, 16));
    used = ctr._remainingCounterIndex;
  }
  ctr._fast = { counter, stream, used };
  return ctr._fast;
}

function increment(counter: Uint32Array): void {
  for (let w = 3; w >= 0; w--) {
    counter[w] = counter[w] + 1;
    // A typed array wraps on its own, so a word that is now 0 carried into the next one.
    if (counter[w] !== 0) return;
  }
}

/** XORs `data` with the keystream and returns a new Buffer, as the original does. */
export function fastCtrEncrypt(this: PolyfillCtr, data: Uint8Array): Buffer {
  const out = TgBuf.from(data);
  const state = stateOf(this);
  const { counter, stream } = state;
  const aes = this._aes;
  const length = out.length;
  let i = 0;

  // The rest of a block that an earlier call started.
  while (state.used < 16 && i < length) out[i++] ^= stream[state.used++];

  // Whole blocks, straight from the cipher's words.
  while (length - i >= 16) {
    const k = aes.encrypt(counter);
    increment(counter);
    for (let w = 0; w < 4; w++) {
      const word = k[w];
      out[i] ^= word >>> 24;
      out[i + 1] ^= (word >>> 16) & 0xff;
      out[i + 2] ^= (word >>> 8) & 0xff;
      out[i + 3] ^= word & 0xff;
      i += 4;
    }
  }

  // A partial block at the end, whose leftover keystream the next call starts with.
  if (i < length) {
    const k = aes.encrypt(counter);
    increment(counter);
    for (let w = 0; w < 4; w++) {
      const word = k[w];
      stream[w * 4] = word >>> 24;
      stream[w * 4 + 1] = (word >>> 16) & 0xff;
      stream[w * 4 + 2] = (word >>> 8) & 0xff;
      stream[w * 4 + 3] = word & 0xff;
    }
    state.used = 0;
    while (i < length) out[i++] ^= stream[state.used++];
  }
  return out;
}

let installed: boolean | null = null;
/** GramJS's own version, kept so tests can check the hand-over between the two. */
export let originalCtrEncrypt: ((this: unknown, data: Uint8Array) => Buffer) | null = null;

/**
 * Swaps the faster version into the exact class the transport uses, found through a real instance
 * rather than by import, so a bundler that duplicated the module could not leave the slow one in place.
 * Returns whether it is in place.
 */
export function installFastCtr(): boolean {
  if (installed !== null) return installed;
  const probe = new TransportCtr(TgBuf.alloc(32), TgBuf.alloc(16)) as unknown as { cipher?: PolyfillCtr };
  const proto = probe.cipher ? (Object.getPrototypeOf(probe.cipher) as { encrypt?: unknown }) : null;
  // In Node, GramJS may use the native cipher, which is already fast and must be left alone.
  const looksLikePolyfill = !!probe.cipher && '_aes' in probe.cipher && '_counter' in probe.cipher && typeof proto?.encrypt === 'function';
  if (looksLikePolyfill) {
    originalCtrEncrypt = proto.encrypt as typeof originalCtrEncrypt;
    proto.encrypt = fastCtrEncrypt;
  }
  installed = looksLikePolyfill;
  return installed;
}

installFastCtr();
