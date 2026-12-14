import {
  ArrowDownToLine, FolderPlus, FolderUp, Link, Menu, PanelLeft, PanelRight, Palette, Plus, Search, Settings, Upload, X,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { formatBytes } from "../lib/format";
import { totalSize } from "../lib/search";
import { addFiles, openDialog, promptNewFolder, search, setTheme } from "../store/actions";
import { selectLibrary, set, useStore } from "../store/store";
import { anchorBelow, PopMenu } from "./PopMenu";

const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);
export const MOD = isMac ? "⌘" : "Ctrl";

let searchTimer: ReturnType<typeof setTimeout> | undefined;

export function TopBar() {
  const query = useStore((s) => s.query);
  const inspector = useStore((s) => s.inspector);
  const collapsed = useStore((s) => s.sidebarCollapsed);
  const style = useStore((s) => s.theme.style);
  const recentOpen = useStore((s) => s.recentOpen);
  const lib = useStore(selectLibrary);
  const inputRef = useRef<HTMLInputElement>(null);
  const filesRef = useRef<HTMLInputElement>(null);
  const folderRef = useRef<HTMLInputElement>(null);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);

  useEffect(() => {
    const focus = () => {
      inputRef.current?.focus();
      inputRef.current?.select();
    };
    window.addEventListener("telepc:focus-search", focus);
    return () => window.removeEventListener("telepc:focus-search", focus);
  }, []);

  useEffect(() => {
    folderRef.current?.setAttribute("webkitdirectory", "");
  }, []);

  const onChange = (v: string) => {
    set({ query: v });
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => search(v), 180);
  };

  return (
    <header className="topbar">
      <button className="icon-btn menu-toggle" aria-label="Open sidebar" onClick={() => set({ sidebarOpen: true })}>
        <Menu size={18} />
      </button>
      {collapsed && (
        <button className="icon-btn" title="Show sidebar" onClick={() => set({ sidebarCollapsed: false })}>
          <PanelLeft size={16} />
        </button>
      )}
      <label className="search">
        <Search size={15} />
        <input
          ref={inputRef}
          value={query}
          placeholder="Search, or try “pdfs from last week”…"
          aria-label="Search your files"
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              clearTimeout(searchTimer);
              search(query);
            }
            if (e.key === "Escape") {
              onChange("");
              inputRef.current?.blur();
            }
          }}
        />
        {query ? (
          <button className="clear" aria-label="Clear search" onClick={() => onChange("")}>
            <X size={14} />
          </button>
        ) : (
          <span className="kbds" aria-hidden="true">
            <kbd>{MOD}</kbd>
            <kbd>F</kbd>
          </span>
        )}
      </label>
      <span className="spacer" />
      <span className="lib-size">
        Library size<b>{formatBytes(totalSize(lib.live))}</b>
      </span>
      <button className="btn sm" onClick={(e) => setMenu(anchorBelow(e.currentTarget, true))} aria-haspopup="menu">
        <Plus size={14} /> <span className="btn-label">Add</span>
      </button>
      <button
        className={`icon-btn hide-sm${recentOpen ? " on" : ""}`}
        title="Recent downloads"
        onClick={(e) => {
          e.stopPropagation();
          set({ recentOpen: !recentOpen });
        }}
      >
        <ArrowDownToLine size={16} />
      </button>
      <button
        className="icon-btn hide-sm"
        title={style === "playful" ? "Switch to Minimal" : "Switch to Playful"}
        onClick={() => setTheme({ style: style === "playful" ? "minimal" : "playful" })}
      >
        <Palette size={16} />
      </button>
      <button className={`icon-btn${inspector ? " on" : ""}`} title="Show details" onClick={() => set({ inspector: !inspector })}>
        <PanelRight size={16} />
      </button>
      <button className="icon-btn" title={`Settings (${MOD} ,)`} aria-label="Settings" onClick={() => set({ settingsOpen: true })}>
        <Settings size={16} />
      </button>

      <input ref={filesRef} type="file" multiple hidden onChange={(e) => {
        addFiles([...(e.target.files ?? [])]);
        e.target.value = "";
      }} />
      <input ref={folderRef} type="file" multiple hidden onChange={(e) => {
        addFiles([...(e.target.files ?? [])]);
        e.target.value = "";
      }} />
      {menu && (
        <PopMenu
          anchor={menu}
          onClose={() => setMenu(null)}
          items={[
            { label: "Upload files…", icon: <Upload size={15} />, onSelect: () => filesRef.current?.click() },
            { label: "Upload a folder…", icon: <FolderUp size={15} />, onSelect: () => folderRef.current?.click() },
            { label: "Add from a link…", icon: <Link size={15} />, onSelect: () => openDialog({ type: "link" }) },
            "sep",
            { label: "New folder", icon: <FolderPlus size={15} />, onSelect: () => promptNewFolder() },
          ]}
        />
      )}
    </header>
  );
}
