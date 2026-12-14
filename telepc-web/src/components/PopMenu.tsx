import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

export interface MenuItem {
  label: string;
  icon?: ReactNode;
  hint?: string;
  danger?: boolean;
  onSelect: () => void;
}

export type MenuEntry = MenuItem | "sep";

/** A small anchored menu that closes on outside click, Escape, or choice. */
export function PopMenu({ anchor, items, onClose }: { anchor: { x: number; y: number }; items: MenuEntry[]; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState(anchor);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    setPos({
      x: Math.max(8, Math.min(anchor.x, window.innerWidth - r.width - 8)),
      y: Math.max(8, anchor.y + r.height > window.innerHeight - 8 ? anchor.y - r.height : anchor.y),
    });
  }, [anchor.x, anchor.y]);

  useEffect(() => {
    const down = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) onClose();
    };
    const key = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    const t = setTimeout(() => window.addEventListener("pointerdown", down), 0);
    window.addEventListener("keydown", key);
    window.addEventListener("blur", onClose);
    return () => {
      clearTimeout(t);
      window.removeEventListener("pointerdown", down);
      window.removeEventListener("keydown", key);
      window.removeEventListener("blur", onClose);
    };
  }, [onClose]);

  return createPortal(
    // Portals bubble React events to their owner; keep clicks inside the menu.
    <div className="ctx" ref={ref} style={{ left: pos.x, top: pos.y }} role="menu" onClick={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()}>
      {items.map((it, i) =>
        it === "sep" ? (
          <hr key={`sep${i}`} />
        ) : (
          <button
            key={it.label}
            role="menuitem"
            className={it.danger ? "danger" : undefined}
            onClick={() => {
              onClose();
              it.onSelect();
            }}
          >
            {it.icon}
            <span className="spacer" style={{ textAlign: "left" }}>{it.label}</span>
            {it.hint && <span className="faint" style={{ fontSize: 11 }}>{it.hint}</span>}
          </button>
        ),
      )}
    </div>,
    document.body,
  );
}

export function anchorBelow(el: HTMLElement, alignRight = false): { x: number; y: number } {
  const r = el.getBoundingClientRect();
  return { x: alignRight ? r.right - 220 : r.left, y: r.bottom + 6 };
}
