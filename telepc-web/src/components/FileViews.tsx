import { Check, ChevronDown, ChevronRight, LayoutGrid, List, Star } from "lucide-react";
import { useEffect, useMemo, useState, type DragEvent, type MouseEvent, type ReactNode } from "react";
import { baseName, folderLabel } from "../lib/folders";
import { formatBytes, formatDateTime, formatShortDate, middleTruncate } from "../lib/format";
import { KIND_DOT, typeLabel } from "../lib/kinds";
import { applyFilters, DEFAULT_FILTERS, FILTER_OPTIONS, sortFiles, fileDate } from "../lib/search";
import type { FileRecord, Filters } from "../lib/types";
import { navigate, openPreview, select, setViewMode } from "../store/actions";
import { selectLibrary, set, useStore } from "../store/store";
import { FILES_MIME } from "./dnd";
import { AddFolderCard, FolderCard } from "./FolderCard";
import { Thumb } from "./Thumb";

/** Ids currently on screen, in order — used by keyboard shortcuts. */
export const visible = { ids: [] as number[] };

const touchOnly = typeof matchMedia !== "undefined" && matchMedia("(hover: none) and (pointer: coarse)").matches;

function useFileHandlers(file: FileRecord, ids: number[]) {
  const selection = useStore((s) => s.selection);
  const selected = selection.includes(file.id);
  return {
    selected,
    onClick: (e: MouseEvent) => {
      if (touchOnly && !useStore.getState().selecting) return openPreview(ids, file.id);
      select(file.id, { meta: e.metaKey || e.ctrlKey, shift: e.shiftKey }, ids);
    },
    onDoubleClick: () => openPreview(ids, file.id),
    onContextMenu: (e: MouseEvent) => {
      e.preventDefault();
      const sel = useStore.getState().selection;
      const targets = sel.includes(file.id) ? sel : [file.id];
      if (!sel.includes(file.id)) select(file.id, {}, ids);
      set({ menu: { x: e.clientX, y: e.clientY, ids: targets } });
    },
    draggable: true,
    onDragStart: (e: DragEvent) => {
      const sel = useStore.getState().selection;
      const dragged = sel.includes(file.id) ? sel : [file.id];
      e.dataTransfer.setData(FILES_MIME, JSON.stringify(dragged));
      e.dataTransfer.setData("text/plain", dragged.length > 1 ? `${dragged.length} files` : file.name);
      e.dataTransfer.effectAllowed = "move";
    },
  };
}

function FileCard({ file, ids, inText }: { file: FileRecord; ids: number[]; inText?: boolean }) {
  const h = useFileHandlers(file, ids);
  const progress = useStore((s) => s.downloading[file.id]);
  return (
    <div
      className={`file-card${h.selected ? " selected" : ""}`}
      tabIndex={0}
      onClick={h.onClick}
      onDoubleClick={h.onDoubleClick}
      onContextMenu={h.onContextMenu}
      draggable
      onDragStart={h.onDragStart}
      onKeyDown={(e) => e.key === "Enter" && openPreview(ids, file.id)}
      aria-label={file.name}
    >
      <div className="fcard-media">
        <span className="badge">
          <i className="dot" style={{ background: KIND_DOT[file.kind] }} />
          {typeLabel(file.name, file.mime)} · {formatBytes(file.size)}
        </span>
        {file.fav && <Star className="fcard-fav" size={13} fill="currentColor" />}
        <span
          className="fcard-check"
          role="checkbox"
          aria-checked={h.selected}
          onClick={(e) => {
            e.stopPropagation();
            select(file.id, { meta: true }, ids);
          }}
        >
          <Check size={13} strokeWidth={3} />
        </span>
        <Thumb file={file} />
        {inText && <span className="match-in-text">Found in text</span>}
        {progress !== undefined && <span className="dl-ring">{Math.round(progress * 100)}%</span>}
      </div>
      <div className="fcard-meta">
        <div className="name ellipsis" title={file.name}>
          {middleTruncate(file.name, 32)}
        </div>
        <div className="date">{formatDateTime(fileDate(file))}</div>
      </div>
    </div>
  );
}

function FileRow({ file, ids }: { file: FileRecord; ids: number[] }) {
  const h = useFileHandlers(file, ids);
  return (
    <tr
      className={h.selected ? "selected" : undefined}
      onClick={h.onClick}
      onDoubleClick={h.onDoubleClick}
      onContextMenu={h.onContextMenu}
      draggable
      onDragStart={h.onDragStart}
    >
      <td className="name">
        <span className="row-name">
          <Thumb file={file} variant="mini" />
          <span className="ellipsis" title={file.name}>
            {file.name}
          </span>
          {file.fav && <Star size={12} fill="#f5b301" color="#f5b301" style={{ flex: "none" }} />}
        </span>
      </td>
      <td className="col-hide-sm">{folderLabel(file.folder)}</td>
      <td className="col-hide-sm">{formatShortDate(fileDate(file))}</td>
      <td>{formatBytes(file.size)}</td>
      <td className="col-hide-sm">{typeLabel(file.name, file.mime)}</td>
    </tr>
  );
}

