import { metaWords } from "./meta";
import { DAY, startOfDay } from "./format";
import type { FileRecord, Kind } from "./types";

/**
 * "search like you talk": turns "pdfs from last week", "screenshots with the
 * wifi password" or "invoices from this year" into structured filters plus
 * leftover words, which are matched against names, folders and the text TelePC
 * recognised inside files.
 */

export type KindToken =
  | { type: "kind"; kind: Kind; label: string }
  | { type: "ext"; exts: string[]; label: string }
  | { type: "screenshots"; label: string };

export interface ParsedQuery {
  raw: string;
  terms: string[];
  kinds: KindToken[];
  date?: { from: number; to: number; label: string };
  size?: { min?: number; max?: number; label: string };
  source?: string;
  folder?: string;
  tag?: string;
  /** Labels shown as "Understood as" chips, in reading order. */
  chips: { key: string; label: string }[];
}

const KIND_WORDS: [RegExp, KindToken][] = [
  [/^(pdf|pdfs)$/, { type: "ext", exts: ["pdf"], label: "PDFs" }],
  [/^(screenshot|screenshots|screengrab|screengrabs|screencap|screencaps)$/, { type: "screenshots", label: "Screenshots" }],
  [/^(photo|photos|picture|pictures|pic|pics|image|images|img|imgs)$/, { type: "kind", kind: "images", label: "Images" }],
  [/^(gif|gifs)$/, { type: "ext", exts: ["gif"], label: "GIFs" }],
  [/^(png|pngs)$/, { type: "ext", exts: ["png"], label: "PNGs" }],
  [/^(jpg|jpgs|jpeg|jpegs)$/, { type: "ext", exts: ["jpg", "jpeg"], label: "JPEGs" }],
  [/^(video|videos|movie|movies|clip|clips|recording|recordings|mp4|mp4s|film|films)$/, { type: "kind", kind: "videos", label: "Videos" }],
  [/^(music|song|songs|audio|track|tracks|mp3|mp3s|podcast|podcasts|voice|memo|memos)$/, { type: "kind", kind: "music", label: "Music" }],
  [/^(spreadsheet|spreadsheets|excel|xlsx|xls|csv|csvs|sheet|sheets)$/, { type: "ext", exts: ["xls", "xlsx", "csv", "tsv", "numbers", "ods"], label: "Spreadsheets" }],
  [/^(presentation|presentations|slides|slide|deck|decks|keynote|keynotes|pptx|ppt|powerpoint)$/, { type: "ext", exts: ["ppt", "pptx", "key", "odp"], label: "Presentations" }],
  [/^(docx|word)$/, { type: "ext", exts: ["doc", "docx", "pages", "odt", "rtf"], label: "Word docs" }],
  [/^(doc|docs|document|documents)$/, { type: "kind", kind: "documents", label: "Documents" }],
  [/^(note|notes|markdown|md|txt|text)$/, { type: "ext", exts: ["txt", "md", "markdown", "rtf"], label: "Text files" }],
  [/^(archive|archives|zip|zips|rar|compressed|tarball|tarballs)$/, { type: "kind", kind: "archives", label: "Archives" }],
  [/^(app|apps|installer|installers|dmg|dmgs|pkg|exe|apk|apks|setup)$/, { type: "kind", kind: "apps", label: "Apps & installers" }],
];

const STOP = new Set(
  "a an the my me i you your we our that those these this some any all every of for with containing contain contains about please show find get give gave sent send where wheres where's is are was were it its file files stuff thing things one ones which what whats what's do did has have had to by and or there named called".split(" "),
);

const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
const MONTH_SHORT = MONTHS.map((m) => m.slice(0, 3));

const UNIT: Record<string, number> = { b: 1, byte: 1, bytes: 1, kb: 1e3, k: 1e3, mb: 1e6, m: 1e6, gb: 1e9, g: 1e9, tb: 1e12 };

function startOfWeek(ms: number): number {
  const d = new Date(startOfDay(ms));
  const dow = (d.getDay() + 6) % 7; // Monday first
  return d.getTime() - dow * DAY;
}
function startOfMonth(y: number, m: number): number {
  return new Date(y, m, 1).getTime();
}

