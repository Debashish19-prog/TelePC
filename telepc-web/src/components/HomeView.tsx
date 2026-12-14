import { ArrowRight, ChevronRight, ExternalLink, FolderPlus, RefreshCw, Shapes, Upload } from "lucide-react";
import { useMemo, useRef } from "react";
import { cleanupTotal, computeCleanup, type CleanupGroup } from "../lib/cleanup";
import { STARTER_FOLDERS } from "../lib/folders";
import { formatBytes, formatCount, greeting } from "../lib/format";
import { totalSize } from "../lib/search";
import type { FileRecord } from "../lib/types";
import { addFiles, navigate, openInTelegram, promptNewFolder, sortTopLevelByType, sync } from "../store/actions";
import { selectLibrary, useStore } from "../store/store";
import { FileGrid } from "./FileViews";
import { AddFolderCard, FolderCard } from "./FolderCard";
import { CLEANUP_TONE, CleanupIcon, SourceIcon } from "./Icons";
import { AvatarStack } from "./Thumb";

function CleanCard({ group }: { group: CleanupGroup }) {
  return (
    <button className={`clean-card ${CLEANUP_TONE[group.kind]}`} onClick={() => navigate({ name: "cleanup", focus: group.kind })}>
      <span className="cc-top">
        <span className="cc-icon">
          <CleanupIcon kind={group.kind} />
        </span>
        <AvatarStack files={group.items} total={0} />
      </span>
      <span className="cc-label">{group.title}</span>
      <span className="cc-bottom">
        <span className="cc-value">{formatBytes(group.bytes)}</span>
        <span className="cc-foot">
          {group.footnote} <ChevronRight size={12} />
        </span>
      </span>
    </button>
  );
}

export function SourceCard({ name, files }: { name: string; files: FileRecord[] }) {
  return (
    <button className="source-card" onClick={() => navigate({ name: "source", source: name })}>
      <SourceIcon name={name} />
      <span className="sc-text">
        <div className="sc-name ellipsis">{name}</div>
        <div className="sc-sub">
          {formatCount(files.length)} {files.length === 1 ? "file" : "files"} ·<br />
          {formatBytes(totalSize(files))}
        </div>
      </span>
      <AvatarStack files={files} total={0} max={2} />
    </button>
  );
}

export function groupBySource(files: FileRecord[]): { name: string; files: FileRecord[] }[] {
  const m = new Map<string, FileRecord[]>();
  for (const f of files) {
    if (!f.source) continue;
    const list = m.get(f.source.name);
    if (list) list.push(f);
    else m.set(f.source.name, [f]);
  }
  return [...m.entries()]
    .map(([name, list]) => ({ name, files: list.sort((a, b) => b.addedAt - a.addedAt) }))
    .sort((a, b) => b.files.length - a.files.length);
}

function Welcome() {
  const ref = useRef<HTMLInputElement>(null);
  return (
    <div className="welcome">
      <div className="spacer">
        <h3>Drop files anywhere to add them to TelePC</h3>
        <p>
          They're stored in a private “TelePC” channel in your Telegram. You can also forward anything to that channel from
          any chat — it shows up here, along with where it came from.
        </p>
      </div>
      <button className="btn" onClick={() => openInTelegram()}>
        <ExternalLink size={14} /> Open channel
      </button>
      <button className="btn primary" onClick={() => ref.current?.click()}>
        <Upload size={14} /> Upload files
      </button>
      <input ref={ref} type="file" multiple hidden onChange={(e) => addFiles([...(e.target.files ?? [])], "")} />
    </div>
  );
}

const TOP_FILES_SHOWN = 12;

export function HomeView() {
  const lib = useStore(selectLibrary);
  const dupKeep = useStore((s) => s.dupKeep);
  const syncing = useStore((s) => s.syncing);
  const synced = useStore((s) => !!s.syncedAt);

  const cleanup = useMemo(() => computeCleanup(lib.live, Date.now(), dupKeep), [lib, dupKeep]);
  const freeable = cleanupTotal(cleanup);
  const sources = useMemo(() => groupBySource(lib.live), [lib]);
  const sortable = lib.rootFiles.some((f) => STARTER_FOLDERS.some((s) => s.kind === f.kind));

  return (
    <div>
      <div className="page-head">
        <div>
          <h1 className="page-title">{greeting()}</h1>
          <div className="page-sub">
            {formatCount(lib.live.length)} files · {formatCount(lib.folders.size)} folders · {formatBytes(totalSize(lib.live))} in your Telegram
          </div>
        </div>
        <button className="btn sm" onClick={() => void sync(true)} disabled={syncing}>
          <RefreshCw size={13} style={syncing ? { animation: "spin 0.9s linear infinite" } : undefined} /> Refresh
        </button>
      </div>

      {synced && lib.live.length === 0 && lib.trash.length === 0 && <Welcome />}

      <section className="section">
        <div className="section-head">
          <h2 className="section-title">
            Folders <span className="count-pill">{lib.roots.length}</span>
          </h2>
          <button className="see-all" onClick={() => promptNewFolder("")}>
            <FolderPlus size={13} /> New folder
          </button>
        </div>
        <div className="library-grid">
          {lib.roots.map((p) => (
            <FolderCard key={p} path={p} />
          ))}
          <AddFolderCard parent="" />
        </div>
      </section>

      {lib.rootFiles.length > 0 && (
        <section className="section">
          <div className="section-head">
            <h2 className="section-title">
              Files <span className="count-pill">{formatCount(lib.rootFiles.length)}</span>
            </h2>
            <span style={{ display: "flex", gap: 14 }}>
              {sortable && (
                <button className="see-all" title="Move these files into Images, Videos, Music… by type" onClick={sortTopLevelByType}>
                  <Shapes size={13} /> Sort into folders
                </button>
              )}
              {lib.rootFiles.length > TOP_FILES_SHOWN && (
                <button className="see-all" onClick={() => navigate({ name: "folder", path: "" })}>
                  See all <ArrowRight size={12} />
                </button>
              )}
            </span>
          </div>
          <FileGrid files={lib.rootFiles.slice(0, TOP_FILES_SHOWN)} />
        </section>
      )}

      <section className="section">
        <div className="section-head">
          <h2 className="section-title">
            Clean Up {freeable > 0 && <span className="green-pill">Free up to {formatBytes(freeable)}</span>}
          </h2>
          <button className="see-all" onClick={() => navigate({ name: "cleanup" })}>
            See all <ArrowRight size={12} />
          </button>
        </div>
        <div className="clean-grid">
          {(["duplicates", "downloads", "screenshots", "installers"] as const).map((k) => (
            <CleanCard key={k} group={cleanup[k]} />
          ))}
        </div>
      </section>

      {sources.length > 0 && (
        <section className="section">
          <div className="section-head">
            <h2 className="section-title">
              Downloaded From <span className="count-pill">{sources.length}</span>
            </h2>
            <button className="see-all" onClick={() => navigate({ name: "sources" })}>
              See all <ArrowRight size={12} />
            </button>
          </div>
          <div className="source-row">
            {sources.slice(0, 5).map((s) => (
              <SourceCard key={s.name} name={s.name} files={s.files} />
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
