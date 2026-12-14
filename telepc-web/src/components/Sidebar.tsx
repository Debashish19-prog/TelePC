import {
  ArrowDownToLine, Bookmark, ChevronRight, Clock, Copy, Ellipsis, HardDrive, House, PanelLeft, Plus, ScanLine, Sparkles, Star,
  Trash2, X,
} from "lucide-react";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useShallow } from "zustand/react/shallow";
import { cleanupTotal, computeCleanup, findDuplicates } from "../lib/cleanup";
import { COLOR_INK, tagColor } from "../lib/folders";
import { formatBytes, formatCount } from "../lib/format";
import { totalSize } from "../lib/search";
import type { Route } from "../lib/types";
import { navigate, promptNewFolder, removeSaved, toggleExpanded } from "../store/actions";
import { routeKey, selectLibrary, set, useStore } from "../store/store";
import { folderMenu, startFolderDrag, useFolderDrop } from "./FolderCard";
import { FolderGlyph, Logo } from "./Icons";
import { PopMenu } from "./PopMenu";

function NavItem({ route, icon, label, trailing, dropFolder }: { route: Route; icon: ReactNode; label: string; trailing?: ReactNode; dropFolder?: string }) {
  const current = useStore((s) => routeKey(s.route));
  const drop = useFolderDrop(dropFolder ?? "");
  const active = current === routeKey(route);
  return (
    <button
      className={`nav-item${active ? " active" : ""}${drop.over ? " drop-target" : ""}`}
      onClick={() => navigate(route)}
      {...(dropFolder !== undefined ? drop.handlers : {})}
    >
      {icon}
      <span className="label">{label}</span>
      {trailing}
    </button>
  );
}

/** One folder in the sidebar tree, with its open sub-folders below it. */
function TreeNode({ path, depth }: { path: string; depth: number }) {
  const node = useStore((s) => selectLibrary(s).folders.get(path));
  const expanded = useStore((s) => s.expanded.includes(path));
  const active = useStore((s) => routeKey(s.route) === `folder:${path}`);
  const drop = useFolderDrop(path);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);

  // Hovering a drag over a closed folder opens it, like Finder and Notion.
  useEffect(() => {
    if (!drop.over || expanded) return;
    const t = setTimeout(() => toggleExpanded(path, true), 700);
    return () => clearTimeout(t);
  }, [drop.over, expanded, path]);

  if (!node) return null;
  const hasKids = node.children.length > 0;
  return (
    <>
      <div
        className={`nav-item tree-row${active ? " active" : ""}${drop.over ? " drop-target" : ""}`}
        style={{ paddingLeft: 4 + depth * 14 }}
        role="treeitem"
        aria-level={depth + 1}
        aria-expanded={hasKids ? expanded : undefined}
        aria-selected={active}
        tabIndex={0}
        draggable
        onDragStart={(e) => startFolderDrag(e, path)}
        onClick={() => navigate({ name: "folder", path })}
        onKeyDown={(e) => {
          if (e.key === "Enter") navigate({ name: "folder", path });
          if (e.key === "ArrowRight" && hasKids) toggleExpanded(path, true);
          if (e.key === "ArrowLeft") toggleExpanded(path, false);
        }}
        onContextMenu={(e) => {
          e.preventDefault();
          setMenu({ x: e.clientX, y: e.clientY });
        }}
        {...drop.handlers}
      >
        <span
          className="twisty"
          role="button"
          aria-label={expanded ? `Collapse ${node.name}` : `Expand ${node.name}`}
          style={{ visibility: hasKids ? "visible" : "hidden" }}
          onClick={(e) => {
            e.stopPropagation();
            toggleExpanded(path);
          }}
        >
          <ChevronRight size={12} className={expanded ? "open" : undefined} />
        </span>
        <FolderGlyph color={COLOR_INK[node.color]} />
        <span className="label">{node.name}</span>
        <span className="count">{node.total ? formatCount(node.total) : ""}</span>
        <span className="row-actions">
          <span
            role="button"
            title="New folder inside"
            onClick={(e) => {
              e.stopPropagation();
              promptNewFolder(path);
            }}
          >
            <Plus size={13} />
          </span>
          <span
            role="button"
            title="More"
            onClick={(e) => {
              e.stopPropagation();
              const r = e.currentTarget.getBoundingClientRect();
              setMenu({ x: r.left, y: r.bottom + 4 });
            }}
          >
            <Ellipsis size={13} />
          </span>
        </span>
      </div>
      {menu && <PopMenu anchor={menu} items={folderMenu(path)} onClose={() => setMenu(null)} />}
      {hasKids && expanded && node.children.map((c) => <TreeNode key={c} path={c} depth={depth + 1} />)}
    </>
  );
}

