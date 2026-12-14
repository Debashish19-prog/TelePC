import { Play } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { KIND_DOT } from "../lib/kinds";
import type { FileRecord } from "../lib/types";
import { cachedThumb, loadThumb } from "../store/actions";
import { stripToDataUrl } from "../telegram/storage";
import { KindIcon } from "./Icons";

type Variant = "card" | "mini" | "avatar" | "large";

/** Loads the Telegram thumbnail when the element scrolls into view. */
export function useThumb(file: FileRecord | undefined) {
  const ref = useRef<HTMLElement | null>(null);
  const [url, setUrl] = useState<string | undefined>(() => (file ? cachedThumb(file.id) : undefined));

  useEffect(() => {
    if (!file) return;
    const hit = cachedThumb(file.id);
    if (hit) {
      setUrl(hit);
      return;
    }
    setUrl(undefined);
    if (!file.thumb) return;
    let alive = true;
    const el = ref.current;
    const start = () => void loadThumb(file.id).then((u) => alive && setUrl(u));
    if (!el || typeof IntersectionObserver === "undefined") {
      start();
      return () => void (alive = false);
    }
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          io.disconnect();
          start();
        }
      },
      { rootMargin: "300px" },
    );
    io.observe(el);
    return () => {
      alive = false;
      io.disconnect();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [file?.id, file?.thumb]);

  return { ref, url };
}

export function Thumb({ file, variant = "card" }: { file: FileRecord; variant?: Variant }) {
  const thumb = useThumb(file);
  const { ref } = thumb;
  // Until the real thumbnail arrives, show Telegram's tiny inline preview, blurred.
  const blurred = !thumb.url && file.strip ? stripToDataUrl(file.strip) : undefined;
  const url = thumb.url ?? blurred;
  const blur = blurred ? " thumb-blur" : "";
  const setRef = (el: HTMLElement | null) => {
    ref.current = el;
  };

  if (variant === "avatar") {
    return (
      <span className="avatar" ref={setRef}>
        {url ? <img className={blur} src={url} alt="" draggable={false} /> : <KindIcon kind={file.kind} size={11} color />}
      </span>
    );
  }
  if (variant === "mini") {
    return (
      <span className="mini-thumb" ref={setRef}>
        {url ? <img className={blur} src={url} alt="" draggable={false} /> : <KindIcon kind={file.kind} size={15} color />}
      </span>
    );
  }
  const isPaper = file.kind === "documents" || file.kind === "other" || file.kind === "archives";
  return (
    <span className="thumb-wrap" ref={setRef}>
      {url ? (
        <>
          <img className={(isPaper ? "thumb-paper" : "thumb-photo") + blur} src={url} alt="" draggable={false} />
          {file.kind === "videos" && (
            <span className="thumb-play">
              <Play size={16} fill="currentColor" />
            </span>
          )}
        </>
      ) : (
        <span className="thumb-fallback" style={variant === "large" ? { width: 96, height: 120 } : undefined}>
          <KindIcon kind={file.kind} size={variant === "large" ? 32 : 26} color />
          <span className="ext" style={{ color: KIND_DOT[file.kind] }}>
            {(file.ext || "file").slice(0, 5).toUpperCase()}
          </span>
        </span>
      )}
    </span>
  );
}

export function AvatarStack({ files, total, max = 3 }: { files: FileRecord[]; total: number; max?: number }) {
  const shown = files.slice(0, max);
  const more = total - shown.length;
  return (
    <span className="avatars">
      {shown.map((f) => (
        <Thumb key={f.id} file={f} variant="avatar" />
      ))}
      {more > 0 && <span className="avatar more">+{Math.min(more, 99)}</span>}
    </span>
  );
}
