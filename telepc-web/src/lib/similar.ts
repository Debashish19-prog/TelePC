/**
 * Look-alike photos: a 64-bit difference hash computed on the thumbnail.
 * Spots burst shots, edits and re-saved copies of the same picture.
 */
export async function dHash(blob: Blob): Promise<bigint | undefined> {
  try {
    const bmp = await createImageBitmap(blob);
    const canvas = new OffscreenCanvas(9, 8);
    const ctx = canvas.getContext("2d")!;
    ctx.drawImage(bmp, 0, 0, 9, 8);
    bmp.close();
    const px = ctx.getImageData(0, 0, 9, 8).data;
    let hash = 0n;
    for (let y = 0; y < 8; y++) {
      for (let x = 0; x < 8; x++) {
        const i = (y * 9 + x) * 4;
        const j = i + 4;
        const a = px[i] * 0.299 + px[i + 1] * 0.587 + px[i + 2] * 0.114;
        const b = px[j] * 0.299 + px[j + 1] * 0.587 + px[j + 2] * 0.114;
        hash = (hash << 1n) | (a > b ? 1n : 0n);
      }
    }
    return hash;
  } catch {
    return undefined;
  }
}

function distance(a: bigint, b: bigint): number {
  let x = a ^ b;
  let n = 0;
  while (x) {
    x &= x - 1n;
    n++;
  }
  return n;
}

/** Groups ids whose hashes are within `threshold` bits of each other. */
export function groupSimilar(hashes: Map<number, bigint>, threshold = 6): number[][] {
  const ids = [...hashes.keys()];
  const parent = new Map<number, number>(ids.map((id) => [id, id]));
  const find = (x: number): number => {
    while (parent.get(x) !== x) x = parent.get(x)!;
    return x;
  };
  for (let i = 0; i < ids.length; i++) {
    const hi = hashes.get(ids[i])!;
    for (let j = i + 1; j < ids.length; j++) {
      if (distance(hi, hashes.get(ids[j])!) <= threshold) parent.set(find(ids[j]), find(ids[i]));
    }
  }
  const groups = new Map<number, number[]>();
  for (const id of ids) {
    const r = find(id);
    const g = groups.get(r);
    if (g) g.push(id);
    else groups.set(r, [id]);
  }
  return [...groups.values()].filter((g) => g.length > 1);
}
