import { Check, ChevronDown, ChevronUp, FolderInput, Inbox } from "lucide-react";
import { useEffect, useRef, useState, type DragEvent } from "react";
import { formatBytes, plural, timeAgo } from "../lib/format";
import { keepInPlace, openDialog, openPreview } from "../store/actions";
import { selectLibrary, useStore } from "../store/store";
import { FILES_MIME } from "./dnd";
import { Thumb } from "./Thumb";

/**
 * Files that reached TelePC without a folder: ones you told the Telegram bot to
 * "Decide later", and anything posted or forwarded straight into the channel.
 * They float here until you drag them onto a folder, pick one with
 * "Move to…", or keep them where they are.
 */
export function InboxTray() {
  const lib = useStore(selectLibrary);
  const files = lib.inbox;
  const [open, setOpen] = useState(true);
  const seen = useRef(files.length);

  // Pop open when something new arrives.
  useEffect(() => {
    if (files.length > seen.current) setOpen(true);
    seen.current = files.length;
  }, [files.length]);

  if (!files.length) return null;
  const ids = files.map((f) => f.id);

  if (!open) {
    return (
      <button className="inbox-pill" onClick={() => setOpen(true)} title="Files waiting to be filed">
        <Inbox size={15} />
        Inbox <b>{files.length}</b>
        <ChevronUp size={14} />
      </button>
    );
  }

  const drag = (id: number) => (e: DragEvent) => {
    e.dataTransfer.setData(FILES_MIME, JSON.stringify([id]));
    e.dataTransfer.setData("text/plain", lib.byId.get(id)?.name ?? "file");
    e.dataTransfer.effectAllowed = "move";
  };

  return (
    <section className="inbox-tray" aria-label="Inbox">
      <div className="uploads-head">
        <Inbox size={16} color="var(--accent)" />
        <span className="spacer">
          {plural(files.length, "file")} to sort
          <small>Drag onto a folder, or pick one</small>
        </span>
        <button className="btn sm" onClick={() => openDialog({ type: "move", ids })} title="Move every Inbox file into one folder">
          File all…
        </button>
        <button className="icon-btn" aria-label="Collapse Inbox" onClick={() => setOpen(false)}>
          <ChevronDown size={15} />
        </button>
      </div>
      <div className="uploads-list">
        {files.slice(0, 200).map((f) => (
          <div
            key={f.id}
            className="up-row inbox-row"
            draggable
            onDragStart={drag(f.id)}
            onDoubleClick={() => openPreview(ids, f.id)}
            title="Drag onto a folder to file it"
          >
            <button className="inbox-thumb" onClick={() => openPreview(ids, f.id)} aria-label={`Preview ${f.name}`}>
              <Thumb file={f} variant="mini" />
            </button>
            <div className="up-text">
              <div className="up-name ellipsis">{f.name}</div>
              <div className="up-sub ellipsis">
                {formatBytes(f.size)}
                {f.source ? ` · from ${f.source.name}` : ""} · {timeAgo(f.addedAt)}
              </div>
            </div>
            <button className="icon-btn" title="Move to a folder…" aria-label={`Move ${f.name} to a folder`} onClick={() => openDialog({ type: "move", ids: [f.id] })}>
              <FolderInput size={15} />
            </button>
            <button className="icon-btn" title="Keep it at Home" aria-label={`Keep ${f.name} at Home`} onClick={() => keepInPlace([f.id])}>
              <Check size={15} />
            </button>
          </div>
        ))}
        {files.length > 200 && <div className="up-row up-sub">…and {files.length - 200} more. Use File all.</div>}
      </div>
    </section>
  );
}
