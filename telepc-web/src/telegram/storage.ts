import bigInt from "big-integer";
import type { Buffer } from "buffer";
import { Api, utils, type TelegramClient } from "telegram";
import { generateRandomBytes, generateRandomLong } from "telegram/Helpers";

/**
 * GramJS serialises bytes only if they pass `instanceof Buffer` against the
 * Buffer polyfill bundled alongside it — a different class from the `buffer`
 * npm package. Borrow GramJS's own class so the check always passes.
 */
let TgBuffer: typeof Buffer | undefined;
function tgBuffer(): typeof Buffer {
  TgBuffer ??= generateRandomBytes(1).constructor as typeof Buffer;
  return TgBuffer;
}

const stripUrls = new Map<string, string>();

/** Telegram's ~100-byte inline preview, expanded to a tiny JPEG data URL. */
export function stripToDataUrl(strip: string): string | undefined {
  let url = stripUrls.get(strip);
  if (url) return url;
  try {
    url = `data:image/jpeg;base64,${utils.strippedPhotoToJpg(tgBuffer().from(strip, "base64")).toString("base64")}`;
  } catch {
    return undefined;
  }
  if (stripUrls.size > 2000) stripUrls.clear();
  stripUrls.set(strip, url);
  return url;
}

function stripOf(sizes: Api.TypePhotoSize[] | undefined): string | undefined {
  const s = sizes?.find((x): x is Api.PhotoStrippedSize => x instanceof Api.PhotoStrippedSize);
  return s ? tgBuffer().from(s.bytes).toString("base64") : undefined;
}
import { looksLikeScreenshot } from "../lib/kinds";
import { uploadBlob, uploadTicket } from "./upload";
import { sourceFromName } from "../lib/sources";
import { takenMs, type FileMeta } from "../lib/meta";
import { cleanMeta } from "../lib/validate";
import { wholeName, type PieceInfo } from "../lib/pieces";
import type { BaseRecord, Source, SourceKind } from "../lib/types";

/**
 * Files live in a private Telegram channel the app creates for you ("TelePC").
 * Every file is one message: the document itself, plus a short caption that
 * records where it belongs. Mutable state (renames, trash, recognised text…)
 * lives in one JSON "sidecar" document in the same channel.
 */

export const CHANNEL_TITLE = "TelePC";
const MARK = "telepc-storage-v1";
const ABOUT = `Your TelePC files live here. Forward anything to this channel to add it. ${MARK}`;
const CHANNEL_KEY = "telepc.channel";
const CAPTION_TAG = "#telepc ";
export const SIDECAR_NAME = "telepc-state.json";

// TelePC used to be called Homy. Channels and captions written under the old
// name are still read, and the channel is renamed the first time it's found.
const LEGACY_TITLES = ["Homy"];
const LEGACY_MARKS = ["homy-storage-v1"];
const CAPTION_TAGS = [CAPTION_TAG, "#homy "];

export interface StorageChannel {
  id: string;
  accessHash: string;
  title: string;
}

export function peer(ch: StorageChannel): Api.InputPeerChannel {
  return new Api.InputPeerChannel({ channelId: bigInt(ch.id), accessHash: bigInt(ch.accessHash) });
}

export function messageLink(ch: StorageChannel, msgId?: number): string {
  return `https://t.me/c/${ch.id}/${msgId ?? 1}`;
}

function toStorage(c: Api.Channel): StorageChannel {
  return { id: c.id.toString(), accessHash: (c.accessHash ?? bigInt.zero).toString(), title: c.title };
}

