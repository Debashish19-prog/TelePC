import type { Source } from "./types";

/**
 * Where a download came from. The domain table mirrors the one the macOS app
 * uses to group browser downloads ("Downloaded From").
 */
const DOMAINS: [string, string, string][] = [
  // [display name, brand colour, domains (space separated)]
  ["ChatGPT", "#5b7cfa", "chatgpt.com chat.openai.com oaiusercontent.com"],
  ["Claude", "#d97757", "claude.ai"],
  ["X", "#e8508f", "x.com twitter.com twimg.com"],
  ["Canva", "#2bb5a5", "canva.com"],
  ["Pinterest", "#e85a7a", "pinterest.com pinimg.com"],
  ["YouTube", "#e5484d", "youtube.com googlevideo.com"],
  ["WhatsApp", "#2fb36b", "whatsapp.com whatsapp.net"],
  ["Telegram", "#3a9bdc", "telegram.org t.me"],
  ["Slack", "#7d4fc4", "slack.com slack-files.com slack-edge.com"],
  ["Discord", "#6672e8", "discord.com discordapp.com discordapp.net"],
  ["Reddit", "#f0683a", "reddit.com redditmedia.com"],
  ["Instagram", "#d9558f", "instagram.com cdninstagram.com"],
  ["Facebook", "#4a7cf0", "facebook.com fbcdn.net messenger.com"],
  ["LinkedIn", "#3b7fc4", "linkedin.com licdn.com"],
  ["GitHub", "#57606a", "github.com githubusercontent.com"],
  ["Figma", "#a259ff", "figma.com"],
  ["Notion", "#4b4b4b", "notionusercontent.com notion-static.com notion.so"],
  ["Google Drive", "#3d8af7", "drive.google.com drive.usercontent.google.com docs.google.com"],
  ["Gmail", "#e5484d", "mail.google.com"],
  ["Outlook", "#2f78d4", "outlook.office365.com outlook.office.com outlook.live.com"],
  ["Dropbox", "#3d7cf6", "dropbox.com dropboxusercontent.com"],
  ["WeTransfer", "#4a6cf7", "wetransfer.com"],
  ["Unsplash", "#333333", "unsplash.com"],
  ["iCloud", "#3d9bf0", "icloud.com"],
];

const DOMAIN_TO_NAME = new Map<string, string>();
const COLORS = new Map<string, string>();
for (const [name, color, domains] of DOMAINS) {
  COLORS.set(name, color);
  for (const d of domains.split(" ")) DOMAIN_TO_NAME.set(d, name);
}

const PALETTE = ["#8b7cf6", "#4f86f7", "#f08a5d", "#34a853", "#e2b33c", "#ec6a9c", "#3aa6b9", "#d9558f"];

export function sourceColor(name: string): string {
  const known = COLORS.get(name);
  if (known) return known;
  let h = 0;
  for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return PALETTE[h % PALETTE.length];
}

export function knownSourceNames(): string[] {
  return DOMAINS.map(([name]) => name);
}

export function sourceFromUrl(url: string): Source | undefined {
  let host: string;
  try {
    host = new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return undefined;
  }
  const parts = host.split(".");
  for (let i = 0; i < parts.length - 1; i++) {
    const candidate = parts.slice(i).join(".");
    const name = DOMAIN_TO_NAME.get(candidate);
    if (name) return { name, kind: "web", domain: candidate, url };
  }
  const base = parts.slice(-2).join(".");
  const label = parts.length >= 2 ? parts[parts.length - 2] : host;
  return { name: label.charAt(0).toUpperCase() + label.slice(1), kind: "web", domain: base, url };
}

/** Best guess from a file name alone, for files dropped in from this device. */
export function sourceFromName(name: string): Source | undefined {
  const n = name.toLowerCase();
  const rules: [RegExp, string][] = [
    [/^chatgpt image|^dall·?e|^image_fx|oaiusercontent/, "ChatGPT"],
    [/^gemini_generated_image/, "Gemini"],
    [/^whatsapp (image|video|audio)|^ptt-\d|^aud-\d{8}-wa/, "WhatsApp"],
    [/^telegram-cloud-|^photo_\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}/, "Telegram"],
    [/^screencapture-/, "GoFullPage"],
    [/^untitled design|canva/, "Canva"],
    [/^pxl_\d{8}/, "Pixel"],
    [/^signal-\d{4}-\d{2}-\d{2}/, "Signal"],
    [/^zoom_\d|^gmt\d{8}/, "Zoom"],
    [/^cleanshot/, "CleanShot"],
    [/^notion/, "Notion"],
  ];
  for (const [re, label] of rules) if (re.test(n)) return { name: label, kind: "app" };
  return undefined;
}
