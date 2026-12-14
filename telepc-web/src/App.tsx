import { Component, useEffect, type ErrorInfo, type ReactNode } from "react";
import { BootError, Login, Setup } from "./components/Auth";
import { CleanupProgress } from "./components/CleanupViews";
import { visible } from "./components/FileViews";
import { InboxTray } from "./components/InboxTray";
import { Inspector } from "./components/Inspector";
import { MainView } from "./components/MainView";
import { ContextMenu, Dialogs, DropZone, RecentPopover, SelectionBar, Toasts, Uploads } from "./components/Overlays";
import { AudioEngine, NowPlaying, PlayerBar } from "./components/Player";
import { Preview } from "./components/Preview";
import { QuickSearch } from "./components/QuickSearch";
import { SettingsModal } from "./components/Settings";
import { FILES_MIME, FOLDER_MIME } from "./components/dnd";
import { Sidebar } from "./components/Sidebar";
import { TopBar } from "./components/TopBar";
import { addFiles, boot, currentFolder, openPreview, trashFiles } from "./store/actions";
import { togglePlay, usePlayer } from "./store/player";
import { get, set, useStore, type ThemePrefs } from "./store/store";

function useTheme(theme: ThemePrefs) {
  useEffect(() => {
    const root = document.documentElement;
    const media = matchMedia("(prefers-color-scheme: dark)");
    const apply = () => {
      const dark = theme.mode === "dark" || (theme.mode === "system" && media.matches);
      root.dataset.theme = dark ? "dark" : "light";
      root.dataset.style = theme.style;
      document.querySelector('meta[name="theme-color"]')?.setAttribute("content", dark ? "#161618" : "#ffffff");
    };
    apply();
    media.addEventListener("change", apply);
    return () => media.removeEventListener("change", apply);
  }, [theme.mode, theme.style]);
}

function isTyping(e: KeyboardEvent) {
  const t = e.target as HTMLElement | null;
  return !!t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable);
}

function gridColumns(): number {
  const grid = document.querySelector(".file-grid");
  if (!grid) return 1;
  return getComputedStyle(grid).gridTemplateColumns.split(" ").filter(Boolean).length || 1;
}

function useShortcuts() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;
      const s = get();
      if (mod && e.key.toLowerCase() === "k") {
        e.preventDefault();
        set({ quick: !s.quick, menu: undefined });
        return;
      }
      if (mod && e.key.toLowerCase() === "f") {
        e.preventDefault();
        window.dispatchEvent(new Event("telepc:focus-search"));
        return;
      }
      if (mod && e.key === ",") {
        e.preventDefault();
        set({ settingsOpen: true });
        return;
      }
      if (isTyping(e) || s.quick || s.dialog || s.settingsOpen || usePlayer.getState().expanded) return;

      if (s.preview) {
        if (e.key === "Escape" || e.key === " ") {
          e.preventDefault();
          set({ preview: undefined });
        } else if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
          const n = s.preview.ids.length;
          const index = (s.preview.index + (e.key === "ArrowRight" ? 1 : -1) + n) % n;
          set({ preview: { ...s.preview, index }, focused: s.preview.ids[index] });
        }
        return;
      }
      const ids = visible.ids;
      if (e.key === "Escape") {
        set({ selection: [], selecting: false, menu: undefined, recentOpen: false, sidebarOpen: false });
        return;
      }
      if (e.key === "/") {
        e.preventDefault();
        window.dispatchEvent(new Event("telepc:focus-search"));
        return;
      }
      if (mod && e.key.toLowerCase() === "a" && ids.length) {
        e.preventDefault();
        set({ selection: [...ids] });
        return;
      }
      const target = s.focused ?? s.selection[0];
      // Space with nothing selected plays/pauses music, like other players.
      if (e.key === " " && target === undefined && usePlayer.getState().queue.length) {
        e.preventDefault();
        togglePlay();
        return;
      }
      if ((e.key === " " || e.key === "Enter") && target !== undefined) {
        e.preventDefault();
        openPreview(ids.includes(target) ? ids : [target], target);
        return;
      }
      if ((e.key === "Backspace" || e.key === "Delete") && s.selection.length && s.route.name !== "trash") {
        if (e.key === "Backspace" && /Mac/.test(navigator.platform) && !e.metaKey) return;
        e.preventDefault();
        trashFiles(s.selection);
        return;
      }
      const arrows: Record<string, number> = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: gridColumns(), ArrowUp: -gridColumns() };
      if (s.viewMode === "list") Object.assign(arrows, { ArrowDown: 1, ArrowUp: -1 });
      if (e.key in arrows && ids.length) {
        e.preventDefault();
        const at = target === undefined ? -1 : ids.indexOf(target);
        const next = ids[Math.max(0, Math.min(ids.length - 1, at < 0 ? 0 : at + arrows[e.key]))];
        set({ focused: next, selection: e.shiftKey ? [...new Set([...s.selection, next])] : [next] });
        document.querySelectorAll(".file-card, .file-list tbody tr")[ids.indexOf(next)]?.scrollIntoView({ block: "nearest" });
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
}