export async function ensureChannel(client: TelegramClient): Promise<StorageChannel> {
  try {
    const cached = JSON.parse(localStorage.getItem(CHANNEL_KEY) ?? "null") as StorageChannel | null;
    if (cached) {
      const res = await client.invoke(
        new Api.channels.GetChannels({ id: [new Api.InputChannel({ channelId: bigInt(cached.id), accessHash: bigInt(cached.accessHash) })] }),
      );
      const c = res.chats[0];
      if (c instanceof Api.Channel && !c.left) return remember(await upgradeChannel(client, c));
    }
  } catch {
    /* fall through to a fresh lookup */
  }

  const titles = [CHANNEL_TITLE, ...LEGACY_TITLES];
  const marks = [MARK, ...LEGACY_MARKS];
  for await (const dialog of client.iterDialogs({})) {
    const e = dialog.entity;
    if (!(e instanceof Api.Channel) || !e.creator || !e.broadcast || !titles.includes(e.title)) continue;
    const full = await client.invoke(new Api.channels.GetFullChannel({ channel: e }));
    if (full.fullChat instanceof Api.ChannelFull && marks.some((m) => full.fullChat.about.includes(m))) {
      return remember(await upgradeChannel(client, e));
    }
  }

  const created = await client.invoke(new Api.channels.CreateChannel({ title: CHANNEL_TITLE, about: ABOUT, broadcast: true }));
  const chat = "chats" in created ? created.chats.find((c): c is Api.Channel => c instanceof Api.Channel) : undefined;
  if (!chat) throw new Error("Telegram didn't return the new channel");
  return remember(chat);
}

function remember(c: Api.Channel): StorageChannel {
  const ch = toStorage(c);
  localStorage.setItem(CHANNEL_KEY, JSON.stringify(ch));
  return ch;
}

/** Renames a channel made under TelePC's old name (Homy), and refreshes its description. */
async function upgradeChannel(client: TelegramClient, c: Api.Channel): Promise<Api.Channel> {
  if (c.title === CHANNEL_TITLE) return c;
  try {
    await client.invoke(new Api.channels.EditTitle({ channel: c, title: CHANNEL_TITLE }));
    c.title = CHANNEL_TITLE;
    await client.invoke(new Api.messages.EditChatAbout({ peer: c, about: ABOUT }));
  } catch {
    /* keep using it under the old name; we'll try again next time */
  }
  return c;
}

export function forgetChannel(): void {
  localStorage.removeItem(CHANNEL_KEY);
}

// ---- captions ---------------------------------------------------------------

export interface CaptionMeta {
  v: 1;
  k?: "state" | "check"; // the library state file, or a "Check Telegram storage" test file
  f?: string; // folder
  m?: number; // original modified time
  s?: { n: string; k: SourceKind; d?: string; u?: string };
  h?: string; // content hash
  ss?: 1; // screenshot
  t?: string; // caption text written in Telegram (files saved by the bot)
  in?: 1; // waiting in the Inbox to be filed
  x?: FileMeta; // what the file says about itself: date taken, camera, album, pages…
  p?: PieceInfo; // one piece of a file too large for one message
}

export function encodeCaption(meta: CaptionMeta): string {
  const head =
    meta.k === "state" ? "TelePC library state — please keep"
    : meta.k === "check" ? "TelePC storage check — safe to delete"
    : meta.in ? "📥 Inbox" : `📁 ${meta.f || "Home"}`;
  const build = (m: CaptionMeta) => `${head}\n${CAPTION_TAG}${JSON.stringify(m)}`;
  // A caption holds 1024 characters. Give up the least useful facts first: the source link, then
  // the finer photo details, then everything but the date taken.
  const attempts: CaptionMeta[] = [meta];
  const last = () => attempts[attempts.length - 1];
  if (meta.s?.u) attempts.push({ ...last(), s: { ...meta.s, u: undefined } });
  if (meta.x) {
    const { ln: _ln, ti: _ti, au: _au, al: _al, ...core } = meta.x;
    attempts.push({ ...last(), x: core });
    attempts.push({ ...last(), x: meta.x.t ? { t: meta.x.t } : undefined });
  }
  if (meta.t) attempts.push({ ...last(), t: meta.t.slice(0, 200) });
  for (const m of attempts) {
    const text = build(m);
    if (text.length <= 1024) return text;
  }
  return build({ ...last(), x: undefined, t: undefined, s: undefined }).slice(0, 1024);
}

export function decodeCaption(caption: string | undefined): CaptionMeta | undefined {
  if (!caption) return undefined;
  const tag = CAPTION_TAGS.find((t) => caption.includes(t));
  if (!tag) return undefined;
  try {
    const meta = JSON.parse(caption.slice(caption.indexOf(tag) + tag.length)) as CaptionMeta;
    // Captions come from the channel: check what's in them rather than trust it.
    if (meta && typeof meta === "object" && "x" in meta) meta.x = cleanMeta(meta.x);
    if (meta?.p && !(Number.isInteger(meta.p.i) && Number.isInteger(meta.p.n) && meta.p.i >= 1 && meta.p.i <= meta.p.n && meta.p.n <= 10_000 && Number.isFinite(meta.p.z) && typeof meta.p.g === "string" && typeof meta.p.mt === "string")) {
      return undefined;
    }
    return meta.v === 1 ? meta : undefined;
  } catch {
    return undefined;
  }
}

