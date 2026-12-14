import {
  CircleAlert, CircleCheck, ClipboardCopy, Download, ExternalLink, Eye, FolderInput, FolderOpen, House, LogOut, Pencil, RotateCw,
  Search, Settings, Star, Trash2, Undo2, X, ChevronDown, ChevronUp,
} from "lucide-react";
import { memo, useEffect, useMemo, useState } from "react";
import {
  baseName, cleanName, cleanTag, COLOR_INK, COLOR_LABEL, FOLDER_COLORS, folderLabel, isWithin, joinPath, sameTag, tagColor,
} from "../lib/folders";
import { formatBytes, plural, timeAgo } from "../lib/format";
import type { FolderColor } from "../lib/types";
import { totalSize } from "../lib/search";
import { uploadSpeed } from "../telegram/upload";
import {
  addFromUrl, cancelUpload, clearFinishedUploads, closeDialog, copyText, createFolder, deleteForever, logout, moveFiles, moveFolder,
  navigate, openDialog, openInTelegram, openPreview, promptRename, renameFolder, restoreFiles, retryUpload, saveToDevice, setFolderColor,
  setFolderTags, showInTelePC, toggleFavourite, trashFiles,
} from "../store/actions";
import { get, selectLibrary, set, useStore, type UploadTask } from "../store/store";
import { visible } from "./FileViews";
import { FolderGlyph } from "./Icons";
import { PopMenu, type MenuEntry } from "./PopMenu";
import { Thumb } from "./Thumb";
import { MOD } from "./TopBar";

// ---------------------------------------------------------------------------

export function ContextMenu() {
  const menu = useStore((s) => s.menu);
  const lib = useStore(selectLibrary);
  const route = useStore((s) => s.route);
  if (!menu) return null;
  const files = menu.ids.map((id) => lib.byId.get(id)).filter((f) => !!f);
  if (!files.length) return null;
  const ids = files.map((f) => f.id);
  const one = files.length === 1 ? files[0] : undefined;
  const inTrash = files.every((f) => f.trashedAt);
  const allFav = files.every((f) => f.fav);
  const close = () => set({ menu: undefined });

  const items: MenuEntry[] = [];
  if (one) {
    items.push({ label: "Open", icon: <Eye size={15} />, onSelect: () => openPreview(visible.ids.includes(one.id) ? visible.ids : [one.id], one.id) });
    if (!(route.name === "folder" && route.path === one.folder)) {
      items.push({ label: inTrash ? "Show in Trash" : `Show in ${baseName(one.folder)}`, icon: <FolderOpen size={15} />, onSelect: () => showInTelePC(one.id) });
    }
  }
  items.push({ label: one ? "Download" : `Download ${files.length} items`, icon: <Download size={15} />, onSelect: () => void saveToDevice(ids) });
  if (one?.text) items.push({ label: "Copy text", icon: <ClipboardCopy size={15} />, onSelect: () => void copyText(one.text!, "Copied all the text in this file") });
  if (!inTrash) {
    items.push("sep");
    items.push({ label: allFav ? "Remove from Favourites" : "Add to Favourites", icon: <Star size={15} />, onSelect: () => toggleFavourite(ids) });
    if (one) items.push({ label: "Rename…", icon: <Pencil size={15} />, onSelect: () => promptRename(one.id) });
    items.push({ label: "Move to…", icon: <FolderInput size={15} />, onSelect: () => openDialog({ type: "move", ids }) });
  }
  if (one) items.push({ label: "Open in Telegram", icon: <ExternalLink size={15} />, onSelect: () => openInTelegram(one.id) });
  items.push("sep");
  if (inTrash) {
    items.push({ label: "Put Back", icon: <Undo2 size={15} />, onSelect: () => restoreFiles(ids) });
    items.push({
      label: "Delete Immediately…",
      icon: <Trash2 size={15} />,
      danger: true,
      onSelect: () =>
        openDialog({
          type: "confirm",
          title: `Delete ${one ? `“${one.name}”` : plural(ids.length, "item")}?`,
          message: "This removes it from your Telegram channel. You can't undo this.",
          confirm: "Delete",
          danger: true,
          onConfirm: () => void deleteForever(ids),
        }),
    });
  } else {
    items.push({ label: "Move to Trash", icon: <Trash2 size={15} />, danger: true, hint: "⌫", onSelect: () => trashFiles(ids) });
  }
  return <PopMenu anchor={{ x: menu.x, y: menu.y }} items={items} onClose={close} />;
}

