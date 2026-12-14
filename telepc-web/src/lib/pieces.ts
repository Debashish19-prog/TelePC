/**
 * Files too large for one Telegram message go up in pieces, as in Tele-Photo (web/src/engine/pieces.ts).
 *
 * The most a non-Premium account can upload as one file is 4000 parts of 512 KB: 2,097,152,000
 * bytes (about 1.95 GB). Anything larger is split into 1 GB pieces, each its own message, named
 * so that they sort and so `cat movie.mkv.* > movie.mkv` rebuilds the file even without TelePC.
 * Every piece's caption says which piece it is, how many there are, the whole file's size and
 * type, and an id shared by the pieces of one upload. TelePC shows them as one file.
 */

export const MAX_SINGLE_BYTES = 4000 * 512 * 1024;

/** Well under the ceiling, because an interrupted piece starts again from its beginning. */
export const PIECE_BYTES = 1024 ** 3;

/** What a piece is sent as: only the first would make sense to a player, so none claims to be video. */
export const PIECE_MIME = "application/octet-stream";

/** Stored in each piece's caption (`p`). */
export interface PieceInfo {
  i: number; // which piece, counting from 1
  n: number; // how many pieces
  z: number; // the whole file's size
  mt: string; // the whole file's type
  g: string; // shared by the pieces of one upload
}

/** Where each piece of a file falls. A file Telegram can take whole is a single piece. */
export function planPieces(size: number): { start: number; end: number }[] {
  if (size <= MAX_SINGLE_BYTES) return [{ start: 0, end: size }];
  const plan: { start: number; end: number }[] = [];
  for (let start = 0; start < size; start += PIECE_BYTES) plan.push({ start, end: Math.min(start + PIECE_BYTES, size) });
  return plan;
}

export function pieceName(filename: string, index: number): string {
  return `${filename}.${String(index + 1).padStart(3, "0")}`;
}

export function wholeName(pieceFilename: string): string {
  return pieceFilename.replace(/\.\d{3,}$/, "");
}

/** Which piece holds byte `offset` of the whole file, and where in that piece it is. */
export function locate(pieces: { id: number; size: number }[], offset: number): { id: number; size: number; inner: number } | undefined {
  let at = 0;
  for (const p of pieces) {
    if (offset < at + p.size) return { id: p.id, size: p.size, inner: offset - at };
    at += p.size;
  }
  return undefined;
}