// ---- reading the channel ----------------------------------------------------

export type Parsed =
  | { type: "file"; rec: BaseRecord }
  | { type: "state"; id: number }
  | null;

function entityName(e: unknown): string | undefined {
  if (e instanceof Api.User) return [e.firstName, e.lastName].filter(Boolean).join(" ") || e.username || undefined;
  if (e instanceof Api.Channel || e instanceof Api.Chat) return e.title;
  return undefined;
}

function forwardSource(msg: Api.Message): Source | undefined {
  if (!msg.fwdFrom) return undefined;
  const fwd = msg.forward;
  const name = entityName(fwd?.chat) ?? entityName(fwd?.sender) ?? msg.fwdFrom.fromName ?? "Telegram";
  return { name, kind: "telegram" };
}

export function parseMessage(msg: Api.Message): Parsed {
  const meta = decodeCaption(msg.message);
  const media = msg.media;
  const addedAt = msg.date * 1000;
  let name: string | undefined;
  let size = 0;
  let mime = "application/octet-stream";
  let thumb = false;
  let width: number | undefined;
  let height: number | undefined;
  let duration: number | undefined;
  let docHash: string | undefined;
  let audio: BaseRecord["audio"];
  let strip: string | undefined;

  if (media instanceof Api.MessageMediaDocument && media.document instanceof Api.Document) {
    const doc = media.document;
    if (meta?.k === "state") return { type: "state", id: msg.id };
    if (meta?.k === "check") return null;
    size = doc.size.toJSNumber();
    mime = doc.mimeType || mime;
    docHash = `doc:${doc.id.toString()}`;
    thumb = !!doc.thumbs?.some((t) => !(t instanceof Api.PhotoStrippedSize) && !(t instanceof Api.PhotoPathSize));
    strip = stripOf(doc.thumbs);
    for (const a of doc.attributes) {
      if (a instanceof Api.DocumentAttributeFilename) name = a.fileName;
      else if (a instanceof Api.DocumentAttributeVideo) {
        width = a.w;
        height = a.h;
        duration = a.duration;
      } else if (a instanceof Api.DocumentAttributeImageSize) {
        width = a.w;
        height = a.h;
      } else if (a instanceof Api.DocumentAttributeAudio) {
        duration = a.duration;
        if (a.title || a.performer) audio = { title: a.title || undefined, artist: a.performer || undefined };
        if (!name && (a.title || a.performer)) name = `${[a.performer, a.title].filter(Boolean).join(" - ")}.${mime.split("/")[1] ?? "mp3"}`;
      }
    }
    if (!name) {
      const ext = mime.split("/")[1]?.replace("mpeg", "mp3").replace("quicktime", "mov") ?? "bin";
      const kind = mime.split("/")[0];
      name = `${kind === "video" ? "video" : kind === "audio" ? "audio" : "file"}_${new Date(addedAt).toISOString().slice(0, 19).replace(/[:T]/g, "-")}.${ext}`;
    }
  } else if (media instanceof Api.MessageMediaPhoto && media.photo instanceof Api.Photo) {
    const photo = media.photo;
    mime = "image/jpeg";
    thumb = true;
    docHash = `photo:${photo.id.toString()}`;
    strip = stripOf(photo.sizes);
    for (const s of photo.sizes) {
      if (s instanceof Api.PhotoSize) {
        if (s.w > (width ?? 0)) [width, height, size] = [s.w, s.h, s.size];
      } else if (s instanceof Api.PhotoSizeProgressive) {
        if (s.w > (width ?? 0)) [width, height, size] = [s.w, s.h, s.sizes[s.sizes.length - 1] ?? 0];
      }
    }
    name = `photo_${new Date(addedAt).toISOString().slice(0, 19).replace(/[:T]/g, "-")}.jpg`;
  } else {
    return null;
  }

  const source: Source | undefined = meta?.s
    ? { name: meta.s.n, kind: meta.s.k, domain: meta.s.d, url: meta.s.u }
    : forwardSource(msg) ?? sourceFromName(name);
  const note = meta ? meta.t : msg.message?.trim() || undefined;
  if (meta?.p) {
    // A piece of a larger file: it's named and typed as the whole, and the library joins them.
    name = wholeName(name);
    mime = meta.p.mt;
  }
  const takenAt = takenMs(meta?.x?.t);

  return {
    type: "file",
    rec: {
      id: msg.id,
      name,
      folder: meta?.f ?? "", // forwarded files land at the top level
      size,
      mime,
      createdAt: takenAt ?? meta?.m ?? addedAt,
      modified: typeof meta?.m === "number" ? meta.m : undefined,
      addedAt,
      source,
      hash: meta?.h ?? docHash,
      screenshot: !!meta?.ss || looksLikeScreenshot(name),
      width,
      height,
      duration,
      thumb,
      note,
      audio,
      // Files without TelePC's caption were posted or forwarded straight into the channel.
      inbox: !meta || !!meta.in || undefined,
      strip,
      meta: meta?.x,
      takenAt,
      piece: meta?.p,
    },
  };
}