// ---------------------------------------------------------------------------

function PromptDialog({ d }: { d: Extract<NonNullable<ReturnType<typeof get>["dialog"]>, { type: "prompt" }> }) {
  const [value, setValue] = useState(d.initial ?? "");
  const submit = () => {
    if (!value.trim()) return;
    closeDialog();
    d.onSubmit(value.trim());
  };
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <h3>{d.title}</h3>
      {d.message && <p>{d.message}</p>}
      <input
        className="input"
        autoFocus
        value={value}
        placeholder={d.placeholder}
        onChange={(e) => setValue(e.target.value)}
        onFocus={(e) => {
          const dot = e.target.value.lastIndexOf(".");
          e.target.setSelectionRange(0, dot > 0 ? dot : e.target.value.length);
        }}
      />
      <div className="actions">
        <button type="button" className="btn" onClick={closeDialog}>
          Cancel
        </button>
        <button type="submit" className="btn primary" disabled={!value.trim()}>
          {d.confirm}
        </button>
      </div>
    </form>
  );
}

/** Every folder in tree order, as [path, depth]. */
function folderTree(): [string, number][] {
  const lib = selectLibrary(get());
  const out: [string, number][] = [];
  const walk = (paths: string[], depth: number) => {
    for (const p of paths) {
      out.push([p, depth]);
      walk(lib.folders.get(p)?.children ?? [], depth + 1);
    }
  };
  walk(lib.roots, 0);
  return out;
}

function MoveDialog({ ids, folder }: { ids: number[]; folder?: string }) {
  const lib = useStore(selectLibrary);
  // A folder can't move into itself or anything inside it.
  const tree = useMemo(() => folderTree().filter(([p]) => !folder || !isWithin(p, folder)), [folder]);
  const [pick, setPick] = useState<string>("");
  const [newName, setNewName] = useState("");
  const what = folder ? `“${baseName(folder)}”` : plural(ids.length, "item");
  const apply = (target: string) => {
    closeDialog();
    if (folder) moveFolder(folder, target);
    else moveFiles(ids, target);
  };
  const submit = () => {
    const name = cleanName(newName);
    if (name) {
      const made = createFolder(joinPath(pick, name), { open: false });
      if (made) apply(made);
    } else apply(pick);
  };
  return (
    <div>
      <h3>Move {what}</h3>
      <p>Choose where it should go.</p>
      <div className="folder-pick" role="listbox" aria-label="Folders">
        <button role="option" aria-selected={pick === ""} className={pick === "" ? "on" : ""} onClick={() => setPick("")} onDoubleClick={() => apply("")}>
          <House size={15} />
          Home <span className="faint">(top level)</span>
        </button>
        {tree.map(([p, depth]) => {
          const node = lib.folders.get(p);
          return (
            <button key={p} role="option" aria-selected={pick === p} className={pick === p ? "on" : ""} onClick={() => setPick(p)} onDoubleClick={() => apply(p)}>
              <span style={{ width: 8 + depth * 16, flex: "none" }} />
              <FolderGlyph color={node ? COLOR_INK[node.color] : undefined} />
              <span className="ellipsis">{baseName(p)}</span>
            </button>
          );
        })}
      </div>
      <div className="field" style={{ marginTop: 12 }}>
        <label>Or make a new folder inside {folderLabel(pick)}</label>
        <input className="input" value={newName} placeholder="New folder name" onChange={(e) => setNewName(e.target.value)} onKeyDown={(e) => e.key === "Enter" && submit()} />
      </div>
      <div className="actions">
        <button className="btn" onClick={closeDialog}>
          Cancel
        </button>
        <button className="btn primary" onClick={submit}>
          Move here
        </button>
      </div>
    </div>
  );
}

