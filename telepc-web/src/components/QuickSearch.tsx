import { fileDate } from "../lib/search";
import { CornerDownLeft, Search, Sparkles } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { formatShortDate } from "../lib/format";
import { EXAMPLE_QUERIES, matchQuery, parseQuery } from "../lib/nlsearch";
import { knownSourceNames } from "../lib/sources";
import { openPreview, saveToDevice, search, showInTelePC } from "../store/actions";
import { selectLibrary, set, useStore } from "../store/store";
import { Thumb } from "./Thumb";
import { MOD } from "./TopBar";

function Panel() {
  const lib = useStore(selectLibrary);
  const [q, setQ] = useState("");
  const [active, setActive] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);
  const close = () => set({ quick: false });

  const parsed = useMemo(
    () =>
      parseQuery(q, {
        folders: lib.folderPaths,
        sources: [...new Set([...lib.sources, ...knownSourceNames()])],
        tags: [...lib.tags.values()].map((t) => t.name),
      }),
    [q, lib.folderPaths, lib.sources, lib.tags],
  );
  const results = useMemo(() => {
    if (!q.trim()) return [...lib.live].sort((a, b) => Math.max(b.openedAt ?? 0, b.addedAt) - Math.max(a.openedAt ?? 0, a.addedAt)).slice(0, 8);
    return matchQuery(lib.live, parsed, lib.tagsFor)
      .sort((a, b) => b.score - a.score || b.file.addedAt - a.file.addedAt)
      .slice(0, 60)
      .map((m) => m.file);
  }, [q, parsed, lib]);
  const ids = results.map((f) => f.id);

  useEffect(() => {
    setActive(0);
  }, [q]);
  useEffect(() => {
    listRef.current?.querySelector(".qs-row.active")?.scrollIntoView({ block: "nearest" });
  }, [active]);

  const choose = (index: number, how: "open" | "show" | "download") => {
    const f = results[index];
    if (!f) return;
    close();
    if (how === "show") showInTelePC(f.id);
    else if (how === "download") void saveToDevice([f.id]);
    else openPreview(ids, f.id);
  };

  return (
    <>
      <div className="scrim" onClick={close} />
      <div className="qs" role="dialog" aria-label="Quick Search">
        <div className="qs-input">
          <Search size={20} />
          <input
            autoFocus
            value={q}
            placeholder="What are you looking for?"
            aria-label="Quick Search"
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") {
                e.preventDefault();
                setActive((a) => Math.min(a + 1, results.length - 1));
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                setActive((a) => Math.max(a - 1, 0));
              } else if (e.key === "Enter") {
                e.preventDefault();
                if (e.metaKey || e.ctrlKey) choose(active, "show");
                else if (e.altKey) choose(active, "download");
                else if (results.length) choose(active, "open");
                else if (q.trim()) {
                  close();
                  search(q);
                }
              } else if (e.key === "Escape") {
                e.preventDefault();
                close();
              }
            }}
          />
        </div>
        {q.trim() && parsed.chips.length > 0 && (
          <div className="qs-understood">
            <Sparkles size={13} /> {parsed.chips.map((c) => c.label).join(" · ")}
          </div>
        )}
        {!q.trim() && <div className="qs-understood">Recent</div>}
        <div className="qs-results" ref={listRef}>
          {results.map((f, i) => (
            <button
              key={f.id}
              className={`qs-row${i === active ? " active" : ""}`}
              onMouseMove={() => setActive(i)}
              onClick={() => choose(i, "open")}
            >
              <Thumb file={f} variant="mini" />
              <span style={{ minWidth: 0 }}>
                <div className="qs-name ellipsis">{f.name}</div>
                <div className="qs-path ellipsis">{f.folder ? `~/${f.folder}` : "~ (Home)"}</div>
              </span>
              <span className="qs-date">{formatShortDate(fileDate(f))}</span>
            </button>
          ))}
          {q.trim() && !results.length && <div className="qs-empty">No files match “{q}”.</div>}
          {!q.trim() && (
            <div className="qs-suggest">
              {EXAMPLE_QUERIES.map((ex) => (
                <button key={ex} className="chip" onClick={() => setQ(ex)}>
                  {ex}
                </button>
              ))}
            </div>
          )}
        </div>
        <div className="qs-foot">
          <span>
            <kbd>
              <CornerDownLeft size={11} />
            </kbd>
            Open
          </span>
          <span>
            <kbd>{MOD}↩</kbd> Show in TelePC
          </span>
          <span>
            <kbd>{MOD === "⌘" ? "⌥" : "Alt"}↩</kbd> Download
          </span>
          <span className="spacer" />
          <kbd>esc</kbd>
        </div>
      </div>
    </>
  );
}

export function QuickSearch() {
  const open = useStore((s) => s.quick);
  return open ? <Panel /> : null;
}
