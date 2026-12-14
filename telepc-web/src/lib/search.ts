import { DAY } from "./format";
import type { FileRecord, Filters } from "./types";

/** The date a file is shown and sorted by: when a photo or video was taken, otherwise its newest date. */
export function fileDate(f: FileRecord): number {
  return f.takenAt ?? Math.max(f.createdAt, f.addedAt);
}

export const DEFAULT_FILTERS: Filters = { from: "", kind: "", date: "", size: "", sort: "modified" };

export const FILTER_OPTIONS = {
  kind: [
    ["", "All"], ["images", "Images"], ["screenshots", "Screenshots"], ["videos", "Videos"], ["music", "Music"],
    ["documents", "Documents"], ["archives", "Archives"], ["apps", "Apps"], ["other", "Other"],
  ],
  date: [["", "Any"], ["today", "Today"], ["week", "Last 7 days"], ["month", "Last 30 days"], ["year", "This year"], ["older", "Over a year ago"]],
  size: [["", "Any"], ["small", "Under 1 MB"], ["medium", "1 – 100 MB"], ["large", "Over 100 MB"], ["huge", "Over 1 GB"]],
  sort: [["modified", "Date Modified"], ["added", "Date Added"], ["name", "Name"], ["size", "Size"], ["kind", "Kind"]],
} as const;

export function lastActivity(f: FileRecord): number {
  return Math.max(f.openedAt ?? 0, f.addedAt);
}

export function applyFilters(files: FileRecord[], filters: Filters, now = Date.now()): FileRecord[] {
  return files.filter((f) => {
    if (filters.from && !(f.folder === filters.from || f.folder.startsWith(`${filters.from}/`))) return false;
    if (filters.kind) {
      if (filters.kind === "screenshots" ? !f.screenshot : f.kind !== filters.kind) return false;
    }
    if (filters.date) {
      const t = fileDate(f);
      if (filters.date === "today" && t < now - DAY) return false;
      if (filters.date === "week" && t < now - 7 * DAY) return false;
      if (filters.date === "month" && t < now - 30 * DAY) return false;
      if (filters.date === "year" && t < new Date(new Date(now).getFullYear(), 0, 1).getTime()) return false;
      if (filters.date === "older" && t > now - 365 * DAY) return false;
    }
    if (filters.size) {
      if (filters.size === "small" && f.size >= 1e6) return false;
      if (filters.size === "medium" && (f.size < 1e6 || f.size > 100e6)) return false;
      if (filters.size === "large" && f.size <= 100e6) return false;
      if (filters.size === "huge" && f.size <= 1e9) return false;
    }
    return true;
  });
}

export function sortFiles(files: FileRecord[], sort: Filters["sort"]): FileRecord[] {
  const list = [...files];
  const modified = fileDate;
  switch (sort) {
    case "name":
      return list.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" }));
    case "size":
      return list.sort((a, b) => b.size - a.size);
    case "kind":
      return list.sort((a, b) => a.kind.localeCompare(b.kind) || a.ext.localeCompare(b.ext) || modified(b) - modified(a));
    case "added":
      return list.sort((a, b) => b.addedAt - a.addedAt);
    default:
      return list.sort((a, b) => modified(b) - modified(a));
  }
}

export function totalSize(files: FileRecord[]): number {
  let n = 0;
  for (const f of files) n += f.size;
  return n;
}

export function topFolder(path: string): string {
  return path.split("/")[0] ?? path;
}
