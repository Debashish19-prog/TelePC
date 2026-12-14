import { cameraName, exposureLine, type FileMeta } from "../lib/meta";
import { ClipboardCopy, Download, ExternalLink, Eye, FolderInput, ScanText, Star, Trash2, Undo2 } from "lucide-react";
import { useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { folderLabel } from "../lib/folders";
import { formatBytes, formatDateTime, formatDuration, timeAgo } from "../lib/format";
import { typeLabel } from "../lib/kinds";
import { totalSize } from "../lib/search";
import type { FileRecord } from "../lib/types";
import {
  copyText, navigate, openDialog, openInTelegram, openPreview, readTextNow, restoreFiles, saveToDevice, toggleFavourite, trashFiles, missingText } from "../store/actions";
import { selectLibrary, useStore } from "../store/store";
import { visible } from "./FileViews";
import { AvatarStack, Thumb } from "./Thumb";

/** What the file says about itself: camera and exposure, where it was taken, album, pages… */
function MetaRows({ m }: { m: FileMeta }) {
  const camera = cameraName(m);
  const exposure = exposureLine(m);
  return (
    <>
      {camera && <Row label="Camera">{camera}</Row>}
      {m.ln && <Row label="Lens">{m.ln}</Row>}
      {exposure && <Row label="Exposure">{exposure}</Row>}
      {m.gp && (
        <Row label="Location">
          <a
            href={`https://www.openstreetmap.org/?mlat=${m.gp[0]}&mlon=${m.gp[1]}#map=15/${m.gp[0]}/${m.gp[1]}`}
            target="_blank"
            rel="noreferrer noopener"
            title="Open in OpenStreetMap"
          >
            {m.gp[0].toFixed(4)}, {m.gp[1].toFixed(4)}
          </a>
        </Row>
      )}
      {m.al && <Row label="Album">{m.al}</Row>}
      {m.ti && <Row label="Title">{m.ti}</Row>}
      {m.au && <Row label="Author">{m.au}</Row>}
      {m.pg ? <Row label="Pages">{m.pg}</Row> : null}
    </>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="detail-row">
      <span>{label}</span>
      <span>{children}</span>
    </div>
  );
}

function canReadText(f: FileRecord) {
  return (f.kind === "images" && !["svg", "heic", "heif"].includes(f.ext)) || f.ext === "pdf";
}

function Single({ f }: { f: FileRecord }) {
  const [reading, setReading] = useState(false);
  const open = () => openPreview(visible.ids.includes(f.id) ? visible.ids : [f.id], f.id);
  return (
    <>
      <div className="insp-preview" onDoubleClick={open} title="Double-click to preview">
        <Thumb file={f} variant="large" />
      </div>
      <div>
        <div className="insp-name">{f.name}</div>
        <div className="insp-kind">
          {typeLabel(f.name, f.mime)} · {formatBytes(f.size)}
        </div>
      </div>
      <div className="insp-actions">
        <button className="btn sm" onClick={open}>
          <Eye size={13} /> Open
        </button>
        <button className="btn sm" onClick={() => void saveToDevice([f.id])}>
          <Download size={13} /> Download
        </button>
        <button className="btn sm" title={f.fav ? "Remove from Favourites" : "Add to Favourites"} onClick={() => toggleFavourite([f.id])}>
          <Star size={13} fill={f.fav ? "#f5b301" : "none"} color={f.fav ? "#f5b301" : "currentColor"} />
        </button>
        {f.trashedAt ? (
          <button className="btn sm" onClick={() => restoreFiles([f.id])}>
            <Undo2 size={13} /> Put back
          </button>
        ) : (
          <button className="btn sm danger" title="Move to Trash" onClick={() => trashFiles([f.id])}>
            <Trash2 size={13} />
          </button>
        )}
      </div>
      <div className="insp-section">
        <h4>Details</h4>
        <Row label="Where">
          <a href="#" onClick={(e) => (e.preventDefault(), navigate({ name: "folder", path: f.folder }))}>
            {folderLabel(f.folder)}
          </a>
        </Row>
        {f.takenAt ? (
          <Row label={f.kind === "videos" ? "Recorded" : "Taken"}>{formatDateTime(f.takenAt)}</Row>
        ) : (
          <Row label="Created">{formatDateTime(f.createdAt)}</Row>
        )}
        <Row label="Added to TelePC">{formatDateTime(f.addedAt)}</Row>
        {f.openedAt && <Row label="Last opened">{timeAgo(f.openedAt)}</Row>}
        {f.width && f.height ? <Row label="Dimensions">{`${f.width} × ${f.height}`}</Row> : null}
        {f.duration ? <Row label="Duration">{formatDuration(f.duration)}</Row> : null}
        {f.meta && <MetaRows m={f.meta} />}
        {f.pieces && (
          <Row label="Stored as">
            {f.pieces.length + (f.missing ?? 0)} pieces in Telegram
          </Row>
        )}
        {f.source && (
          <Row label={f.source.kind === "telegram" ? "Forwarded from" : f.source.kind === "web" ? "Downloaded from" : "Made with"}>
            {f.source.url ? (
              <a href={f.source.url} target="_blank" rel="noreferrer noopener" title={f.source.url}>
                {f.source.name}
              </a>
            ) : (
              f.source.name
            )}
          </Row>
        )}
        {f.trashedAt && <Row label="In Trash since">{timeAgo(f.trashedAt)}</Row>}
      </div>
      {f.missing ? (
        <div className="insp-section">
          <div className="auth-warning" style={{ margin: 0, maxWidth: "none" }}>
            {missingText(f)}
          </div>
        </div>
      ) : null}
      {f.note && (
        <div className="insp-section">
          <h4>Note from Telegram</h4>
          <div className="recognized">{f.note}</div>
        </div>
      )}
      {canReadText(f) && (
        <div className="insp-section">
          <h4>
            Text in this file
            {f.text && (
              <button className="btn sm ghost" onClick={() => void copyText(f.text!, "Copied all the text in this file")}>
                <ClipboardCopy size={12} /> Copy
              </button>
            )}
          </h4>
          {f.text ? (
            <div className="recognized">{f.text}</div>
          ) : f.textChecked ? (
            <p className="faint" style={{ margin: 0 }}>No text found in this file.</p>
          ) : (
            <button
              className="btn sm"
              disabled={reading}
              onClick={async () => {
                setReading(true);
                await readTextNow(f.id);
                setReading(false);
              }}
            >
              <ScanText size={13} /> {reading ? "Reading text…" : "Read text now"}
            </button>
          )}
        </div>
      )}
      <button className="btn ghost sm" style={{ alignSelf: "flex-start" }} onClick={() => openInTelegram(f.id)}>
        <ExternalLink size={13} /> Open in Telegram
      </button>
    </>
  );
}

export function Inspector() {
  const { focused, selection } = useStore(useShallow((s) => ({ focused: s.focused, selection: s.selection })));
  const lib = useStore(selectLibrary);
  const ids = selection.length ? selection : focused !== undefined ? [focused] : [];
  const files = ids.map((id) => lib.byId.get(id)).filter((f): f is FileRecord => !!f);

  return (
    <aside className="inspector" aria-label="Details">
      {files.length === 0 && <div className="insp-empty">Select a file to see a preview and its details.</div>}
      {files.length === 1 && <Single f={files[0]} />}
      {files.length > 1 && (
        <>
          <div className="insp-preview">
            <AvatarStack files={files} total={files.length} max={5} />
          </div>
          <div>
            <div className="insp-name">{files.length} items</div>
            <div className="insp-kind">{formatBytes(totalSize(files))}</div>
          </div>
          <div className="insp-actions">
            <button className="btn sm" onClick={() => void saveToDevice(files.map((f) => f.id))}>
              <Download size={13} /> Download
            </button>
            <button className="btn sm" onClick={() => openDialog({ type: "move", ids: files.map((f) => f.id) })}>
              <FolderInput size={13} /> Move…
            </button>
            <button className="btn sm danger" onClick={() => trashFiles(files.map((f) => f.id))}>
              <Trash2 size={13} /> Trash
            </button>
          </div>
        </>
      )}
    </aside>
  );
}