const PAGE = 240;

const monthLabel = new Intl.DateTimeFormat(undefined, { month: "long", year: "numeric" });

/** Splits files (already newest first) into runs that share a month. */
function byMonth(files: FileRecord[]): { label: string; files: FileRecord[] }[] {
  const out: { label: string; files: FileRecord[] }[] = [];
  for (const f of files) {
    const label = monthLabel.format(fileDate(f));
    const last = out[out.length - 1];
    if (last?.label === label) last.files.push(f);
    else out.push({ label, files: [f] });
  }
  return out;
}

export function FileGrid({ files, inText, timeline }: { files: FileRecord[]; inText?: Set<number>; timeline?: boolean }) {
  const viewMode = useStore((s) => s.viewMode);
  const selecting = useStore((s) => s.selecting);
  const [limit, setLimit] = useState(PAGE);
  const ids = useMemo(() => files.map((f) => f.id), [files]);

  useEffect(() => {
    visible.ids = ids;
  }, [ids]);
  useEffect(() => {
    setLimit(PAGE);
  }, [files.length === 0]);

  const shown = files.slice(0, limit);
  const more = files.length > limit && (
    <div style={{ display: "flex", justifyContent: "center", marginTop: 22 }}>
      <button className="btn" onClick={() => setLimit(limit + PAGE * 2)}>
        Show {Math.min(PAGE * 2, files.length - limit).toLocaleString()} more
      </button>
    </div>
  );

  if (viewMode === "list") {
    return (
      <>
        <table className="file-list">
          <thead>
            <tr>
              <th>Name</th>
              <th className="col-hide-sm">Where</th>
              <th className="col-hide-sm">Modified</th>
              <th>Size</th>
              <th className="col-hide-sm">Kind</th>
            </tr>
          </thead>
          <tbody>
            {shown.map((f) => (
              <FileRow key={f.id} file={f} ids={ids} />
            ))}
          </tbody>
        </table>
        {more}
      </>
    );
  }
  if (timeline) {
    return (
      <>
        {byMonth(shown).map((m) => (
          <section key={m.label} className="timeline-month">
            <h3>{m.label}</h3>
            <div className={`file-grid${selecting ? " selecting" : ""}`}>
              {m.files.map((f) => (
                <FileCard key={f.id} file={f} ids={ids} inText={inText?.has(f.id)} />
              ))}
            </div>
          </section>
        ))}
        {more}
      </>
    );
  }
  return (
    <>
      <div className={`file-grid${selecting ? " selecting" : ""}`}>
        {shown.map((f) => (
          <FileCard key={f.id} file={f} ids={ids} inText={inText?.has(f.id)} />
        ))}
      </div>
      {more}
    </>
  );
}

function PillSelect({ label, value, options, onChange }: { label: string; value: string; options: readonly (readonly [string, string])[]; onChange: (v: string) => void }) {
  const current = options.find(([v]) => v === value)?.[1] ?? options[0][1];
  return (
    <span className={`pill-select${value && label !== "Sort" ? " set" : ""}`}>
      {label}: <b>{current}</b>
      <ChevronDown size={13} />
      <select value={value} aria-label={label} onChange={(e) => onChange(e.target.value)}>
        {options.map(([v, l]) => (
          <option key={v} value={v}>
            {l}
          </option>
        ))}
      </select>
    </span>
  );
}

export function FilterBar({ hide = [] }: { hide?: (keyof Filters)[] }) {
  const filters = useStore((s) => s.filters);
  const viewMode = useStore((s) => s.viewMode);
  const lib = useStore(selectLibrary);
  const setF = (patch: Partial<Filters>) => set({ filters: { ...filters, ...patch } });
  const from: [string, string][] = [["", "Anywhere"], ...lib.topFolders.map((f) => [f, f] as [string, string])];
  return (
    <div className="filter-bar">
      {!hide.includes("from") && <PillSelect label="From" value={filters.from} options={from} onChange={(v) => setF({ from: v })} />}
      {!hide.includes("kind") && <PillSelect label="Kind" value={filters.kind} options={FILTER_OPTIONS.kind} onChange={(v) => setF({ kind: v as Filters["kind"] })} />}
      {!hide.includes("date") && <PillSelect label="Date" value={filters.date} options={FILTER_OPTIONS.date} onChange={(v) => setF({ date: v as Filters["date"] })} />}
      {!hide.includes("size") && <PillSelect label="Size" value={filters.size} options={FILTER_OPTIONS.size} onChange={(v) => setF({ size: v as Filters["size"] })} />}
      <PillSelect label="Sort" value={filters.sort} options={FILTER_OPTIONS.sort} onChange={(v) => setF({ sort: v as Filters["sort"] })} />
      <span className="seg" role="group" aria-label="View">
        <button className={viewMode === "grid" ? "on" : ""} aria-label="Grid" onClick={() => setViewMode("grid")}>
          <LayoutGrid size={15} />
        </button>
        <button className={viewMode === "list" ? "on" : ""} aria-label="List" onClick={() => setViewMode("list")}>
          <List size={15} />
        </button>
      </span>
    </div>
  );
}

