import { Ellipsis, FolderInput, FolderOpen, FolderPlus, Pencil, Plus, Tag, Trash2, FolderDown } from "lucide-react";
import { useState, type DragEvent, type MouseEvent } from "react";
import { baseName, parentOf, tagColor } from "../lib/folders";
import { formatBytes, formatCount, plural } from "../lib/format";
import {
  confirmDeleteFolder, moveFiles, moveFolder, navigate, openDialog, promptNewFolder, promptRenameFolder, downloadFolder } from "../store/actions";
import { selectLibrary, useStore } from "../store/store";
import { FILES_MIME, FOLDER_MIME } from "./dnd";
import { PopMenu, type MenuEntry } from "./PopMenu";
import { AvatarStack } from "./Thumb";

/** Accept dropped files (move them here) or folders (move the folder inside). */
export function useFolderDrop(target: string) {
  const [over, setOver] = useState(false);
  const accepts = (e: DragEvent) => e.dataTransfer.types.includes(FILES_MIME) || e.dataTransfer.types.includes(FOLDER_MIME);
  return {
    over,
    handlers: {
      onDragOver: (e: DragEvent) => {
        if (!accepts(e)) return;
        e.preventDefault();
        e.stopPropagation();
        e.dataTransfer.dropEffect = "move";
        setOver(true);
      },
      onDragLeave: () => setOver(false),
      onDrop: (e: DragEvent) => {
        setOver(false);
        if (!accepts(e)) return;
        e.preventDefault();
        e.stopPropagation();
        const ids = e.dataTransfer.getData(FILES_MIME);
        const folder = e.dataTransfer.getData(FOLDER_MIME);
        if (ids) moveFiles(JSON.parse(ids) as number[], target);
        else if (folder && folder !== target) moveFolder(folder, target);
      },
    },
  };
}

export function startFolderDrag(e: DragEvent, path: string) {
  e.stopPropagation();
  e.dataTransfer.setData(FOLDER_MIME, path);
  e.dataTransfer.setData("text/plain", baseName(path));
  e.dataTransfer.effectAllowed = "move";
}

export function folderMenu(path: string): MenuEntry[] {
  return [
    { label: "Open", icon: <FolderOpen size={15} />, onSelect: () => navigate({ name: "folder", path }) },
    { label: "New folder inside", icon: <FolderPlus size={15} />, onSelect: () => promptNewFolder(path) },
    "sep",
    { label: "Rename…", icon: <Pencil size={15} />, onSelect: () => promptRenameFolder(path) },
    { label: "Tags & colour…", icon: <Tag size={15} />, onSelect: () => openDialog({ type: "folder", path, focus: "tags" }) },
    { label: "Move to…", icon: <FolderInput size={15} />, onSelect: () => openDialog({ type: "move", ids: [], folder: path }) },
    { label: "Download as zip", icon: <FolderDown size={15} />, onSelect: () => void downloadFolder(path) },
    "sep",
    { label: "Delete folder…", icon: <Trash2 size={15} />, danger: true, onSelect: () => confirmDeleteFolder(path) },
  ];
}

export function TagChip({ tag, onRemove }: { tag: string; onRemove?: () => void }) {
  return (
    <span className="tag-chip" style={{ "--tag": tagColor(tag) } as React.CSSProperties}>
      <button
        className="tag-chip-label"
        title={`Show everything tagged #${tag}`}
        onClick={(e) => {
          e.stopPropagation();
          navigate({ name: "tag", tag });
        }}
      >
        #{tag}
      </button>
      {onRemove && (
        <button
          className="tag-chip-x"
          aria-label={`Remove tag ${tag}`}
          onClick={(e) => {
            e.stopPropagation();
            onRemove();
          }}
        >
          ×
        </button>
      )}
    </span>
  );
}

function summary(total: number, bytes: number, folders: number): string {
  if (total) return `${formatCount(total)} ${total === 1 ? "item" : "items"} · ${formatBytes(bytes)}`;
  if (folders) return plural(folders, "folder");
  return "Empty";
}

export function FolderCard({ path, showParent = false }: { path: string; showParent?: boolean }) {
  const node = useStore((s) => selectLibrary(s).folders.get(path));
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const drop = useFolderDrop(path);
  if (!node) return null;
  const open = () => navigate({ name: "folder", path });
  const openMenu = (e: MouseEvent, anchor?: DOMRect) => {
    e.preventDefault();
    e.stopPropagation();
    setMenu(anchor ? { x: anchor.right - 200, y: anchor.bottom + 6 } : { x: e.clientX, y: e.clientY });
  };
  const parent = parentOf(path);
  return (
    <div
      className={`folder-card c-${node.color}${node.tags.length ? " has-tags" : ""}${drop.over ? " drop-target" : ""}`}
      role="button"
      tabIndex={0}
      title={path}
      aria-label={`${node.name} folder, ${summary(node.total, node.bytes, node.children.length)}`}
      draggable
      onDragStart={(e) => startFolderDrag(e, path)}
      onClick={open}
      onKeyDown={(e) => e.key === "Enter" && open()}
      onContextMenu={(e) => openMenu(e)}
      {...drop.handlers}
    >
      <span className="back" />
      <span className="front">
        <span className="fc-head">
          <span className="fc-label ellipsis">{node.name}</span>
          <button className="dots-btn" aria-label={`${node.name} options`} onClick={(e) => openMenu(e, e.currentTarget.getBoundingClientRect())}>
            <Ellipsis size={14} />
          </button>
        </span>
        {showParent && parent && <span className="fc-parent ellipsis">in {parent}</span>}
        {node.tags.length > 0 && (
          <span className="fc-tags">
            {node.tags.slice(0, 3).map((t) => (
              <TagChip key={t} tag={t} />
            ))}
            {node.tags.length > 3 && <span className="faint">+{node.tags.length - 3}</span>}
          </span>
        )}
        <span className="rule" />
        <span className="fc-foot">
          <AvatarStack files={node.recent} total={node.total} />
          <span className="ellipsis">{summary(node.total, node.bytes, node.children.length)}</span>
        </span>
      </span>
      {menu && <PopMenu anchor={menu} items={folderMenu(path)} onClose={() => setMenu(null)} />}
    </div>
  );
}

export function AddFolderCard({ parent }: { parent: string }) {
  return (
    <button className="add-folder-card" onClick={() => promptNewFolder(parent)}>
      <Plus size={20} />
      New folder
    </button>
  );
}
