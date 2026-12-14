import { deleteDB, openDB, type IDBPDatabase } from "idb";

/**
 * Local cache so TelePC opens instantly: the last known index, the synced
 * sidecar, and thumbnails. Telegram stays the source of truth.
 */
let dbp: Promise<IDBPDatabase> | null = null;

function db(): Promise<IDBPDatabase> {
  dbp ??= openDB("telepc", 1, {
    upgrade(d) {
      d.createObjectStore("kv");
      d.createObjectStore("thumbs");
    },
  }).then(async (d) => {
    await moveFromHomy(d);
    return d;
  });
  return dbp;
}

/** TelePC used to be called Homy: carry its cache (index and thumbnails) over once, then drop the old database. */
async function moveFromHomy(d: IDBPDatabase): Promise<void> {
  try {
    if ((await d.count("kv")) > 0) return;
    const dbs = await indexedDB.databases?.();
    if (!dbs?.some((x) => x.name === "homy")) return;
    const old = await openDB("homy");
    for (const store of ["kv", "thumbs"]) {
      if (!old.objectStoreNames.contains(store)) continue;
      const [keys, values] = await Promise.all([old.getAllKeys(store), old.getAll(store)]);
      const tx = d.transaction(store, "readwrite");
      keys.forEach((k, i) => void tx.store.put(values[i], k));
      await tx.done;
    }
    old.close();
    await deleteDB("homy");
  } catch {
    /* start with an empty cache; TelePC re-reads the channel anyway */
  }
}

export async function kvGet<T>(key: string): Promise<T | undefined> {
  try {
    return (await (await db()).get("kv", key)) as T | undefined;
  } catch {
    return undefined;
  }
}

export async function kvSet(key: string, value: unknown): Promise<void> {
  try {
    await (await db()).put("kv", value, key);
  } catch {
    /* private mode or quota: the app still works, it just won't start warm */
  }
}

export async function thumbGet(key: string): Promise<Blob | undefined> {
  try {
    return (await (await db()).get("thumbs", key)) as Blob | undefined;
  } catch {
    return undefined;
  }
}

export async function thumbSet(key: string, blob: Blob): Promise<void> {
  try {
    await (await db()).put("thumbs", blob, key);
  } catch {
    /* ignore */
  }
}

export async function clearAll(): Promise<void> {
  try {
    const d = await db();
    await d.clear("kv");
    await d.clear("thumbs");
  } catch {
    /* ignore */
  }
}
