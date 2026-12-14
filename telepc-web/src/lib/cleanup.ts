import { DAY } from "./format";
import { lastActivity, totalSize } from "./search";
import type { CleanupKind, FileRecord } from "./types";

export interface CleanupGroup {
  kind: CleanupKind;
  title: string;
  description: string;
  items: FileRecord[];
  bytes: number;
  /** Footnote on the card, e.g. "24 extra copies" or "1,227 items". */
  footnote: string;
}

export interface DuplicateSet {
  key: string;
  files: FileRecord[]; // oldest first; files[keepIndex] is the copy that stays
  keep: number;
  wasted: number;
}

export const CLEANUP_META: Record<CleanupKind, { title: string; description: string; tone: string }> = {
  duplicates: {
    title: "Duplicates",
    description: "Identical copies across your library. TelePC compares file contents, so only true copies are matched. One copy of each file is kept.",
    tone: "red",
  },
  downloads: {
    title: "Forgotten Downloads",
    description: "Loose files at the top level of your TelePC or in Downloads that you haven't opened in 3 months. Files inside other folders are left alone.",
    tone: "blue",
  },
  screenshots: {
    title: "Old Screenshots",
    description: "Screenshots older than 30 days. Most were only needed for a moment.",
    tone: "pink",
  },
  installers: {
    title: "Old Installers",
    description: "Disk images and installer packages older than a week. Once an app is installed, these are just taking up space.",
    tone: "green",
  },
  videos: {
    title: "Large Videos",
    description: "Videos over 200 MB you haven't opened in 6 months.",
    tone: "violet",
  },
};

export function findDuplicates(files: FileRecord[], keepOverrides: Record<string, number> = {}): DuplicateSet[] {
  const groups = new Map<string, FileRecord[]>();
  for (const f of files) {
    if (!f.hash || f.size === 0) continue;
    const list = groups.get(f.hash);
    if (list) list.push(f);
    else groups.set(f.hash, [f]);
  }
  const sets: DuplicateSet[] = [];
  for (const [key, list] of groups) {
    if (list.length < 2) continue;
    list.sort((a, b) => a.createdAt - b.createdAt || a.addedAt - b.addedAt);
    const forced = keepOverrides[key];
    const keep = forced !== undefined ? Math.max(0, list.findIndex((f) => f.id === forced)) : 0;
    sets.push({ key, files: list, keep, wasted: list[0].size * (list.length - 1) });
  }
  return sets.sort((a, b) => b.wasted - a.wasted);
}

export function computeCleanup(files: FileRecord[], now = Date.now(), keepOverrides: Record<string, number> = {}): Record<CleanupKind, CleanupGroup> {
  const dupSets = findDuplicates(files, keepOverrides);
  const dupItems = dupSets.flatMap((s) => s.files.filter((_, i) => i !== s.keep));
  const downloads = files.filter((f) => (f.folder === "" || f.folder === "Downloads") && lastActivity(f) < now - 90 * DAY);
  const screenshots = files.filter((f) => f.screenshot && f.createdAt < now - 30 * DAY && (f.openedAt ?? 0) < now - 30 * DAY);
  const installers = files.filter((f) => f.kind === "apps" && f.addedAt < now - 7 * DAY && (f.openedAt ?? 0) < now - 7 * DAY);
  const videos = files.filter((f) => f.kind === "videos" && f.size > 200e6 && lastActivity(f) < now - 180 * DAY);

  const group = (kind: CleanupKind, items: FileRecord[], footnote: string): CleanupGroup => ({
    kind,
    title: CLEANUP_META[kind].title,
    description: CLEANUP_META[kind].description,
    items,
    bytes: totalSize(items),
    footnote,
  });
  const n = (k: number, one: string, many: string) => `${k.toLocaleString("en-US")} ${k === 1 ? one : many}`;
  return {
    duplicates: group("duplicates", dupItems, n(dupItems.length, "extra copy", "extra copies")),
    downloads: group("downloads", downloads, n(downloads.length, "item", "items")),
    screenshots: group("screenshots", screenshots, n(screenshots.length, "item", "items")),
    installers: group("installers", installers, n(installers.length, "item", "items")),
    videos: group("videos", videos, n(videos.length, "item", "items")),
  };
}

/** Bytes freed if every group were cleaned (a file in two groups counts once). */
export function cleanupTotal(groups: Record<CleanupKind, CleanupGroup>): number {
  const seen = new Set<number>();
  let bytes = 0;
  for (const g of Object.values(groups)) {
    for (const f of g.items) {
      if (seen.has(f.id)) continue;
      seen.add(f.id);
      bytes += f.size;
    }
  }
  return bytes;
}
