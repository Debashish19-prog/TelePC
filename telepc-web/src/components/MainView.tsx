import {
  ArrowDownToLine, Bookmark, BookmarkPlus, Clock, Ellipsis, FolderPlus, FolderX, HardDrive, Plus, ScanLine, SearchX, Sparkles, Star, Tag,
  Trash2, Undo2, Upload, X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { sameTag, tagColor } from "../lib/folders";
import { DAY, formatBytes, formatCount, plural } from "../lib/format";
import { KIND_LABEL } from "../lib/kinds";
import { matchQuery, parseQuery, withoutChip } from "../lib/nlsearch";
import { totalSize } from "../lib/search";
import { knownSourceNames } from "../lib/sources";
import type { FileRecord, Route } from "../lib/types";
import {
  addFiles, confirmEmptyTrash, deleteForever, navigate, openDialog, promptNewFolder, removeSaved, restoreFiles, saveSearch, setFolderTags,
} from "../store/actions";
import { selectLibrary, useStore } from "../store/store";
import { CleanupHub, DuplicatesView } from "./CleanupViews";
import { Empty, FileCollection } from "./FileViews";
import { folderMenu, TagChip } from "./FolderCard";
import { PopMenu } from "./PopMenu";
import { groupBySource, HomeView, SourceCard } from "./HomeView";
import { KindIcon } from "./Icons";

export function MainView() {
  const route = useStore((s) => s.route);
  switch (route.name) {
    case "home":
      return <HomeView />;
    case "search":
      return <SearchView query={route.q} />;
    case "saved":
      return <SavedView id={route.id} />;
    case "duplicates":
      return <DuplicatesView />;
    case "cleanup":
      return <CleanupHub focus={route.focus} />;
    case "sources":
      return <SourcesView />;
    case "trash":
      return <TrashView />;
    case "folder":
      return <FolderView key={route.path} path={route.path} />;
    case "tag":
      return <TagView tag={route.tag} />;
    default:
      return <SimpleCollection route={route} />;
  }
}

function SimpleCollection({ route }: { route: Route }) {
  const lib = useStore(selectLibrary);
  const now = Date.now();
  const spec = useMemo(() => {
    const live = lib.live;
    switch (route.name) {
      case "recents": {
        const files = live
          .filter((f) => Math.max(f.openedAt ?? 0, f.addedAt) > now - 30 * DAY)
          .sort((a, b) => Math.max(b.openedAt ?? 0, b.addedAt) - Math.max(a.openedAt ?? 0, a.addedAt));
        return { title: "Recents", subtitle: "Opened or added in the last 30 days", files, presorted: true, icon: <Clock size={24} />, empty: "Recent files show up here." };
      }
      case "kind":
        return { title: KIND_LABEL[route.kind], files: live.filter((f) => f.kind === route.kind), icon: <KindIcon kind={route.kind} size={24} />, empty: `TelePC couldn't find any ${KIND_LABEL[route.kind].toLowerCase()} yet.` };
      case "large":
        return { title: "Large Files", subtitle: "Files over 100 MB", files: live.filter((f) => f.size >= 100e6), defaultSort: "size" as const, icon: <HardDrive size={24} />, empty: "No files over 100 MB. Nice and tidy!" };
      case "screenshots":
        return { title: "Screenshots", files: live.filter((f) => f.screenshot), icon: <ScanLine size={24} />, empty: "No screenshots yet." };
      case "favourites":
        return { title: "Favourites", files: live.filter((f) => f.fav), icon: <Star size={24} />, empty: "Right-click a file and choose Add to Favourites." };
      case "source": {
        const files = live.filter((f) => f.source?.name === route.source);
        const sample = files.find((f) => f.source)?.source;
        const how = sample?.kind === "telegram" ? "Forwarded from" : sample?.kind === "web" ? "Downloaded from" : "From";
        return { title: route.source, subtitle: `${how} ${route.source}`, files, icon: <ArrowDownToLine size={24} />, empty: `No files from ${route.source}.` };
      }
      default:
        return { title: "", files: [] as FileRecord[], icon: null, empty: "" };
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lib, route]);

  return (
    <FileCollection
      title={spec.title}
      subtitle={spec.subtitle ?? `${plural(spec.files.length, "file")} · ${formatBytes(totalSize(spec.files))}`}
      files={spec.files}
      presorted={"presorted" in spec ? spec.presorted : undefined}
      defaultSort={"defaultSort" in spec ? spec.defaultSort : undefined}
      timeline={(route.name === "kind" && (route.kind === "images" || route.kind === "videos")) || route.name === "screenshots"}
      hideFilters={route.name === "kind" ? ["kind"] : []}
      empty={
        <Empty icon={spec.icon} title="Nothing here yet">
          <p>{spec.empty}</p>
        </Empty>
      }
    />
  );
}

function FolderView({ path }: { path: string }) {
  const lib = useStore(selectLibrary);
  const node = path ? lib.folders.get(path) : undefined;
  const files = useMemo(() => lib.live.filter((f) => f.folder === path), [lib, path]);
  const subs = path ? node?.children ?? [] : lib.roots;
  const input = useRef<HTMLInputElement>(null);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  if (path && !node) {
    return (
      <Empty icon={<FolderX size={24} />} title="This folder isn't here any more">
        <p>It may have been renamed, moved or deleted.</p>
        <button className="btn" onClick={() => navigate({ name: "home" })}>
          Go home
        </button>
      </Empty>
    );
  }
  return (
    <FileCollection
      crumbs={path || undefined}
      title={node?.name ?? "Home"}
      subtitle={`${plural(files.length, "file")}${subs.length ? ` · ${plural(subs.length, "folder")}` : ""}${node ? ` · ${formatBytes(node.bytes)}` : ""}`}
      files={files}
      subFolders={subs}
      folderParent={path}
      hideFilters={["from"]}
      below={
        node && (
          <div className="tag-row">
            {node.tags.map((t) => (
              <TagChip key={t} tag={t} onRemove={() => setFolderTags(path, node.tags.filter((x) => x !== t))} />
            ))}
            <button className="tag-chip add" onClick={() => openDialog({ type: "folder", path, focus: "tags" })}>
              <Plus size={11} /> {node.tags.length ? "Tag" : "Add a tag"}
            </button>
          </div>
        )
      }
      actions={
        <>
          <button className="btn" onClick={() => promptNewFolder(path)}>
            <FolderPlus size={14} /> New folder
          </button>
          <button className="btn" onClick={() => input.current?.click()}>
            <Upload size={14} /> Upload
          </button>
          {node && (
            <button className="btn" aria-label="Folder options" onClick={(e) => {
              const r = e.currentTarget.getBoundingClientRect();
              setMenu({ x: r.right - 200, y: r.bottom + 6 });
            }}>
              <Ellipsis size={14} />
            </button>
          )}
          <input ref={input} type="file" multiple hidden onChange={(e) => addFiles([...(e.target.files ?? [])], path)} />
          {menu && <PopMenu anchor={menu} items={folderMenu(path).slice(1)} onClose={() => setMenu(null)} />}
        </>
      }
      empty={
        subs.length ? undefined : (
          <Empty icon={<Upload size={24} />} title="There's nothing in this folder yet">
            <p>Drop files here, make a folder inside it, or forward files to your TelePC channel in Telegram.</p>
          </Empty>
        )
      }
    />
  );
}

function TagView({ tag }: { tag: string }) {
  const lib = useStore(selectLibrary);
  const entry = lib.tags.get(tag.toLowerCase());
  const folders = entry?.folders ?? [];
  const files = useMemo(
    () => lib.live.filter((f) => f.folder && lib.tagsFor(f.folder).some((t) => sameTag(t, tag))),
    [lib, tag],
  );
  return (
    <FileCollection
      title={<span style={{ color: tagColor(tag) }}>#{entry?.name ?? tag}</span>}
      subtitle={`${plural(folders.length, "folder")} tagged · ${plural(files.length, "file")} inside them`}
      files={files}
      subFolders={folders}
      showFolderParents
      empty={
        folders.length ? undefined : (
          <Empty icon={<Tag size={24} />} title={`Nothing is tagged #${tag}`}>
            <p>Open a folder's menu and choose “Tags &amp; colour…” to tag it.</p>
          </Empty>
        )
      }
    />
  );
}

function useSearch(query: string) {
  const lib = useStore(selectLibrary);
  const base = useMemo(
    () =>
      parseQuery(query, {
        folders: lib.folderPaths,
        sources: [...new Set([...lib.sources, ...knownSourceNames()])],
        tags: [...lib.tags.values()].map((t) => t.name),
      }),
    [query, lib.folderPaths, lib.sources, lib.tags],
  );
  const [removed, setRemoved] = useState<string[]>([]);
  useEffect(() => {
    setRemoved([]);
  }, [query]);
  const parsed = useMemo(() => removed.reduce((q, key) => withoutChip(q, key), base), [base, removed]);
  const matches = useMemo(() => matchQuery(lib.live, parsed, lib.tagsFor), [lib, parsed]);
  const files = useMemo(
    () => [...matches].sort((a, b) => b.score - a.score || Math.max(b.file.createdAt, b.file.addedAt) - Math.max(a.file.createdAt, a.file.addedAt)).map((m) => m.file),
    [matches],
  );
  const inText = useMemo(() => new Set(matches.filter((m) => m.inText).map((m) => m.file.id)), [matches]);
  return { parsed, files, inText, removeChip: (key: string) => setRemoved((r) => [...r, key]) };
}

function Understood({ chips, onRemove }: { chips: { key: string; label: string }[]; onRemove: (k: string) => void }) {
  if (!chips.length) return null;
  return (
    <div className="understood">
      <Sparkles size={14} /> Understood as
      {chips.map((c) => (
        <span className="chip" key={c.key}>
          {c.label}
          <button aria-label={`Ignore ${c.label}`} onClick={() => onRemove(c.key)}>
            <X size={12} />
          </button>
        </span>
      ))}
    </div>
  );
}

function SearchView({ query }: { query: string }) {
  const { parsed, files, inText, removeChip } = useSearch(query);
  const saved = useStore((s) => Object.values(s.saved).some((x) => !x.deleted && x.query === query));
  return (
    <FileCollection
      title={<>Results for “{query}”</>}
      subtitle={`${formatCount(files.length)} ${files.length === 1 ? "match" : "matches"} in your TelePC`}
      files={files}
      presorted
      inText={inText}
      below={<Understood chips={parsed.chips} onRemove={removeChip} />}
      actions={
        !saved && (
          <button className="btn" title="Keep this search in the sidebar. It always shows what matches right now." onClick={() => saveSearch(query)}>
            <BookmarkPlus size={14} /> Save
          </button>
        )
      }
      empty={
        <Empty icon={<SearchX size={24} />} title={`Nothing in your TelePC matches “${query}”`}>
          <p>Try fewer words, or remove one of the “understood as” filters above.</p>
        </Empty>
      }
    />
  );
}

function SavedView({ id }: { id: string }) {
  const entry = useStore((s) => s.saved[id]);
  const { parsed, files, inText, removeChip } = useSearch(entry?.query ?? "");
  if (!entry || entry.deleted) {
    return (
      <Empty icon={<Bookmark size={24} />} title="This saved search was removed">
        <button className="btn" onClick={() => navigate({ name: "home" })}>
          Go home
        </button>
      </Empty>
    );
  }
  return (
    <FileCollection
      title={entry.name}
      subtitle={`Saved search · ${formatCount(files.length)} ${files.length === 1 ? "match" : "matches"} right now`}
      files={files}
      presorted
      inText={inText}
      below={<Understood chips={parsed.chips} onRemove={removeChip} />}
      actions={
        <button className="btn" onClick={() => removeSaved(id)}>
          <X size={14} /> Remove from sidebar
        </button>
      }
      empty={
        <Empty icon={<SearchX size={24} />} title="No files match this search right now" />
      }
    />
  );
}

function TrashView() {
  const lib = useStore(selectLibrary);
  const selection = useStore((s) => s.selection);
  const inTrash = selection.filter((id) => lib.byId.get(id)?.trashedAt);
  return (
    <FileCollection
      title="Trash"
      subtitle={`${plural(lib.trash.length, "item")} · ${formatBytes(totalSize(lib.trash))}. Put things back anytime — emptying deletes them from Telegram.`}
      files={lib.trash}
      presorted
      actions={
        <>
          {inTrash.length > 0 && (
            <>
              <button className="btn" onClick={() => restoreFiles(inTrash)}>
                <Undo2 size={14} /> Put back {inTrash.length}
              </button>
              <button className="btn danger" onClick={() => void deleteForever(inTrash)}>
                Delete {inTrash.length}
              </button>
            </>
          )}
          <button className="btn danger" disabled={!lib.trash.length} onClick={confirmEmptyTrash}>
            <Trash2 size={14} /> Empty Trash
          </button>
        </>
      }
      empty={
        <Empty icon={<Trash2 size={24} />} title="The Trash is empty">
          <p>Nothing is deleted without asking. Files you remove wait here, so you can always put them back.</p>
        </Empty>
      }
    />
  );
}

function SourcesView() {
  const lib = useStore(selectLibrary);
  const sources = useMemo(() => groupBySource(lib.live), [lib]);
  const untracked = lib.live.filter((f) => !f.source).length;
  return (
    <div>
      <div className="coll-head">
        <div>
          <h1 className="coll-title">Downloaded From</h1>
          <div className="coll-sub">
            Where your files came from — the site you downloaded them from, the chat you forwarded them from, or the app that
            made them.{untracked ? ` ${plural(untracked, "file")} without a known source.` : ""}
          </div>
        </div>
      </div>
      {sources.length ? (
        <div className="source-row">
          {sources.map((s) => (
            <SourceCard key={s.name} name={s.name} files={s.files} />
          ))}
        </div>
      ) : (
        <Empty icon={<ArrowDownToLine size={24} />} title="No sources yet">
          <p>Forward files to your TelePC channel from any Telegram chat, or add one from a link, and TelePC will remember where it came from.</p>
        </Empty>
      )}
    </div>
  );
}
