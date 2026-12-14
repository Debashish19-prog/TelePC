import { fileDate } from "../lib/search";
import { ChevronLeft, ChevronRight, Download, ExternalLink, FolderOpen, Play, Star, Trash2, X } from "lucide-react";
import { useEffect, useState } from "react";
import { formatBytes, formatDateTime } from "../lib/format";
import { isTextLike, typeLabel } from "../lib/kinds";
import { looksLikePdf } from "../lib/safeMime";
import type { FileRecord } from "../lib/types";
import {
  getFileBlob, getFileUrl, markOpened, openInTelegram, saveToDevice, showInTelePC, toggleFavourite, trashFiles,
} from "../store/actions";
import { playQueue } from "../store/player";
import { selectLibrary, set, useStore } from "../store/store";
import { canStream, streamUrl } from "../store/stream";
import { Thumb } from "./Thumb";

const BROWSER_IMAGES = ["jpg", "jpeg", "png", "gif", "webp", "svg", "avif", "bmp", "ico"];
const BROWSER_VIDEO = ["mp4", "webm", "mov", "m4v", "ogv"];

/**
 * A PDF shows in a frame, and a frame of a blob: URL belongs to this site. The type the file
 * claims can't be trusted (safeMime.ts), so the frame only ever gets "application/pdf", which
 * the browser's PDF viewer draws and never runs as a page, and only if the bytes are a PDF.
 */
async function pdfUrl(id: number): Promise<string> {
  const blob = await getFileBlob(id);
  if (!(await looksLikePdf(blob))) throw new Error("it isn't a real PDF inside. Download it if you trust where it came from.");
  return URL.createObjectURL(new Blob([blob], { type: "application/pdf" }));
}

/**
 * SVG pictures can hold script. An <img> never runs it, but "Open image in new tab" on a blob:
 * URL would, as this site. A data: URL opens with no site of its own, so it is safe either way.
 */
function svgDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error ?? new Error("Couldn't read the picture"));
    reader.readAsDataURL(new Blob([blob], { type: "image/svg+xml" }));
  });
}

/**
 * Fits the image inside the window (never enlarging small images). If the
 * picture is bigger than the window, clicking shows it at 100% with scrolling.
 */
function FitImage({ src, alt }: { src: string; alt: string }) {
  const [zoomed, setZoomed] = useState(false);
  const [canZoom, setCanZoom] = useState(false);
  if (zoomed) {
    return (
      <div className="preview-zoom" onClick={() => setZoomed(false)} title="Click to fit to window">
        <img src={src} alt={alt} draggable={false} />
      </div>
    );
  }
  return (
    <>
      <img
        src={src}
        alt={alt}
        draggable={false}
        className={canZoom ? "zoomable" : undefined}
        title={canZoom ? "Click to view at 100%" : undefined}
        onLoad={(e) => {
          const img = e.currentTarget;
          setCanZoom(img.naturalWidth > img.clientWidth + 2 || img.naturalHeight > img.clientHeight + 2);
        }}
        onClick={() => canZoom && setZoomed(true)}
      />
      {canZoom && <span className="preview-zoom-hint">Click to view at 100%</span>}
    </>
  );
}