export interface CollectionProps {
  title: ReactNode;
  /** Photos and videos: group the grid by the month they were taken, as Tele-Photo's timeline does. */
  timeline?: boolean;
  subtitle?: ReactNode;
  crumbs?: string;
  files: FileRecord[];
  /** Pre-sorted (e.g. by relevance); skip the Sort filter's ordering unless the user changes it. */
  presorted?: boolean;
  defaultSort?: Filters["sort"];
  hideFilters?: (keyof Filters)[];
  actions?: ReactNode;
  below?: ReactNode;
  subFolders?: string[];
  /** Show a "New folder" card for this parent next to the sub-folders. */
  folderParent?: string;
  /** Show each folder card's parent path (for lists mixing levels, e.g. a tag). */
  showFolderParents?: boolean;
  inText?: Set<number>;
  empty?: ReactNode;
  filesLabel?: string;
}

export function FileCollection(p: CollectionProps) {
  const filters = useStore((s) => s.filters);
  const effective = p.defaultSort && filters.sort === DEFAULT_FILTERS.sort ? { ...filters, sort: p.defaultSort } : filters;
  const shown = useMemo(() => {
    const filtered = applyFilters(p.files, effective);
    return p.presorted && filters.sort === DEFAULT_FILTERS.sort ? filtered : sortFiles(filtered, effective.sort);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p.files, filters, p.defaultSort, p.presorted]);
  const filtering = filters.from || filters.kind || filters.date || filters.size;

  return (
    <div>
      <div className="coll-head">
        <div style={{ minWidth: 0 }}>
          {p.crumbs && <Crumbs path={p.crumbs} />}
          <h1 className="coll-title">{p.title}</h1>
          {p.subtitle && <div className="coll-sub">{p.subtitle}</div>}
        </div>
        <div className="filter-bar">
          <FilterBar hide={p.hideFilters} />
          {p.actions}
        </div>
      </div>
      {p.below}
      {p.subFolders && (p.subFolders.length > 0 || p.folderParent !== undefined) && (
        <section className="section">
          <div className="section-head">
            <h2 className="section-title">
              Folders <span className="count-pill">{p.subFolders.length}</span>
            </h2>
          </div>
          <div className="library-grid">
            {p.subFolders.map((f) => (
              <FolderCard key={f} path={f} showParent={p.showFolderParents} />
            ))}
            {p.folderParent !== undefined && <AddFolderCard parent={p.folderParent} />}
          </div>
        </section>
      )}
      {shown.length > 0 ? (
        <>
          <div className="section-head">
            <h2 className="section-title">
              {p.filesLabel ?? "Files"} <span className="count-pill">{shown.length.toLocaleString()}</span>
            </h2>
            <span className="faint" style={{ fontSize: 12 }}>
              {formatBytes(shown.reduce((n, f) => n + f.size, 0))}
            </span>
          </div>
          <FileGrid files={shown} inText={p.inText} timeline={p.timeline && effective.sort === "modified"} />
        </>
      ) : filtering && p.files.length ? (
        <div className="empty">
          <h3>Nothing matches these filters</h3>
          <p>Try loosening the filters.</p>
          <button className="btn" onClick={() => set({ filters: { ...DEFAULT_FILTERS, sort: filters.sort } })}>
            Clear filters
          </button>
        </div>
      ) : (
        p.empty
      )}
    </div>
  );
}

/** Home › Work › 2026 — every level is clickable, the current folder is not. */
function Crumbs({ path }: { path: string }) {
  const parts = path.split("/");
  return (
    <nav className="crumbs" aria-label="Folder path">
      <button onClick={() => navigate({ name: "home" })}>Home</button>
      {parts.slice(0, -1).map((_, i) => {
        const at = parts.slice(0, i + 1).join("/");
        return (
          <span key={at} style={{ display: "contents" }}>
            <ChevronRight size={12} />
            <button onClick={() => navigate({ name: "folder", path: at })}>{baseName(at)}</button>
          </span>
        );
      })}
    </nav>
  );
}

export function Empty({ icon, title, children }: { icon: ReactNode; title: string; children?: ReactNode }) {
  return (
    <div className="empty">
      <div className="empty-icon">{icon}</div>
      <h3>{title}</h3>
      {children}
    </div>
  );
}