export function Sidebar() {
  const s = useStore();
  const lib = selectLibrary(s);
  const now = Date.now();

  const stats = useMemo(() => {
    const large = lib.live.filter((f) => f.size >= 100e6).length;
    const screenshots = lib.live.filter((f) => f.screenshot).length;
    const dupBytes = findDuplicates(lib.live, s.dupKeep).reduce((n, d) => n + d.wasted, 0);
    const cleanBytes = cleanupTotal(computeCleanup(lib.live, now, s.dupKeep));
    const sources = new Set(lib.live.map((f) => f.source?.name).filter(Boolean)).size;
    const favs = lib.live.filter((f) => f.fav).length;
    return { large, screenshots, dupBytes, cleanBytes, sources, favs };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lib, s.dupKeep]);

  const saved = Object.values(s.saved).filter((x) => !x.deleted).sort((a, b) => a.createdAt - b.createdAt);
  const tags = [...lib.tags.values()].sort((a, b) => a.name.localeCompare(b.name));
  const count = (n: number) => <span className="count">{n ? formatCount(n) : ""}</span>;

  return (
    <aside className="sidebar" aria-label="Sidebar">
      <div className="brand">
        <Logo size={24} />
        <span className="brand-name">TelePC</span>
        <button className="icon-btn" title="Hide sidebar" onClick={() => set({ sidebarCollapsed: true, sidebarOpen: false })}>
          <PanelLeft size={16} />
        </button>
      </div>

      <div className="nav-group">
        <NavItem route={{ name: "home" }} icon={<House size={16} />} label="Home" dropFolder="" trailing={count(lib.rootFiles.length)} />
        <NavItem route={{ name: "recents" }} icon={<Clock size={16} />} label="Recents" />
        {stats.favs > 0 && <NavItem route={{ name: "favourites" }} icon={<Star size={16} />} label="Favourites" trailing={count(stats.favs)} />}
      </div>

      <div className="nav-group" role="tree" aria-label="Folders">
        <div className="nav-label">
          Folders
          <button title="New folder" aria-label="New folder" onClick={() => promptNewFolder("")}>
            <Plus size={13} />
          </button>
        </div>
        {lib.roots.map((p) => (
          <TreeNode key={p} path={p} depth={0} />
        ))}
        {!lib.roots.length && (
          <button className="nav-item faint" onClick={() => promptNewFolder("")}>
            <Plus size={16} />
            <span className="label">New folder</span>
          </button>
        )}
      </div>

      {tags.length > 0 && (
        <div className="nav-group">
          <div className="nav-label">Tags</div>
          {tags.map((t) => (
            <NavItem
              key={t.name}
              route={{ name: "tag", tag: t.name }}
              icon={<span className="tag-dot" style={{ background: tagColor(t.name) }} />}
              label={t.name}
              trailing={count(t.folders.length)}
            />
          ))}
        </div>
      )}

      {saved.length > 0 && (
        <div className="nav-group">
          <div className="nav-label">Saved Searches</div>
          {saved.map((x) => (
            <NavItem
              key={x.id}
              route={{ name: "saved", id: x.id }}
              icon={<Bookmark size={16} />}
              label={x.name}
              trailing={
                <span
                  className="remove"
                  role="button"
                  title="Remove from the sidebar"
                  onClick={(e) => {
                    e.stopPropagation();
                    removeSaved(x.id);
                  }}
                >
                  <X size={12} />
                </span>
              }
            />
          ))}
        </div>
      )}

      <div className="nav-group">
        <NavItem
          route={{ name: "large" }}
          icon={<HardDrive size={16} />}
          label="Large Files"
          trailing={stats.large ? <span className="badge-red">{stats.large}</span> : undefined}
        />
        <NavItem route={{ name: "screenshots" }} icon={<ScanLine size={16} />} label="Screenshots" trailing={count(stats.screenshots)} />
        <NavItem
          route={{ name: "duplicates" }}
          icon={<Copy size={16} />}
          label="Duplicates"
          trailing={stats.dupBytes ? <span className="count green">{formatBytes(stats.dupBytes)}</span> : undefined}
        />
        <NavItem
          route={{ name: "cleanup" }}
          icon={<Sparkles size={16} />}
          label="Clean Up"
          trailing={stats.cleanBytes ? <span className="count green">{formatBytes(stats.cleanBytes)}</span> : undefined}
        />
        <NavItem route={{ name: "sources" }} icon={<ArrowDownToLine size={16} />} label="Downloaded From" trailing={count(stats.sources)} />
        <NavItem
          route={{ name: "trash" }}
          icon={<Trash2 size={16} />}
          label="Trash"
          trailing={lib.trash.length ? <span className="count">{formatBytes(totalSize(lib.trash))}</span> : undefined}
        />
      </div>

      <div className="sidebar-foot">
        <SyncStatus />
      </div>
    </aside>
  );
}

function SyncStatus() {
  const { online, syncing, syncCount, syncError, textIndex, phase } = useStore(
    useShallow((s) => ({ online: s.online, syncing: s.syncing, syncCount: s.syncCount, syncError: s.syncError, textIndex: s.textIndex, phase: s.phase })),
  );
  if (phase !== "ready") return null;
  let text = "Synced with Telegram";
  let cls = "status-dot";
  if (!online) {
    text = syncError ?? "Connecting to Telegram…";
    cls += " off";
  } else if (syncing) {
    text = syncCount ? `Syncing… ${formatCount(syncCount)} files` : "Syncing…";
    cls += " busy";
  } else if (syncError) {
    text = syncError;
    cls += " off";
  } else if (textIndex.running) {
    text = `Reading text in images ${textIndex.done + 1}/${textIndex.total}`;
    cls += " busy";
  }
  return (
    <div className="status-line" title={text}>
      <span className={cls} />
      <span className="ellipsis">{text}</span>
    </div>
  );
}