function Body({ f }: { f: FileRecord }) {
  const progress = useStore((s) => s.downloading[f.id]);
  const [url, setUrl] = useState<string>();
  const [text, setText] = useState<string>();
  const [error, setError] = useState<string>();
  const wantsText = isTextLike(f.name, f.mime) && f.ext !== "html" && f.ext !== "htm";
  const previewable =
    BROWSER_IMAGES.includes(f.ext) || BROWSER_VIDEO.includes(f.ext) || f.ext === "pdf" || wantsText;
  // Videos stream, so their size doesn't matter. Everything else downloads in full first.
  const streams = BROWSER_VIDEO.includes(f.ext) && canStream();
  const tooBig = f.size > 1.5e9 && !streams;

  useEffect(() => {
    let alive = true;
    let made: string | undefined; // an object URL this preview made, freed when it closes
    setUrl(undefined);
    setText(undefined);
    setError(undefined);
    if (!previewable || tooBig) return;
    const streamed = BROWSER_VIDEO.includes(f.ext) ? streamUrl(f.id) : undefined;
    if (streamed) {
      setUrl(streamed);
      return;
    }
    const fail = (e: Error) => alive && setError(e.message);
    if (wantsText) {
      getFileBlob(f.id)
        .then((b) => b.slice(0, 2_000_000).text())
        .then((t) => alive && setText(t))
        .catch(fail);
    } else if (f.ext === "pdf") {
      pdfUrl(f.id)
        .then((u) => {
          if (!alive) return URL.revokeObjectURL(u);
          made = u;
          setUrl(u);
        })
        .catch(fail);
    } else if (f.ext === "svg") {
      getFileBlob(f.id)
        .then(svgDataUrl)
        .then((u) => alive && setUrl(u))
        .catch(fail);
    } else {
      getFileUrl(f.id)
        .then((u) => alive && setUrl(u))
        .catch(fail);
    }
    return () => {
      alive = false;
      if (made) URL.revokeObjectURL(made);
    };
  }, [f.id, previewable, wantsText, tooBig, f.ext]);

  if (f.kind === "music") {
    // Songs play in the music player, not inside the preview.
    return (
      <div className="preview-other">
        <Thumb file={f} variant="large" />
        <button
          className="btn primary lg"
          onClick={() => {
            set({ preview: undefined });
            playQueue([f.id], f.id, "Preview");
          }}
        >
          <Play size={15} fill="currentColor" /> Play
        </button>
      </div>
    );
  }
  if (error) {
    return (
      <div className="preview-other">
        <Thumb file={f} variant="large" />
        <div>Couldn't load this file: {error}</div>
      </div>
    );
  }
  if (!previewable || tooBig) {
    return (
      <div className="preview-other">
        <Thumb file={f} variant="large" />
        <div style={{ color: "rgba(255,255,255,.75)" }}>No preview for this kind of file.</div>
        <button className="btn" onClick={() => void saveToDevice([f.id])}>
          <Download size={14} /> Download {formatBytes(f.size)}
        </button>
      </div>
    );
  }
  if (!url && text === undefined) {
    return (
      <div className="preview-loading">
        <Thumb file={f} variant="large" />
        <div className="bar">
          <i style={{ width: `${Math.round((progress ?? 0) * 100)}%` }} />
        </div>
        <span>Downloading from Telegram… {progress ? `${Math.round(progress * 100)}%` : ""}</span>
      </div>
    );
  }
  if (text !== undefined) return <pre>{text}</pre>;
  if (BROWSER_IMAGES.includes(f.ext)) return <FitImage key={url} src={url!} alt={f.name} />;
  if (BROWSER_VIDEO.includes(f.ext)) return <video src={url} controls autoPlay playsInline />;
  return <iframe src={url} title={f.name} />;
}

export function Preview() {
  const preview = useStore((s) => s.preview);
  const lib = useStore(selectLibrary);
  if (!preview) return null;
  const ids = preview.ids.filter((id) => lib.byId.has(id));
  const index = Math.min(preview.index, ids.length - 1);
  const f = lib.byId.get(ids[index]);
  if (!f) return null;
  const go = (d: number) => {
    const next = (index + d + ids.length) % ids.length;
    set({ preview: { ids, index: next }, focused: ids[next] });
    markOpened(ids[next]);
  };
  const close = () => set({ preview: undefined });

  return (
    <div className="preview" role="dialog" aria-label={`Preview of ${f.name}`} onKeyDown={(e) => {
      if (e.key === "ArrowLeft") go(-1);
      if (e.key === "ArrowRight") go(1);
    }}>
      <div className="preview-bar">
        <button className="icon-btn" aria-label="Close preview" onClick={close}>
          <X size={18} />
        </button>
        <div className="title ellipsis">
          {f.name}
          <small>
            {typeLabel(f.name, f.mime)} · {formatBytes(f.size)} · {formatDateTime(fileDate(f))}
            {ids.length > 1 ? ` · ${index + 1} of ${ids.length}` : ""}
          </small>
        </div>
        <button className="icon-btn" title="Show in TelePC" onClick={() => showInTelePC(f.id)}>
          <FolderOpen size={17} />
        </button>
        <button className="icon-btn" title="Download" onClick={() => void saveToDevice([f.id])}>
          <Download size={17} />
        </button>
        <button className="icon-btn" title="Open in Telegram" onClick={() => openInTelegram(f.id)}>
          <ExternalLink size={17} />
        </button>
        <button className="icon-btn" title={f.fav ? "Remove from Favourites" : "Add to Favourites"} onClick={() => toggleFavourite([f.id])}>
          <Star size={17} fill={f.fav ? "#f5b301" : "none"} color={f.fav ? "#f5b301" : "currentColor"} />
        </button>
        {!f.trashedAt && (
          <button
            className="icon-btn"
            title="Move to Trash"
            onClick={() => {
              trashFiles([f.id]);
              if (ids.length > 1) set({ preview: { ids: ids.filter((x) => x !== f.id), index: Math.min(index, ids.length - 2) } });
              else close();
            }}
          >
            <Trash2 size={17} />
          </button>
        )}
      </div>
      <div className="preview-body" onClick={(e) => e.target === e.currentTarget && close()}>
        {ids.length > 1 && (
          <button className="preview-nav prev" aria-label="Previous" onClick={() => go(-1)}>
            <ChevronLeft size={20} />
          </button>
        )}
        <div className="preview-stage" onClick={(e) => e.target === e.currentTarget && close()}>
          <Body key={f.id} f={f} />
        </div>
        {ids.length > 1 && (
          <button className="preview-nav next" aria-label="Next" onClick={() => go(1)}>
            <ChevronRight size={20} />
          </button>
        )}
      </div>
    </div>
  );
}