/** Folder settings: name, colour and tags. */
function FolderDialog({ path, focus }: { path: string; focus?: "tags" }) {
  const lib = useStore(selectLibrary);
  const node = lib.folders.get(path);
  const [name, setName] = useState(node?.name ?? "");
  const [color, setColor] = useState<FolderColor>(node?.color ?? "lavender");
  const [tags, setTags] = useState<string[]>(node?.tags ?? []);
  const [draft, setDraft] = useState("");
  if (!node) return null;
  const known = [...lib.tags.values()].map((t) => t.name).filter((t) => !tags.some((x) => sameTag(x, t)));
  const addTag = (raw: string) => {
    const t = cleanTag(raw);
    if (t && !tags.some((x) => sameTag(x, t))) setTags([...tags, t]);
    setDraft("");
  };
  const save = () => {
    const pending = cleanTag(draft);
    const finalTags = pending && !tags.some((x) => sameTag(x, pending)) ? [...tags, pending] : tags;
    closeDialog();
    if (color !== node.color) setFolderColor(path, color);
    if (finalTags.join("\u0000") !== node.tags.join("\u0000")) setFolderTags(path, finalTags);
    if (cleanName(name) && cleanName(name) !== node.name) renameFolder(path, name);
  };
  const suggestions = known.filter((t) => !draft || t.toLowerCase().includes(draft.toLowerCase())).slice(0, 10);
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
    >
      <h3>Folder settings</h3>
      <div className="field">
        <label htmlFor="folder-name">Name</label>
        <input id="folder-name" className="input" value={name} autoFocus={focus !== "tags"} onChange={(e) => setName(e.target.value)} />
      </div>
      <div className="field">
        <label>Colour</label>
        <div className="swatch-row" role="radiogroup" aria-label="Folder colour">
          {FOLDER_COLORS.map((c) => (
            <button
              type="button"
              key={c}
              role="radio"
              aria-checked={color === c}
              aria-label={COLOR_LABEL[c]}
              title={COLOR_LABEL[c]}
              className={`swatch${color === c ? " on" : ""}`}
              style={{ background: COLOR_INK[c] }}
              onClick={() => setColor(c)}
            />
          ))}
        </div>
      </div>
      <div className="field">
        <label htmlFor="folder-tags">Tags</label>
        <div className="tag-input" onClick={() => document.getElementById("folder-tags")?.focus()}>
          {tags.map((t) => (
            <span key={t} className="tag-chip" style={{ "--tag": tagColor(t) } as React.CSSProperties}>
              <span className="tag-chip-label">#{t}</span>
              <button type="button" className="tag-chip-x" aria-label={`Remove ${t}`} onClick={() => setTags(tags.filter((x) => x !== t))}>
                ×
              </button>
            </span>
          ))}
          <input
            id="folder-tags"
            value={draft}
            autoFocus={focus === "tags"}
            placeholder={tags.length ? "Add another…" : "Images, Work, Travel… press Enter"}
            onChange={(e) => {
              const v = e.target.value;
              if (/[,]/.test(v)) v.split(",").slice(0, -1).forEach(addTag);
              setDraft(v.includes(",") ? v.slice(v.lastIndexOf(",") + 1) : v);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" && draft.trim()) {
                e.preventDefault();
                addTag(draft);
              } else if (e.key === "Backspace" && !draft && tags.length) {
                setTags(tags.slice(0, -1));
              }
            }}
          />
        </div>
        {suggestions.length > 0 && (
          <div className="tag-suggest">
            {suggestions.map((t) => (
              <button type="button" key={t} className="tag-chip add" style={{ "--tag": tagColor(t) } as React.CSSProperties} onClick={() => addTag(t)}>
                + #{t}
              </button>
            ))}
          </div>
        )}
      </div>
      <div className="actions">
        <button type="button" className="btn" onClick={closeDialog}>
          Cancel
        </button>
        <button type="submit" className="btn primary">
          Save
        </button>
      </div>
    </form>
  );
}