async function walk(entry: FileSystemEntry, dir: string, out: { file: File; dir: string }[]): Promise<void> {
  if (entry.isFile) {
    const file = await new Promise<File>((res, rej) => (entry as FileSystemFileEntry).file(res, rej));
    if (!file.name.startsWith(".")) out.push({ file, dir });
  } else if (entry.isDirectory) {
    const reader = (entry as FileSystemDirectoryEntry).createReader();
    const sub = dir ? `${dir}/${entry.name}` : entry.name;
    for (;;) {
      const batch = await new Promise<FileSystemEntry[]>((res, rej) => reader.readEntries(res, rej));
      if (!batch.length) break;
      for (const child of batch) await walk(child, sub, out);
    }
  }
}

function useFileDrop() {
  useEffect(() => {
    let depth = 0;
    const hasFiles = (e: DragEvent) => !!e.dataTransfer?.types.includes("Files") && !e.dataTransfer.types.includes(FILES_MIME) && !e.dataTransfer.types.includes(FOLDER_MIME);
    const enter = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      depth++;
      set({ dragging: true });
    };
    const over = (e: DragEvent) => {
      if (hasFiles(e)) e.preventDefault();
    };
    const leave = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      depth = Math.max(0, depth - 1);
      if (!depth) set({ dragging: false });
    };
    const drop = async (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth = 0;
      set({ dragging: false });
      const target = currentFolder() ?? "";
      const items = [...(e.dataTransfer?.items ?? [])];
      const entries = items.map((it) => it.webkitGetAsEntry?.()).filter((x): x is FileSystemEntry => !!x);
      if (!entries.length) {
        addFiles([...(e.dataTransfer?.files ?? [])], target);
        return;
      }
      const found: { file: File; dir: string }[] = [];
      for (const entry of entries) await walk(entry, "", found);
      const byDir = new Map<string, File[]>();
      for (const { file, dir } of found) byDir.set(dir, [...(byDir.get(dir) ?? []), file]);
      for (const [dir, files] of byDir) addFiles(files, dir ? (target ? `${target}/${dir}` : dir) : target);
    };
    window.addEventListener("dragenter", enter);
    window.addEventListener("dragover", over);
    window.addEventListener("dragleave", leave);
    window.addEventListener("drop", drop);
    return () => {
      window.removeEventListener("dragenter", enter);
      window.removeEventListener("dragover", over);
      window.removeEventListener("dragleave", leave);
      window.removeEventListener("drop", drop);
    };
  }, []);
}

function Shell() {
  const inspector = useStore((s) => s.inspector);
  const collapsed = useStore((s) => s.sidebarCollapsed);
  const sidebarOpen = useStore((s) => s.sidebarOpen);
  const hasPlayer = usePlayer((s) => s.queue.length > 0);
  useShortcuts();
  useFileDrop();
  useEffect(() => {
    document.body.classList.toggle("has-player", hasPlayer);
  }, [hasPlayer]);
  return (
    <>
      <div className={`app${collapsed ? " sidebar-collapsed" : ""}${sidebarOpen ? " sidebar-open" : ""}`}>
        <Sidebar />
        {sidebarOpen && <div className="scrim" style={{ zIndex: 35 }} onClick={() => set({ sidebarOpen: false })} />}
        <main className="main">
          <TopBar />
          <div
            className="main-scroll"
            onClick={(e) => {
              const t = e.target as HTMLElement;
              if (!t.closest(".file-card, .file-list tr, button, a, input, select")) set({ selection: [], focused: undefined });
            }}
          >
            <MainView />
          </div>
          <PlayerBar />
        </main>
        {inspector && <Inspector />}
      </div>
      <Preview />
      <NowPlaying />
      <AudioEngine />
      <QuickSearch />
      <CleanupProgress />
      <ContextMenu />
      <Dialogs />
      <SettingsModal />
      <RecentPopover />
      <div className="dock">
        <InboxTray />
        <Uploads />
      </div>
      <SelectionBar />
      <Toasts />
      <DropZone />
    </>
  );
}

/** Shows a recoverable screen instead of a blank page if something crashes. */
class ErrorBoundary extends Component<{ children: ReactNode }, { error?: Error }> {
  state: { error?: Error } = {};
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("TelePC crashed:", error, info.componentStack);
  }
  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="splash">
        <div className="empty">
          <h3>Something went wrong</h3>
          <p>{this.state.error.message}</p>
          <button className="btn primary" onClick={() => location.reload()}>
            Reload TelePC
          </button>
        </div>
      </div>
    );
  }
}

export function App() {
  const phase = useStore((s) => s.phase);
  const bootError = useStore((s) => s.bootError);
  const theme = useStore((s) => s.theme);
  useTheme(theme);
  useEffect(() => {
    void boot();
  }, []);

  if (phase === "boot") {
    return (
      <div className="splash">
        <span className="spinner" />
      </div>
    );
  }
  if (phase === "setup") return <Setup />;
  if (phase === "login") return <Login />;
  if (phase === "error") return <BootError message={bootError} />;
  return (
    <ErrorBoundary>
      <Shell />
    </ErrorBoundary>
  );
}