export interface ListResult {
  files: BaseRecord[];
  states: number[];
  messages: Map<number, Api.Message>;
  maxId: number;
}

export async function listMessages(client: TelegramClient, ch: StorageChannel, minId = 0, onCount?: (n: number) => void): Promise<ListResult> {
  const out: ListResult = { files: [], states: [], messages: new Map(), maxId: minId };
  let n = 0;
  for await (const msg of client.iterMessages(peer(ch), { minId, waitTime: 0 })) {
    if (!(msg instanceof Api.Message)) continue;
    out.maxId = Math.max(out.maxId, msg.id);
    const parsed = parseMessage(msg);
    if (!parsed) continue;
    out.messages.set(msg.id, msg);
    if (parsed.type === "state") out.states.push(parsed.id);
    else out.files.push(parsed.rec);
    if (++n % 100 === 0) onCount?.(n);
  }
  return out;
}

export async function fetchMessages(client: TelegramClient, ch: StorageChannel, ids: number[]): Promise<Api.Message[]> {
  const res = await client.getMessages(peer(ch), { ids });
  return res.filter((m): m is Api.Message => m instanceof Api.Message);
}

// ---- uploading --------------------------------------------------------------

async function withRetry<T>(fn: () => Promise<T>, tries = 4): Promise<T> {
  let last: unknown;
  for (let i = 0; i < tries; i++) {
    try {
      return await fn();
    } catch (err) {
      last = err;
      const wait = (err as { seconds?: number }).seconds;
      await new Promise((r) => setTimeout(r, wait ? wait * 1000 : 800 * (i + 1)));
    }
  }
  throw last;
}

export interface SendOptions {
  file: Blob;
  name: string;
  mime: string;
  caption: string;
  thumb?: Blob;
  width?: number;
  height?: number;
  duration?: number;
  title?: string;
  artist?: string;
  onProgress?: (p: number) => void;
  signal?: AbortSignal;
}

function responseMessage(client: TelegramClient, request: unknown, result: unknown, ch: StorageChannel): Api.Message {
  const msg = client._getResponseMessage(request, result, peer(ch));
  if (msg instanceof Api.Message) return msg;
  throw new Error("Telegram didn't confirm the upload");
}

/**
 * Sends one file as one document message (force_file, so Telegram never recompresses it), then
 * checks what Telegram kept. From Tele-Photo: the file and its thumbnail go up side by side over
 * several connections, a refused thumbnail never loses the upload, and a stored copy whose size
 * differs from what was sent is deleted and reported rather than accepted.
 */
