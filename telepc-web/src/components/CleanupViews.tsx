import { fileDate } from "../lib/search";
import { Check, Copy, Images, Sparkles, Trash2 } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { CLEANUP_META, cleanupTotal, computeCleanup, findDuplicates } from "../lib/cleanup";
import { formatBytes, formatShortDate, plural } from "../lib/format";
import type { CleanupKind, CleanupRules, FileRecord } from "../lib/types";
import {
  keepCopy, navigate, openPreview, runCleanup, scanSimilar, trashFiles, updateSettings,
} from "../store/actions";
import { selectLibrary, set, useStore } from "../store/store";
import { Empty } from "./FileViews";
import { CLEANUP_TONE, CleanupIcon, Logo } from "./Icons";
import { Thumb } from "./Thumb";

const ORDER: CleanupKind[] = ["duplicates", "downloads", "screenshots", "installers", "videos"];

function Switch({ on, onChange, label }: { on: boolean; onChange: (v: boolean) => void; label: string }) {
  return <button className={`switch${on ? " on" : ""}`} role="switch" aria-checked={on} aria-label={label} onClick={() => onChange(!on)} />;
}

export function AutoRules() {
  const rules = useStore((s) => s.settings.rules);
  const toggle = (key: keyof CleanupRules) => (v: boolean) => updateSettings({ rules: { ...rules, [key]: v } });
  const rows: [keyof CleanupRules, string, string][] = [
    ["fileScreenshots", "File screenshots by month", "Screenshots older than a day move from Desktop and Downloads into Screenshots, one folder per month."],
    ["trashOldInstallers", "Move old installers to the Trash", "Disk images and installer packages, once they've been there a week. Once an app is installed, these are just taking up space."],
    ["trashForgottenDownloads", "Move forgotten downloads to the Trash", "Loose files in Downloads you haven't opened in 3 months."],
    ["emptyTrashAfter30", "Empty the Trash after 30 days", "Deletes files from your Telegram channel once they've been in the Trash for 30 days."],
  ];
  return (
    <div>
      {rows.map(([key, title, text]) => (
        <div className="toggle-row" key={key}>
          <div className="tr-text">
            <b>{title}</b>
            <span>{text}</span>
          </div>
          <Switch on={rules[key]} onChange={toggle(key)} label={title} />
        </div>
      ))}
      <p className="faint" style={{ fontSize: 12, margin: "10px 0 0" }}>
        TelePC checks once an hour while it's open. Files only ever go to the Trash first, so you can always put them back.
      </p>
    </div>
  );
}

function ReviewList({ items, kind }: { items: FileRecord[]; kind: CleanupKind }) {
  const [picked, setPicked] = useState<Set<number>>(() => new Set(items.map((f) => f.id)));
  useEffect(() => {
    setPicked(new Set(items.map((f) => f.id)));
  }, [items]);
  const ids = items.map((f) => f.id);
  const chosen = items.filter((f) => picked.has(f.id));
  if (!items.length) return <p className="muted">Nothing to clean up here.</p>;
  return (
    <div>
      <div className="section-head">
        <span className="muted" style={{ fontSize: 12 }}>
          {kind === "duplicates" ? "One copy of each file is kept. " : ""}Click files to leave them out.
        </span>
        <span style={{ display: "flex", gap: 8 }}>
          <button className="btn sm ghost" onClick={() => setPicked(picked.size === items.length ? new Set() : new Set(ids))}>
            {picked.size === items.length ? "Select none" : "Select all"}
          </button>
          <button className="btn sm primary" disabled={!chosen.length} onClick={() => trashFiles(chosen.map((f) => f.id))}>
            <Trash2 size={13} /> Move selected to Trash ({chosen.length})
          </button>
        </span>
      </div>
      <div className="review-list">
        {items.slice(0, 400).map((f) => (
          <button
            key={f.id}
            className="review-row"
            onClick={() => {
              const next = new Set(picked);
              if (next.has(f.id)) next.delete(f.id);
              else next.add(f.id);
              setPicked(next);
            }}
            onDoubleClick={() => openPreview(ids, f.id)}
          >
            <span className={`check${picked.has(f.id) ? " on" : ""}`}>
              <Check size={12} strokeWidth={3} />
            </span>
            <Thumb file={f} variant="mini" />
            <span className="rr-text">
              <div className="ellipsis">{f.name}</div>
              <div className="rr-sub ellipsis">
                {f.folder} · {formatShortDate(fileDate(f))}
              </div>
            </span>
            <span className="muted">{formatBytes(f.size)}</span>
          </button>
        ))}
      </div>
      {items.length > 400 && <p className="faint">Showing the first 400 of {items.length.toLocaleString()}.</p>}
    </div>
  );
}