interface Ctx {
  folders: string[]; // every folder path
  sources: string[]; // known source names
  tags?: string[]; // every folder tag
  now?: number;
}

const escapeRe = (x: string) => x.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export function parseQuery(input: string, ctx: Ctx): ParsedQuery {
  const now = ctx.now ?? Date.now();
  const today = startOfDay(now);
  const out: ParsedQuery = { raw: input, terms: [], kinds: [], chips: [] };
  // Quoted phrases are kept verbatim as terms.
  const quoted: string[] = [];
  let text = input.replace(/["“”']([^"“”']{2,})["“”']/g, (_, p: string) => {
    quoted.push(p.toLowerCase());
    return " ";
  });
  text = ` ${text.toLowerCase().replace(/[?!,;]/g, " ").replace(/\s+/g, " ")} `;

  const take = (re: RegExp, fn: (m: RegExpMatchArray) => void) => {
    const m = text.match(re);
    if (m) {
      fn(m);
      text = text.replace(m[0], " ");
    }
  };
  const setDate = (from: number, to: number, label: string) => {
    if (!out.date) out.date = { from, to, label };
  };

  // ---- dates ---------------------------------------------------------------
  take(/ (?:from |in |since )?today /, () => setDate(today, now + DAY, "Today"));
  take(/ (?:from |in )?yesterday /, () => setDate(today - DAY, today, "Yesterday"));
  // "last week" the way people say it: last calendar week plus the days since.
  take(/ (?:from |in |during )?(?:the )?(?:last|past|previous) week /, () => setDate(startOfWeek(now) - 7 * DAY, now + DAY, "Last week"));
  take(/ (?:from |in )?this week /, () => setDate(startOfWeek(now), now + DAY, "This week"));
  take(/ (?:from |in |during )?(?:the )?(?:last|past|previous) month /, () => {
    const d = new Date(now);
    setDate(startOfMonth(d.getFullYear(), d.getMonth() - 1), startOfMonth(d.getFullYear(), d.getMonth()), "Last month");
  });
  take(/ (?:from |in )?this month /, () => {
    const d = new Date(now);
    setDate(startOfMonth(d.getFullYear(), d.getMonth()), now + DAY, "This month");
  });
  take(/ (?:from |in |during )?(?:the )?(?:last|past|previous) year /, () => {
    const y = new Date(now).getFullYear();
    setDate(new Date(y - 1, 0, 1).getTime(), new Date(y, 0, 1).getTime(), "Last year");
  });
  take(/ (?:from |in )?this year /, () => setDate(new Date(new Date(now).getFullYear(), 0, 1).getTime(), now + DAY, "This year"));
  take(/ (?:from |in |during )?(?:the )?(?:last|past) (\d+|a|one|two|three|few) (day|days|week|weeks|month|months|year|years) /, (m) => {
    const n = ({ a: 1, one: 1, two: 2, three: 3, few: 3 } as Record<string, number>)[m[1]] ?? Number(m[1]);
    const unit = m[2].replace(/s$/, "");
    const span = unit === "day" ? DAY : unit === "week" ? 7 * DAY : unit === "month" ? 30 * DAY : 365 * DAY;
    setDate(now - n * span, now + DAY, `Last ${n} ${unit}${n === 1 ? "" : "s"}`);
  });
  take(/ (?:older than|over|more than) (\d+|a|one) (day|days|week|weeks|month|months|year|years)(?: old| ago)? /, (m) => {
    const n = m[1] === "a" || m[1] === "one" ? 1 : Number(m[1]);
    const unit = m[2].replace(/s$/, "");
    const span = unit === "day" ? DAY : unit === "week" ? 7 * DAY : unit === "month" ? 30 * DAY : 365 * DAY;
    setDate(0, now - n * span, `Older than ${n} ${unit}${n === 1 ? "" : "s"}`);
  });
  take(/ (?:recent|recently|lately|newest|latest) /, () => setDate(now - 7 * DAY, now + DAY, "Recent"));
  take(/ (?:old|older|ancient) /, () => setDate(0, now - 365 * DAY, "Over a year old"));
  take(new RegExp(` (?:from |in |during )?(${[...MONTHS, ...MONTH_SHORT].join("|")})(?: (\\d{4}))? `), (m) => {
    const idx = MONTHS.indexOf(m[1]) >= 0 ? MONTHS.indexOf(m[1]) : MONTH_SHORT.indexOf(m[1]);
    const cur = new Date(now);
    const year = m[2] ? Number(m[2]) : idx > cur.getMonth() ? cur.getFullYear() - 1 : cur.getFullYear();
    setDate(startOfMonth(year, idx), startOfMonth(year, idx + 1), `${MONTHS[idx][0].toUpperCase()}${MONTHS[idx].slice(1)}${m[2] ? ` ${year}` : ""}`);
  });
  take(/ (?:from |in )(20\d\d|19\d\d) /, (m) => {
    const y = Number(m[1]);
    setDate(new Date(y, 0, 1).getTime(), new Date(y + 1, 0, 1).getTime(), m[1]);
  });

  // ---- sizes ---------------------------------------------------------------
  take(/ (?:over|above|bigger than|larger than|more than|greater than|>) ?(\d+(?:\.\d+)?) ?(b|bytes?|kb|k|mb|m|gb|g|tb) /, (m) => {
    out.size = { min: Number(m[1]) * UNIT[m[2]], label: `Over ${m[1]} ${m[2].toUpperCase()}` };
  });
  take(/ (?:under|below|smaller than|less than|<) ?(\d+(?:\.\d+)?) ?(b|bytes?|kb|k|mb|m|gb|g|tb) /, (m) => {
    out.size = { ...out.size, max: Number(m[1]) * UNIT[m[2]], label: `Under ${m[1]} ${m[2].toUpperCase()}` };
  });
  take(/ (?:huge|massive|giant|biggest) /, () => (out.size = { min: 1e9, label: "Over 1 GB" }));
  take(/ (?:large|big|heavy|largest) /, () => (out.size = { min: 100e6, label: "Over 100 MB" }));
  take(/ (?:small|tiny|little|smallest) /, () => (out.size = { max: 1e6, label: "Under 1 MB" }));

  // ---- sources ("from chatgpt", "downloaded from x", "that canva gave me") -
  const sources = [...ctx.sources].sort((a, b) => b.length - a.length);
  for (const s of sources) {
    const esc = s.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    // One- or two-letter names ("X") only count with an explicit "from".
    const prefix = s.length <= 2 ? "(?:(?:downloaded |saved |sent |forwarded )?from )" : "(?:(?:downloaded |saved |sent |forwarded )?from |via |on |that )?";
    const re = new RegExp(` ${prefix}${esc}(?: (?:sent|gave|made|generated) me| sent| gave me| made)? `);
    if (re.test(text) && !out.source) {
      out.source = s;
      text = text.replace(re, " ");
    }
  }

  // ---- tags ("#work", "tagged travel") --------------------------------------
  for (const t of [...(ctx.tags ?? [])].sort((a, b) => b.length - a.length)) {
    const re = new RegExp(` (?:#|tagged (?:as |with )?)${escapeRe(t)} `);
    if (!out.tag && re.test(text)) {
      out.tag = t;
      text = text.replace(re, " ");
    }
  }
  take(/ (?:#|tagged (?:as |with )?#?)([^\s#]+) /, (m) => {
    if (!out.tag) out.tag = m[1];
  });

  // ---- folders ("in invoices", "inside work/2026") --------------------------
  const candidates = ctx.folders
    .flatMap((path) => [...new Set([path, path.slice(path.lastIndexOf("/") + 1)])].map((name) => ({ path, name })))
    .sort((a, b) => b.name.length - a.name.length);
  for (const { path, name } of candidates) {
    const re = new RegExp(` (?:in|on|inside|from) (?:my |the )?${escapeRe(name)}(?: folder)? `);
    if (!out.folder && re.test(text)) {
      out.folder = path;
      text = text.replace(re, " ");
    }
  }

  // ---- kinds & leftover words ---------------------------------------------
  for (const word of text.split(" ").filter(Boolean)) {
    const hit = KIND_WORDS.find(([re]) => re.test(word));
    if (hit) {
      if (!out.kinds.some((k) => k.label === hit[1].label)) out.kinds.push(hit[1]);
      continue;
    }
    if (STOP.has(word) || ["from", "in", "on", "at", "since", "ago"].includes(word)) continue;
    out.terms.push(word);
  }
  out.terms.push(...quoted);

  // chips, in the order a person would read them back
  for (const k of out.kinds) out.chips.push({ key: `kind:${k.label}`, label: k.label });
  if (out.source) out.chips.push({ key: "source", label: `From ${out.source}` });
  if (out.folder) out.chips.push({ key: "folder", label: `In ${out.folder}` });
  if (out.tag) out.chips.push({ key: "tag", label: `#${out.tag}` });
  if (out.date) out.chips.push({ key: "date", label: out.date.label });
  if (out.size) out.chips.push({ key: "size", label: out.size.label });
  return out;
}

