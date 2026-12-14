import type { Worker } from "tesseract.js";

/**
 * Reads text in screenshots and photos so you can search for words inside
 * them. Runs fully in the browser with tesseract.js; the engine and English
 * language data are fetched from the CDN the first time it runs.
 */
let workerPromise: Promise<Worker> | null = null;
let idleTimer: ReturnType<typeof setTimeout> | undefined;

async function getWorker(): Promise<Worker> {
  workerPromise ??= import("tesseract.js").then(({ createWorker }) => createWorker("eng"));
  return workerPromise;
}

export async function recognizeText(image: Blob): Promise<string> {
  clearTimeout(idleTimer);
  const worker = await getWorker();
  const { data } = await worker.recognize(image);
  idleTimer = setTimeout(() => void shutdownOcr(), 60_000);
  return (data.text ?? "").replace(/[ \t]+/g, " ").replace(/\n{2,}/g, "\n").trim().slice(0, 6000);
}

export async function shutdownOcr(): Promise<void> {
  if (!workerPromise) return;
  const p = workerPromise;
  workerPromise = null;
  try {
    await (await p).terminate();
  } catch {
    /* already gone */
  }
}