export function CleanupHub({ focus }: { focus?: CleanupKind }) {
  const lib = useStore(selectLibrary);
  const dupKeep = useStore((s) => s.dupKeep);
  const groups = useMemo(() => computeCleanup(lib.live, Date.now(), dupKeep), [lib, dupKeep]);
  const total = cleanupTotal(groups);
  const [chosen, setChosen] = useState<Set<CleanupKind>>(() => new Set(ORDER));
  const runnable = ORDER.filter((k) => chosen.has(k) && groups[k].items.length);

  return (
    <div>
      <div className="coll-head">
        <div>
          <h1 className="coll-title">Clean Up</h1>
          <div className="coll-sub">{total ? `You could free up to ${formatBytes(total)}.` : "Your library looks tidy."} Nothing is deleted without asking — files go to the Trash first.</div>
        </div>
        <button className="btn primary lg" disabled={!runnable.length} onClick={() => void runCleanup(runnable)}>
          <Sparkles size={15} /> Clean up {runnable.length === ORDER.filter((k) => groups[k].items.length).length ? "all" : "selected"}
        </button>
      </div>

      <div className="rule-grid" style={{ marginBottom: 34 }}>
        {ORDER.map((k) => {
          const g = groups[k];
          const on = chosen.has(k);
          return (
            <div key={k} className={`rule-card ${CLEANUP_TONE[k]}`} style={focus === k ? { boxShadow: "0 0 0 2px var(--ink)" } : undefined}>
              <div className="rc-head">
                <button
                  className={`check${on && g.items.length ? " on" : ""}`}
                  aria-label={`Include ${g.title}`}
                  disabled={!g.items.length}
                  onClick={() => {
                    const next = new Set(chosen);
                    if (on) next.delete(k);
                    else next.add(k);
                    setChosen(next);
                  }}
                >
                  <Check size={12} strokeWidth={3} />
                </button>
                <span className="cc-icon">
                  <CleanupIcon kind={k} />
                </span>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div className="rc-title">{g.title}</div>
                  <div className="rc-value">
                    {formatBytes(g.bytes)} · {g.footnote}
                  </div>
                </div>
              </div>
              <p>{CLEANUP_META[k].description}</p>
              <div className="rc-actions">
                <button
                  className="btn sm"
                  disabled={!g.items.length}
                  onClick={() => (k === "duplicates" ? navigate({ name: "duplicates" }) : navigate({ name: "cleanup", focus: k }, { replace: true }))}
                >
                  Review
                </button>
                <button className="btn sm" disabled={!g.items.length} onClick={() => void runCleanup([k])}>
                  Move to Trash
                </button>
              </div>
            </div>
          );
        })}
      </div>

      {focus && focus !== "duplicates" && (
        <section className="section">
          <div className="section-head">
            <h2 className="section-title">
              {groups[focus].title} <span className="count-pill">{groups[focus].items.length}</span>
            </h2>
          </div>
          <ReviewList items={groups[focus].items} kind={focus} />
        </section>
      )}

      <section className="section">
        <div className="section-head">
          <h2 className="section-title">Clean up automatically</h2>
        </div>
        <AutoRules />
      </section>
    </div>
  );
}

export function CleanupProgress() {
  const run = useStore((s) => s.cleanupRun);
  if (!run) return null;
  const close = () => set({ cleanupRun: undefined });
  return (
    <>
      <div className="scrim" onClick={run.finished ? close : undefined} />
      <div className="modal cleanup-modal" role="dialog" aria-label="Clean up progress">
        <div className="cu-head">
          <Logo size={16} /> Clean Up · {run.finished ? "done" : "moving to Trash"}
        </div>
        {run.steps.map((step) => (
          <div key={step.kind} className={`cu-row ${CLEANUP_TONE[step.kind]}${step.state === "moving" ? " moving" : ""}`}>
            <span className="cc-icon">
              <CleanupIcon kind={step.kind} />
            </span>
            <div className="cu-body">
              <div className="cu-title">
                {step.title}
                <span className="pct">
                  {step.state === "done" ? <Check size={16} strokeWidth={2.6} color="var(--ink)" /> : `${Math.round(step.progress * 100)}%`}
                </span>
              </div>
              <div className="cu-bar">
                <i style={{ width: `${step.progress * 100}%` }} />
              </div>
              <div className="cu-sub">
                {formatBytes(step.bytes)} · {step.state === "done" ? "in Trash, restorable" : step.state === "moving" ? "moving…" : plural(step.count, "item")}
              </div>
            </div>
          </div>
        ))}
        <div className="cu-total">
          <b>{formatBytes(run.freed)} cleared from your library</b>
          <span>everything's in the Trash. put it back anytime.</span>
        </div>
        {run.finished && (
          <div className="actions" style={{ padding: "0 12px" }}>
            <button
              className="btn"
              onClick={() => {
                close();
                navigate({ name: "trash" });
              }}
            >
              Open Trash
            </button>
            <button className="btn primary" onClick={close}>
              Done
            </button>
          </div>
        )}
      </div>
    </>
  );
}