function LinkDialog() {
  const [url, setUrl] = useState("");
  const valid = /^https?:\/\/\S+\.\S+/.test(url.trim());
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (!valid) return;
        closeDialog();
        addFromUrl(url.trim());
      }}
    >
      <h3>Add from a link</h3>
      <p>Telegram downloads the file for you and saves it to TelePC, so this works even for sites that block downloads from other web pages. Up to about 20 MB for most links.</p>
      <input className="input" autoFocus placeholder="https://…" value={url} onChange={(e) => setUrl(e.target.value)} />
      <div className="actions">
        <button type="button" className="btn" onClick={closeDialog}>
          Cancel
        </button>
        <button type="submit" className="btn primary" disabled={!valid}>
          Add
        </button>
      </div>
    </form>
  );
}

export function Dialogs() {
  const d = useStore((s) => s.dialog);
  useEffect(() => {
    if (!d) return;
    const key = (e: KeyboardEvent) => e.key === "Escape" && closeDialog();
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [d]);
  if (!d) return null;
  return (
    <>
      <div className="scrim" onClick={closeDialog} />
      <div className="modal" role="dialog" aria-modal="true">
        {d.type === "prompt" && <PromptDialog d={d} />}
        {d.type === "move" && <MoveDialog ids={d.ids} folder={d.folder} />}
        {d.type === "folder" && <FolderDialog path={d.path} focus={d.focus} />}
        {d.type === "link" && <LinkDialog />}
        {d.type === "confirm" && (
          <div>
            <h3>{d.title}</h3>
            <p>{d.message}</p>
            <div className="actions">
              <button className="btn" onClick={closeDialog} autoFocus>
                Cancel
              </button>
              <button
                className={`btn ${d.danger ? "danger solid" : "primary"}`}
                onClick={() => {
                  closeDialog();
                  d.onConfirm();
                }}
              >
                {d.confirm}
              </button>
            </div>
          </div>
        )}
      </div>
    </>
  );
}

// ---------------------------------------------------------------------------

/** Upload speed over the last few seconds, refreshed once a second while something is uploading. */
function useUploadSpeed(active: boolean): number | null {
  const [speed, setSpeed] = useState<number | null>(null);
  useEffect(() => {
    if (!active) {
      setSpeed(null);
      return;
    }
    const tick = () => setSpeed(uploadSpeed());
    tick();
    const t = setInterval(tick, 1000);
    return () => clearInterval(t);
  }, [active]);
  return speed;
}

/** One row; unchanged rows skip re-rendering while the others report progress. */
const UploadRow = memo(function UploadRow({ t }: { t: UploadTask }) {
  return (
    <div className="up-row">
      <div className="up-text">
        <div className="up-name ellipsis" title={t.name}>
          {t.name}
        </div>
        <div className={`up-sub${t.status === "error" ? " err" : ""} ellipsis`}>
          {t.status === "queued" && `Waiting · ${folderLabel(t.folder)}`}
          {t.status === "preparing" && "Checking file contents…"}
          {t.status === "uploading" && `${Math.round(t.progress * 100)}% · ${formatBytes(t.size)} to ${folderLabel(t.folder)}`}
          {t.status === "done" && `Added to ${folderLabel(t.folder)}`}
          {t.status === "skipped" && (t.error ?? "Skipped")}
          {t.status === "cancelled" && "Cancelled"}
          {t.status === "error" && (t.error ?? "Upload failed")}
        </div>
        {["preparing", "uploading"].includes(t.status) && (
          <div className="up-bar">
            <i style={{ width: `${Math.round(t.progress * 100)}%` }} />
          </div>
        )}
      </div>
      {["queued", "preparing", "uploading"].includes(t.status) && (
        <button className="icon-btn" aria-label={`Cancel ${t.name}`} onClick={() => cancelUpload(t.id)}>
          <X size={14} />
        </button>
      )}
      {t.status === "error" && (t.file || t.url) && (
        <button className="icon-btn" aria-label={`Retry ${t.name}`} onClick={() => retryUpload(t.id)}>
          <RotateCw size={14} />
        </button>
      )}
    </div>
  );
});

export function Uploads() {
  const uploads = useStore((s) => s.uploads);
  const collapsed = useStore((s) => s.uploadsCollapsed);
  const active = uploads.filter((t) => ["queued", "preparing", "uploading"].includes(t.status));
  const speed = useUploadSpeed(active.some((t) => t.status === "uploading"));
  if (!uploads.length) return null;
  const failed = uploads.filter((t) => t.status === "error").length;
  const skipped = uploads.filter((t) => t.status === "skipped").length;
  const added = uploads.filter((t) => t.status === "done").length;
  const title = active.length
    ? `Uploading ${plural(active.length, "file")}…`
    : failed
      ? `${plural(failed, "upload")} failed`
      : skipped && !added
        ? `${plural(skipped, "file")} already in TelePC`
        : `Added ${plural(added, "file")}${skipped ? ` · ${skipped} already there` : ""}`;
  return (
    <div className="uploads" role="status">
      <div className="uploads-head">
        {active.length ? <span className="spinner" /> : failed ? <CircleAlert size={16} color="var(--red)" /> : <CircleCheck size={16} color="var(--green)" />}
        <span className="spacer">
          {title}
          {active.length > 0 && speed !== null && <span className="up-speed">{formatBytes(speed)}/s</span>}
        </span>
        <button className="icon-btn" aria-label={collapsed ? "Expand" : "Collapse"} onClick={() => set({ uploadsCollapsed: !collapsed })}>
          {collapsed ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
        </button>
        {!active.length && (
          <button className="icon-btn" aria-label="Dismiss" onClick={clearFinishedUploads}>
            <X size={15} />
          </button>
        )}
      </div>
      {!collapsed && (
        <div className="uploads-list">
          {uploads.map((t) => (
            <UploadRow key={t.id} t={t} />
          ))}
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------

export function SelectionBar() {
  const selection = useStore((s) => s.selection);
  const selecting = useStore((s) => s.selecting);
  const lib = useStore(selectLibrary);
  if (selection.length < 2 && !selecting) return null;
  const files = selection.map((id) => lib.byId.get(id)).filter((f) => !!f);
  const inTrash = files.length > 0 && files.every((f) => f.trashedAt);
  const ids = files.map((f) => f.id);
  return (
    <div className="selection-bar" role="toolbar" aria-label="Selection">
      <span className="sb-count">
        {files.length} selected<small>{formatBytes(totalSize(files))}</small>
      </span>
      {!!files.length && !inTrash && (
        <>
          <button onClick={() => void saveToDevice(ids)}>
            <Download size={14} /> Download
          </button>
          <button onClick={() => openDialog({ type: "move", ids })}>
            <FolderInput size={14} /> Move
          </button>
          <button onClick={() => toggleFavourite(ids)}>
            <Star size={14} /> Favourite
          </button>
          <button className="danger" onClick={() => trashFiles(ids)}>
            <Trash2 size={14} /> Trash
          </button>
        </>
      )}
      {inTrash && (
        <>
          <button onClick={() => restoreFiles(ids)}>
            <Undo2 size={14} /> Put back
          </button>
          <button className="danger" onClick={() => void deleteForever(ids)}>
            <Trash2 size={14} /> Delete
          </button>
        </>
      )}
      <button onClick={() => set({ selection: visible.ids, selecting: true })}>Select all</button>
      <button aria-label="Stop selecting (Esc)" title="Stop selecting (Esc)" onClick={() => set({ selection: [], selecting: false })}>
        <X size={15} />
      </button>
    </div>
  );
}

// ---------------------------------------------------------------------------

export function Toasts() {
  const toasts = useStore((s) => s.toasts);
  return (
    <div className="toasts" aria-live="polite">
      {toasts.map((t) => (
        <div key={t.id} className={`toast${t.tone === "error" ? " error" : ""}`}>
          <span>{t.text}</span>
          {t.action && (
            <button
              onClick={() => {
                t.action!.run();
                set({ toasts: get().toasts.filter((x) => x.id !== t.id) });
              }}
            >
              {t.action.label}
            </button>
          )}
        </div>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------------------

export function RecentPopover() {
  const open = useStore((s) => s.recentOpen);
  const lib = useStore(selectLibrary);
  useEffect(() => {
    if (!open) return;
    const close = (e: PointerEvent) => {
      if (!(e.target as HTMLElement).closest(".popover")) set({ recentOpen: false });
    };
    const key = (e: KeyboardEvent) => e.key === "Escape" && set({ recentOpen: false });
    const t = setTimeout(() => window.addEventListener("pointerdown", close), 0);
    window.addEventListener("keydown", key);
    return () => {
      clearTimeout(t);
      window.removeEventListener("pointerdown", close);
      window.removeEventListener("keydown", key);
    };
  }, [open]);
  if (!open) return null;
  const recent = [...lib.live].sort((a, b) => b.addedAt - a.addedAt).slice(0, 10);
  const ids = recent.map((f) => f.id);
  const done = () => set({ recentOpen: false });
  return (
    <div className="popover" style={{ top: 58, right: 16 }} role="dialog" aria-label="Recent downloads">
      <div className="popover-head">
        Recent Downloads
        <button onClick={() => (done(), navigate({ name: "recents" }))}>See all</button>
      </div>
      {recent.length === 0 && <div className="faint" style={{ padding: "6px 14px 10px" }}>Nothing in Downloads yet.</div>}
      {recent.map((f) => (
        <button key={f.id} className="pop-row" onClick={() => (done(), openPreview(ids, f.id))}>
          <Thumb file={f} variant="mini" />
          <span style={{ minWidth: 0 }}>
            <div className="pr-name ellipsis">{f.name}</div>
            <div className="pr-sub">
              {timeAgo(f.addedAt)} · {formatBytes(f.size)}
            </div>
          </span>
        </button>
      ))}
      <div className="pop-sep" />
      <button className="pop-item" onClick={() => set({ recentOpen: false, quick: true })}>
        <Search size={15} /> Quick Search <span className="kb">{MOD} K</span>
      </button>
      <button className="pop-item" onClick={() => (done(), openInTelegram())}>
        <ExternalLink size={15} /> Open channel in Telegram
      </button>
      <button className="pop-item" onClick={() => set({ recentOpen: false, settingsOpen: true })}>
        <Settings size={15} /> Settings… <span className="kb">{MOD} ,</span>
      </button>
      <button
        className="pop-item"
        onClick={() => {
          done();
          openDialog({
            type: "confirm",
            title: "Sign out of TelePC?",
            message: "Your files stay in your Telegram channel. You'll need to sign in again to see them here.",
            confirm: "Sign out",
            onConfirm: () => void logout(),
          });
        }}
      >
        <LogOut size={15} /> Sign out
      </button>
    </div>
  );
}

export function DropZone() {
  const dragging = useStore((s) => s.dragging);
  const route = useStore((s) => s.route);
  if (!dragging) return null;
  const target = route.name === "folder" ? baseName(route.path) : "Home";
  return (
    <div className="dropzone">
      <div>
        Drop to add to {target}
        <small>Files are uploaded to your private TelePC channel in Telegram</small>
      </div>
    </div>
  );
}
