import {
  Archive, ArrowDownToLine, Copy, File, FileText, Film, Image, Package, ScanLine, Music, Video,
  type LucideProps,
} from "lucide-react";
import type { ComponentType } from "react";
import { KIND_DOT } from "../lib/kinds";
import { sourceColor } from "../lib/sources";
import type { CleanupKind, Kind } from "../lib/types";

/** TelePC's mark: a computer screen with a cloud on it. Same drawing as public/favicon.svg. */
export function Logo({ size = 24 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" aria-hidden="true">
      <defs>
        <linearGradient id="telepc-logo-g" gradientUnits="userSpaceOnUse" x1="4" y1="4" x2="60" y2="60">
          <stop offset="0" stopColor="#38bdf8" />
          <stop offset="1" stopColor="#4f46e5" />
        </linearGradient>
      </defs>
      <rect x="4" y="4" width="56" height="56" rx="15" fill="url(#telepc-logo-g)" />
      <rect x="12" y="14" width="40" height="27" rx="5" fill="#fff" />
      <path d="M28.5 41h7l1.6 5.5h-10.2z" fill="#fff" opacity=".85" />
      <rect x="21.5" y="45.5" width="21" height="3.4" rx="1.7" fill="#fff" />
      <g fill="url(#telepc-logo-g)">
        <circle cx="26.6" cy="29.6" r="4.2" />
        <circle cx="32.4" cy="25.9" r="5.6" />
        <circle cx="38" cy="29.8" r="4" />
        <rect x="26.6" y="28" width="11.4" height="5.8" />
      </g>
    </svg>
  );
}

/** Finder-style blue folder for the Locations list. */
export function FolderGlyph({ size = 18, color }: { size?: number; color?: string }) {
  const style = color ? ({ "--fc": color } as React.CSSProperties) : undefined;
  return (
    <svg className="loc-icon" style={style} width={size} height={(size * 14) / 18} viewBox="0 0 18 14" aria-hidden="true">
      <path d="M1 2.2C1 1.5 1.5 1 2.2 1h4.3l1.4 1.5h7.9c.7 0 1.2.5 1.2 1.2V5H1z" fill="color-mix(in srgb, var(--fc, var(--folder-blue)) 80%, #000)" />
      <rect x="1" y="3.6" width="16" height="9.4" rx="1.4" fill="var(--fc, var(--folder-blue))" />
      <rect x="1" y="3.6" width="16" height="1.2" rx=".6" fill="#fff" opacity=".25" />
    </svg>
  );
}

const KIND_ICON: Record<Kind, ComponentType<LucideProps>> = {
  images: Image,
  videos: Film,
  music: Music,
  documents: FileText,
  archives: Archive,
  apps: Package,
  other: File,
};

export function KindIcon({ kind, size = 16, color }: { kind: Kind; size?: number; color?: string | boolean }) {
  const Icon = KIND_ICON[kind];
  return <Icon size={size} strokeWidth={1.8} color={color === true ? KIND_DOT[kind] : color || undefined} />;
}

const CLEANUP_ICON: Record<CleanupKind, ComponentType<LucideProps>> = {
  duplicates: Copy,
  downloads: ArrowDownToLine,
  screenshots: ScanLine,
  installers: Package,
  videos: Video,
};

export const CLEANUP_TONE: Record<CleanupKind, string> = {
  duplicates: "tone-red",
  downloads: "tone-blue",
  screenshots: "tone-pink",
  installers: "tone-green",
  videos: "tone-violet",
};

export function CleanupIcon({ kind, size = 16 }: { kind: CleanupKind; size?: number }) {
  const Icon = CLEANUP_ICON[kind];
  return <Icon size={size} strokeWidth={1.9} />;
}

export function SourceIcon({ name, size = 32 }: { name: string; size?: number }) {
  const color = sourceColor(name);
  return (
    <span
      className="source-icon"
      style={{ width: size, height: size, color, background: `color-mix(in srgb, ${color} 14%, var(--bg-elev))`, fontSize: size * 0.42 }}
      aria-hidden="true"
    >
      {name.trim().charAt(0).toUpperCase() || "?"}
    </span>
  );
}