export function DuplicatesView() {
  const lib = useStore(selectLibrary);
  const dupKeep = useStore((s) => s.dupKeep);
  const similar = useStore((s) => s.similar);
  const sets = useMemo(() => findDuplicates(lib.live, dupKeep), [lib, dupKeep]);
  const wasted = sets.reduce((n, d) => n + d.wasted, 0);
  const photos = lib.live.filter((f) => f.kind === "images" && f.thumb).length;

  return (
    <div>
      <div className="coll-head">
        <div>
          <h1 className="coll-title">Duplicates</h1>
          <div className="coll-sub">
            Identical copies and look-alike photos across your library. {sets.length ? `${plural(sets.length, "file")} with copies · ${formatBytes(wasted)} in extras.` : ""}
          </div>
        </div>
        {sets.length > 0 && (
          <button className="btn primary lg" onClick={() => void runCleanup(["duplicates"])}>
            <Trash2 size={15} /> Move all extras to Trash
          </button>
        )}
      </div>

      {sets.length ? (
        <div style={{ display: "grid", gap: 12, marginBottom: 36 }}>
          {sets.slice(0, 200).map((d) => {
            const kept = d.files[d.keep];
            const extras = d.files.filter((_, i) => i !== d.keep);
            return (
              <div className="dup-set" key={d.key}>
                <div className="dup-thumb" onDoubleClick={() => openPreview([kept.id], kept.id)}>
                  <Thumb file={kept} />
                </div>
                <div className="dup-body">
                  <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div className="ellipsis" style={{ fontWeight: 600 }}>
                        {kept.name}
                      </div>
                      <div className="faint" style={{ fontSize: 12 }}>
                        {d.files.length} identical copies · {formatBytes(kept.size)} each
                      </div>
                    </div>
                    <button className="btn sm" onClick={() => trashFiles(extras.map((f) => f.id))}>
                      Trash {extras.length === 1 ? "extra" : `${extras.length} extras`}
                    </button>
                  </div>
                  <div className="dup-copies">
                    {d.files.map((f, i) => (
                      <button
                        key={f.id}
                        className={`dup-copy${i === d.keep ? " kept" : ""}`}
                        title={i === d.keep ? "This copy is kept" : "Click to keep this copy instead"}
                        onClick={() => keepCopy(d.key, f.id)}
                      >
                        <span className="ellipsis">
                          {f.folder}/{f.name}
                        </span>
                        <span className="faint" style={{ flex: "none" }}>
                          {formatShortDate(f.createdAt)}
                        </span>
                        {i === d.keep && <span className="kept-tag">Kept</span>}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        <Empty icon={<Copy size={24} />} title="No duplicates found">
          <p>TelePC compares file contents, so only true copies are matched.</p>
        </Empty>
      )}

      <section className="section">
        <div className="section-head">
          <h2 className="section-title">
            Look-alike photos {similar.scanned && <span className="count-pill">{similar.groups.length}</span>}
          </h2>
          <button className="btn sm" disabled={similar.scanning || !photos} onClick={() => void scanSimilar()}>
            <Images size={13} />
            {similar.scanning ? `Looking at your photos… ${Math.round(similar.progress * 100)}%` : similar.scanned ? "Scan again" : "Find look-alike photos"}
          </button>
        </div>
        <p className="muted" style={{ marginTop: -6 }}>
          Spots burst shots, edits and re-saved copies of the same picture. Runs in your browser on the thumbnails.
        </p>
        {similar.scanned && !similar.groups.length && <p className="faint">No look-alike photos.</p>}
        <div style={{ display: "grid", gap: 14, marginTop: 12 }}>
          {similar.groups.map((g) => {
            const files = g.map((id) => lib.byId.get(id)).filter((f): f is FileRecord => !!f && !f.trashedAt);
            if (files.length < 2) return null;
            return (
              <div key={g.join("-")} className="dup-set" style={{ alignItems: "center" }}>
                <div className="similar-grid" style={{ flex: 1 }}>
                  {files.map((f) => (
                    <button key={f.id} className="st" title={f.name} onClick={() => openPreview(g, f.id)}>
                      <Thumb file={f} variant="avatar" />
                    </button>
                  ))}
                </div>
                <button className="btn sm" onClick={() => set({ selection: files.slice(1).map((f) => f.id), selecting: true })}>
                  Select all but one
                </button>
              </div>
            );
          })}
        </div>
      </section>
    </div>
  );
}