/** Drop one "understood as" interpretation, keeping the rest. */
export function withoutChip(q: ParsedQuery, key: string): ParsedQuery {
  const next: ParsedQuery = { ...q, chips: q.chips.filter((c) => c.key !== key) };
  if (key === "date") next.date = undefined;
  if (key === "size") next.size = undefined;
  if (key === "source") next.source = undefined;
  if (key === "folder") next.folder = undefined;
  if (key === "tag") next.tag = undefined;
  if (key.startsWith("kind:")) next.kinds = q.kinds.filter((k) => `kind:${k.label}` !== key);
  return next;
}

function stem(w: string): string {
  return w.length > 4 ? w.replace(/(ies)$/, "y").replace(/(es|s)$/, "") : w;
}

export interface Match {
  file: FileRecord;
  score: number;
  /** True when the match came from text found inside the file. */
  inText: boolean;
}

export function matchQuery(files: FileRecord[], q: ParsedQuery, tagsFor?: (folder: string) => string[]): Match[] {
  const terms = q.terms.map(stem);
  const out: Match[] = [];
  for (const f of files) {
    if (q.kinds.length) {
      const ok = q.kinds.some((k) =>
        k.type === "kind" ? f.kind === k.kind : k.type === "ext" ? k.exts.includes(f.ext) : !!f.screenshot,
      );
      if (!ok) continue;
    }
    if (q.date) {
      // A photo is "from last summer" when it was taken then, not when it was uploaded.
      const t = f.takenAt ?? Math.max(f.createdAt, f.addedAt);
      const t2 = f.createdAt;
      if (!((t >= q.date.from && t < q.date.to) || (t2 >= q.date.from && t2 < q.date.to))) continue;
    }
    if (q.size) {
      if (q.size.min !== undefined && f.size < q.size.min) continue;
      if (q.size.max !== undefined && f.size > q.size.max) continue;
    }
    if (q.source && f.source?.name.toLowerCase() !== q.source.toLowerCase()) continue;
    if (q.folder && !(f.folder === q.folder || f.folder.startsWith(`${q.folder}/`))) continue;
    if (q.tag) {
      const want = q.tag.toLowerCase();
      if (!(tagsFor?.(f.folder) ?? []).some((t) => t.toLowerCase() === want)) continue;
    }

    let score = 1;
    let inText = false;
    if (terms.length) {
      const name = f.name.toLowerCase();
      const where = `${f.folder} ${f.source?.name ?? ""} ${f.note ?? ""} ${metaWords(f.meta)}`.toLowerCase();
      const body = (f.text ?? "").toLowerCase();
      let all = true;
      for (const t of terms) {
        if (name.includes(t)) score += name.startsWith(t) ? 6 : 4;
        else if (where.includes(t)) score += 2;
        else if (body.includes(t)) {
          score += 1;
          inText = true;
        } else {
          all = false;
          break;
        }
      }
      if (!all) continue;
    }
    out.push({ file: f, score, inText });
  }
  return out;
}

export const EXAMPLE_QUERIES = [
  "pdfs from last week",
  "screenshots from yesterday",
  "invoices from this year",
  "large videos",
  "photos from chatgpt",
];