export async function sendDocument(client: TelegramClient, ch: StorageChannel, o: SendOptions): Promise<Api.Message> {
  const priority = uploadTicket();
  const [file, thumb] = await Promise.all([
    uploadBlob(client, o.file, o.name, { priority, onProgress: o.onProgress, signal: o.signal }),
    o.thumb ? uploadBlob(client, o.thumb, "thumb.jpg", { priority, signal: o.signal }).catch(() => undefined) : undefined,
  ]);
  const attributes: Api.TypeDocumentAttribute[] = [new Api.DocumentAttributeFilename({ fileName: o.name })];
  if (o.mime.startsWith("video/") && o.width && o.height) {
    attributes.push(new Api.DocumentAttributeVideo({ w: o.width, h: o.height, duration: Math.round(o.duration ?? 0), supportsStreaming: true }));
  } else if (o.mime.startsWith("image/") && o.width && o.height) {
    attributes.push(new Api.DocumentAttributeImageSize({ w: o.width, h: o.height }));
  } else if (o.mime.startsWith("audio/")) {
    attributes.push(new Api.DocumentAttributeAudio({ duration: Math.round(o.duration ?? 0), title: o.title, performer: o.artist }));
  }
  const send = async (withThumb: typeof thumb) => {
    const request = new Api.messages.SendMedia({
      peer: peer(ch),
      media: new Api.InputMediaUploadedDocument({ file, mimeType: o.mime, attributes, thumb: withThumb, forceFile: true }),
      message: o.caption,
      randomId: generateRandomLong(true),
      silent: true,
    });
    // The same randomId on a retry, so Telegram can't post the file twice.
    const result = await withRetry(() => client.invoke(request), 2);
    return responseMessage(client, request, result, ch);
  };
  let msg: Api.Message;
  try {
    msg = await send(thumb);
  } catch (e) {
    if (!thumb || !/THUMB/i.test(e instanceof Error ? e.message : String(e))) throw e;
    msg = await send(undefined);
  }
  const media = msg.media;
  const intact =
    media instanceof Api.MessageMediaDocument && media.document instanceof Api.Document && media.document.size.toJSNumber() === o.file.size;
  if (!intact) {
    await deleteMessages(client, ch, [msg.id]).catch(() => undefined);
    throw new Error("Telegram didn't keep an unchanged copy of this file, so it was removed. Try again.");
  }
  return msg;
}

/** Telegram's servers fetch the URL themselves, so there are no CORS limits. */
export async function sendFromUrl(client: TelegramClient, ch: StorageChannel, url: string, caption: string): Promise<Api.Message> {
  const request = new Api.messages.SendMedia({
    peer: peer(ch),
    media: new Api.InputMediaDocumentExternal({ url }),
    message: caption,
    randomId: generateRandomLong(true),
  });
  const result = await client.invoke(request);
  return responseMessage(client, request, result, ch);
}

export async function deleteMessages(client: TelegramClient, ch: StorageChannel, ids: number[]): Promise<void> {
  for (let i = 0; i < ids.length; i += 100) {
    await withRetry(() => client.deleteMessages(peer(ch), ids.slice(i, i + 100), { revoke: true }));
  }
}

// ---- privacy --------------------------------------------------------------------

export interface PrivacyReport {
  public: boolean; // has a public username, so anyone can open it
  others: string[]; // people besides you who are in it (bots aside)
}

/**
 * The library should be a private channel only you are in. That's assumed when TelePC creates it,
 * but you can change it later in Telegram, so it's checked (Tele-Photo audit, finding S5).
 */
export async function checkPrivacy(client: TelegramClient, ch: StorageChannel): Promise<PrivacyReport> {
  const channel = new Api.InputChannel({ channelId: bigInt(ch.id), accessHash: bigInt(ch.accessHash) });
  const res = await client.invoke(new Api.channels.GetChannels({ id: [channel] }));
  const c = res.chats[0];
  const isPublic = c instanceof Api.Channel && (!!c.username || !!c.usernames?.some((u) => u.active));
  const people = await client.invoke(
    new Api.channels.GetParticipants({ channel, filter: new Api.ChannelParticipantsRecent(), offset: 0, limit: 50, hash: bigInt.zero }),
  );
  const others =
    people instanceof Api.channels.ChannelParticipants
      ? people.users
          .filter((u): u is Api.User => u instanceof Api.User && !u.self && !u.bot)
          .map((u) => [u.firstName, u.lastName].filter(Boolean).join(" ") || (u.username ? `@${u.username}` : "someone"))
      : [];
  return { public: isPublic, others };
}

// ---- the Telegram bot ---------------------------------------------------------

/**
 * Makes a bot an admin of the storage channel, allowed to post (to file what
 * you send it) and edit its own posts. Returns the bot's @username.
 */
export async function connectBot(client: TelegramClient, ch: StorageChannel, username: string): Promise<string> {
  const handle = username.trim().replace(/^@/, "").replace(/^https?:\/\/t\.me\//i, "");
  if (!/^[A-Za-z0-9_]{5,32}$/.test(handle)) throw new Error("That doesn't look like a Telegram username");
  const res = await client.invoke(new Api.contacts.ResolveUsername({ username: handle }));
  const user = res.users.find((u): u is Api.User => u instanceof Api.User);
  if (!user) throw new Error(`@${handle} isn't a Telegram account`);
  if (!user.bot) throw new Error(`@${handle} is a person, not a bot`);
  await client.invoke(
    new Api.channels.EditAdmin({
      channel: new Api.InputChannel({ channelId: bigInt(ch.id), accessHash: bigInt(ch.accessHash) }),
      userId: new Api.InputUser({ userId: user.id, accessHash: user.accessHash ?? bigInt.zero }),
      adminRights: new Api.ChatAdminRights({ postMessages: true, editMessages: true }),
      rank: "TelePC bot",
    }),
  );
  return user.username ?? handle;
}

export async function disconnectBot(client: TelegramClient, ch: StorageChannel, username: string): Promise<void> {
  const res = await client.invoke(new Api.contacts.ResolveUsername({ username: username.replace(/^@/, "") }));
  const user = res.users.find((u): u is Api.User => u instanceof Api.User);
  if (!user) return;
  const channel = new Api.InputChannel({ channelId: bigInt(ch.id), accessHash: bigInt(ch.accessHash) });
  const participant = new Api.InputPeerUser({ userId: user.id, accessHash: user.accessHash ?? bigInt.zero });
  // Take away its admin rights, then remove it (a ban lifted straight away).
  await client.invoke(
    new Api.channels.EditAdmin({
      channel,
      userId: new Api.InputUser({ userId: user.id, accessHash: user.accessHash ?? bigInt.zero }),
      adminRights: new Api.ChatAdminRights({}),
      rank: "",
    }),
  );
  try {
    await client.invoke(new Api.channels.EditBanned({ channel, participant, bannedRights: new Api.ChatBannedRights({ untilDate: 0, viewMessages: true }) }));
    await client.invoke(new Api.channels.EditBanned({ channel, participant, bannedRights: new Api.ChatBannedRights({ untilDate: 0 }) }));
  } catch {
    /* already gone */
  }
}

// ---- downloading ------------------------------------------------------------

export async function downloadMessage(client: TelegramClient, msg: Api.Message, onProgress?: (p: number) => void): Promise<Uint8Array> {
  const result = await client.downloadMedia(msg, {
    progressCallback: (got, total) => {
      const t = Number(total);
      if (t) onProgress?.(Number(got) / t);
    },
  });
  if (!result || typeof result === "string") throw new Error("Download failed");
  return new Uint8Array(result);
}

/** A medium thumbnail (~320 px) for grids and avatars. */
export async function downloadThumb(client: TelegramClient, msg: Api.Message): Promise<Uint8Array | undefined> {
  const media = msg.media;
  let sizes: Api.TypePhotoSize[] = [];
  if (media instanceof Api.MessageMediaDocument && media.document instanceof Api.Document) sizes = media.document.thumbs ?? [];
  else if (media instanceof Api.MessageMediaPhoto && media.photo instanceof Api.Photo) sizes = media.photo.sizes;
  const usable = sizes.filter(
    (s): s is Api.PhotoSize | Api.PhotoCachedSize | Api.PhotoSizeProgressive =>
      s instanceof Api.PhotoSize || s instanceof Api.PhotoCachedSize || s instanceof Api.PhotoSizeProgressive,
  );
  if (!usable.length) return undefined;
  usable.sort((a, b) => a.w - b.w);
  const pick = usable.find((s) => s.w >= 300) ?? usable[usable.length - 1];
  if (pick instanceof Api.PhotoCachedSize) return new Uint8Array(pick.bytes);
  const result = await client.downloadMedia(msg, { thumb: pick });
  if (!result || typeof result === "string") return undefined;
  return new Uint8Array(result);
}
