import { DurableObject } from "cloudflare:workers";
import {
  baseName, childrenOf, cleanName, crumbs, encodeCaption, folderPaths, isSidecarCaption, isSidecarName, joinPath, parentOf,
  type CaptionMeta,
} from "./telepc";
import {
  Bot, TelegramError, escapeHtml, type CallbackQuery, type ChatMemberUpdated, type InlineButton, type Keyboard, type Message,
  type MessageOrigin, type Update,
} from "./telegram";

export interface Env {
  TELEPC: DurableObjectNamespace<TelePCBot>;
  BOT_TOKEN: string;
  OWNER_ID: string;
  WEBHOOK_SECRET: string;
  TG_API?: string; // only for local testing against a fake Telegram
}

/**
 * How TelePC's bot works:
 *
 * 1. You send or forward files to the bot in a private chat.
 * 2. Files that arrive close together (an album, a multi-select share) become
 *    one batch, and the bot asks once where they should go, with buttons for
 *    your folders (read from the website's synced `telepc-state.json`).
 * 3. When you pick a folder, the bot copies each message into your TelePC channel
 *    with a caption naming that folder. Copying happens on Telegram's servers:
 *    nothing is uploaded again, and there's no size limit.
 * 4. "Decide later" files go to the website's Inbox, where you drag them into a folder.
 *
 * All state lives in one Durable Object, so updates are handled in order.
 */

const DEBOUNCE_MS = 2500; // files arriving within this gap share one question
const PAGE_SIZE = 8; // folders per page of buttons
const BATCH_TTL = 7 * 24 * 3600_000;

interface Item {
  mid: number; // message id in the private chat
  name: string;
  date: number; // ms
  compressed?: boolean; // sent as Photo/Video, so Telegram recompressed it
  noCaption?: boolean; // round videos can't carry a caption
  src?: string; // where a forwarded file came from
  note?: string; // the caption you wrote
}

interface Pending {
  chat: number;
  items: Item[];
  due: number;
}

interface Batch {
  id: number;
  chat: number;
  prompt?: number;
  items: Item[];
  cwd: string; // the folder being browsed
  page: number;
  shown: string[]; // folder paths behind the buttons on screen
  state: "open" | "saving";
  target?: { folder: string; inbox: boolean };
  done: number;
  failed: string[];
  created: number;
}

interface ChannelInfo {
  id: number;
  title: string;
}

interface SidecarRef {
  fileId: string;
  msgId: number;
  size?: number;
}

interface FolderCache {
  msgId: number;
  paths: string[];
  error?: string;
}

interface Ask {
  batch: number;
  chat: number;
  ask: number; // the "name of the new folder?" message
  at: number;
}

// ---------------------------------------------------------------------------
// Worker entry: webhook + one-time setup
// ---------------------------------------------------------------------------

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);

    if (url.pathname === "/webhook" && req.method === "POST") {
      if (!env.WEBHOOK_SECRET || req.headers.get("X-Telegram-Bot-Api-Secret-Token") !== env.WEBHOOK_SECRET) {
        return new Response("Forbidden", { status: 403 });
      }
      const update = (await req.json()) as Update;
      try {
        await env.TELEPC.get(env.TELEPC.idFromName("main")).handle(update);
      } catch (e) {
        // Answer 200 anyway: a failing update would otherwise be redelivered forever.
        console.error("update failed", update.update_id, e);
      }
      return new Response("ok");
    }

    if (url.pathname === "/setup") {
      if (!env.WEBHOOK_SECRET || url.searchParams.get("key") !== env.WEBHOOK_SECRET) {
        return new Response("Add ?key=<WEBHOOK_SECRET> to the URL.", { status: 403 });
      }
      return Response.json(await setup(env, `${url.origin}/webhook`));
    }

    return new Response("TelePC bot is running. Talk to it on Telegram.", { headers: { "content-type": "text/plain; charset=utf-8" } });
  },
};

async function setup(env: Env, webhook: string) {
  const bot = new Bot(env.BOT_TOKEN, env.TG_API || undefined);
  const me = await bot.call<{ username: string }>("getMe");
  await bot.call("setWebhook", {
    url: webhook,
    secret_token: env.WEBHOOK_SECRET,
    allowed_updates: ["message", "callback_query", "channel_post", "my_chat_member"],
    max_connections: 1, // in order, one at a time
  });
  await bot.call("setMyCommands", {
    commands: [
      { command: "start", description: "How to use TelePC's bot" },
      { command: "status", description: "Is the bot connected to your TelePC channel?" },
    ],
  });
  await bot.call("setMyName", { name: "TelePC" }).catch(() => undefined); // rate-limited by Telegram; fine to skip
  await bot.call("setMyDescription", {
    description: "Send me files, photos, videos or music and I'll file them in your TelePC library, in the folder you choose.",
  });
  await bot.call("setMyShortDescription", { short_description: "Files anything you send into your TelePC folders." });
  const info = await bot.call("getWebhookInfo");
  return { ok: true, bot: `@${me.username}`, owner: env.OWNER_ID || "(OWNER_ID not set)", webhook: info };
}

// ---------------------------------------------------------------------------
// The bot
// ---------------------------------------------------------------------------

export class TelePCBot extends DurableObject<Env> {
  private readonly bot: Bot;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.bot = new Bot(env.BOT_TOKEN, env.TG_API || undefined);
  }

  private get owner(): number {
    return Number(this.env.OWNER_ID) || 0;
  }

  private get store() {
    return this.ctx.storage;
  }

  async handle(update: Update): Promise<void> {
    if (update.message) await this.onMessage(update.message);
    else if (update.callback_query) await this.onCallback(update.callback_query);
    else if (update.channel_post) await this.onChannelPost(update.channel_post);
    else if (update.my_chat_member) await this.onMembership(update.my_chat_member);
  }

  // ---- private chat -------------------------------------------------------

  private async onMessage(m: Message): Promise<void> {
    if (m.chat.type !== "private" || !m.from) return;
    if (!this.owner) {
      await this.bot.send(
        m.chat.id,
        `Almost ready! Set this bot's <code>OWNER_ID</code> secret to <code>${m.from.id}</code> (your Telegram ID) and deploy again. Until then I won't accept files.`,
      );
      return;
    }
    if (m.from.id !== this.owner) {
      await this.bot.send(m.chat.id, "This is a private TelePC bot. It only files things for its owner.");
      return;
    }

    const text = m.text?.trim();
    if (text?.startsWith("/")) return this.command(m.chat.id, text.split(/[\s@]/)[0].toLowerCase());

    const item = itemOf(m);
    if (item) return this.enqueue(m.chat.id, item);

    if (text) {
      const ask = await this.store.get<Ask>("ask");
      if (ask && Date.now() - ask.at < 30 * 60_000) return this.newFolder(ask, text, m.message_id);
      await this.bot.send(m.chat.id, "Send me a file, photo, video or song and I'll ask which TelePC folder it goes in.");
      return;
    }
    if (m.sticker) await this.bot.send(m.chat.id, "Stickers can't be saved to TelePC. Send it as a file instead.");
  }

  private async command(chat: number, cmd: string): Promise<void> {
    const channel = await this.store.get<ChannelInfo>("channel");
    const folders = await this.folders();
    if (cmd === "/status") {
      const lines = [
        channel ? `✅ Connected to your channel <b>${escapeHtml(channel.title)}</b>.` : "⚠️ Not connected to your TelePC channel yet.",
        folders.known
          ? `📁 I know ${folders.paths.length} folder${folders.paths.length === 1 ? "" : "s"}.`
          : "📁 I haven't seen your folder list yet. Open the TelePC website once and it will sync.",
      ];
      if (folders.error) lines.push(`⚠️ Couldn't read your latest folder list: ${escapeHtml(folders.error)}`);
      await this.bot.send(chat, lines.join("\n"));
      return;
    }
    await this.bot.send(
      chat,
      [
        "<b>Hi! I put things in your TelePC library.</b>",
        "",
        "Send or forward me files, photos, videos or music. Send a whole album at once if you like. I'll ask once which folder they go in. Pick one, or tap <b>Decide later</b> to sort them on the TelePC website's Inbox.",
        "",
        "💡 Send photos and videos <b>as a File</b> to keep their original quality.",
        "",
        channel
          ? `✅ Connected to <b>${escapeHtml(channel.title)}</b>.`
          : "⚠️ <b>Not connected yet.</b> On the TelePC website open Settings → Account → Telegram bot, type my username and press Connect.",
      ].join("\n"),
    );
  }

  private async enqueue(chat: number, item: Item): Promise<void> {
    // No network calls between the read and the write, so concurrent updates can't clobber each other.
    const pending = (await this.store.get<Pending>("pending")) ?? { chat, items: [], due: 0 };
    pending.items.push(item);
    pending.due = Date.now() + DEBOUNCE_MS;
    await this.store.put("pending", pending);
    await this.schedule(pending.due);
  }

  private async newFolder(ask: Ask, text: string, replyId: number): Promise<void> {
    await this.store.delete("ask");
    const b = await this.store.get<Batch>(`b:${ask.batch}`);
    const name = cleanName(text);
    await this.bot.call("deleteMessages", { chat_id: ask.chat, message_ids: [ask.ask, replyId] }).catch(() => undefined);
    if (!b || b.state !== "open") return;
    if (!name) {
      await this.showPrompt(b);
      return;
    }
    await this.startSave(b, { folder: joinPath(b.cwd, name), inbox: false });
  }

  // ---- buttons ------------------------------------------------------------

  private async onCallback(q: CallbackQuery): Promise<void> {
    const answer = (text?: string, alert = false) =>
      this.bot.call("answerCallbackQuery", { callback_query_id: q.id, text, show_alert: alert }).catch(() => undefined);
    if (q.from.id !== this.owner) return void (await answer("This is a private TelePC bot."));

    const [op, id, arg] = (q.data ?? "").split(":");
    const b = await this.store.get<Batch>(`b:${id}`);
    if (!b) {
      await answer("This question has expired. Send the files again.");
      if (q.message) await this.bot.edit(q.message.chat.id, q.message.message_id, "⌛ This question expired. Send the files again.");
      return;
    }
    if (b.state !== "open") return void (await answer("Already saving…"));

    switch (op) {
      case "o": {
        const path = b.shown[Number(arg)];
        if (path !== undefined) [b.cwd, b.page] = [path, 0];
        break;
      }
      case "u":
        [b.cwd, b.page] = [parentOf(b.cwd), 0];
        break;
      case "p":
        b.page = Math.max(0, Number(arg) || 0);
        break;
      case "s":
      case "l": {
        if (!(await this.store.get<ChannelInfo>("channel"))) {
          await answer("Connect me to your TelePC channel first: on the website open Settings → Account → Telegram bot.", true);
          return;
        }
        await answer(op === "l" ? "Sending to your Inbox…" : `Saving to ${crumbs(b.cwd)}…`);
        await this.startSave(b, op === "l" ? { folder: "", inbox: true } : { folder: b.cwd, inbox: false });
        return;
      }
      case "n": {
        await answer();
        const ask = await this.bot.send(b.chat, `Name of the new folder in <b>${escapeHtml(crumbs(b.cwd))}</b>?`, {
          reply_markup: { force_reply: true, input_field_placeholder: "Folder name" },
        });
        await this.store.put("ask", { batch: b.id, chat: b.chat, ask: ask.message_id, at: Date.now() } satisfies Ask);
        return;
      }
      case "x":
        await this.store.delete(`b:${b.id}`);
        await answer("Cancelled");
        if (b.prompt) await this.bot.edit(b.chat, b.prompt, `✖️ Cancelled. ${describe(b.items)} not saved.`);
        return;
    }
    await this.store.put(`b:${b.id}`, b);
    await answer();
    await this.showPrompt(b);
  }

  // ---- the channel --------------------------------------------------------

  /** The website posts a fresh state file whenever your library changes. Remember the newest. */
  private async onChannelPost(m: Message): Promise<void> {
    if (!isSidecarName(m.document?.file_name) || !isSidecarCaption(m.caption)) return;
    let channel = await this.store.get<ChannelInfo>("channel");
    if (!channel) channel = await this.adopt(m.chat);
    if (!channel || m.chat.id !== channel.id) return;
    if (!m.document) return;
    const cur = await this.store.get<SidecarRef>("sidecar");
    if (!cur || m.message_id > cur.msgId) {
      await this.store.put("sidecar", { fileId: m.document.file_id, msgId: m.message_id, size: m.document.file_size } satisfies SidecarRef);
    }
  }

  /**
   * The bot can already be an admin of the channel without remembering it (its
   * memory was reset, e.g. by a redeploy under a new name). When the website
   * posts its state file there, take that channel back, but only if its owner
   * runs it.
   */
  private async adopt(chat: Message["chat"]): Promise<ChannelInfo | undefined> {
    if (chat.type !== "channel" || !this.owner) return undefined;
    try {
      const member = await this.bot.call<{ status: string }>("getChatMember", { chat_id: chat.id, user_id: this.owner });
      if (member.status !== "creator" && member.status !== "administrator") return undefined;
    } catch {
      return undefined;
    }
    const channel: ChannelInfo = { id: chat.id, title: chat.title ?? "TelePC" };
    await this.store.put("channel", channel);
    await this.bot.send(this.owner, `✅ Connected to your channel <b>${escapeHtml(channel.title)}</b>. Send me files and I'll file them in TelePC.`).catch(() => undefined);
    return channel;
  }

  private async onMembership(u: ChatMemberUpdated): Promise<void> {
    const status = u.new_chat_member.status;
    const active = status === "administrator" || status === "member";
    if (u.chat.type !== "channel") {
      if (active && u.chat.type !== "private") await this.bot.call("leaveChat", { chat_id: u.chat.id }).catch(() => undefined);
      return;
    }
    if (active && u.from.id !== this.owner) {
      // Someone else added the bot to their channel: don't stay.
      await this.bot.call("leaveChat", { chat_id: u.chat.id }).catch(() => undefined);
      return;
    }
    const current = await this.store.get<ChannelInfo>("channel");
    if (status === "administrator") {
      const channel: ChannelInfo = { id: u.chat.id, title: u.chat.title ?? "TelePC" };
      if (current?.id !== channel.id) {
        await this.store.delete(["sidecar", "folders"]);
      }
      await this.store.put("channel", channel);
      if (this.owner) {
        const canPost = u.new_chat_member.can_post_messages !== false;
        await this.bot.send(
          this.owner,
          canPost
            ? `✅ Connected to your channel <b>${escapeHtml(channel.title)}</b>. Send me files and I'll file them in TelePC.`
            : `⚠️ I'm an admin in <b>${escapeHtml(channel.title)}</b> but can't post messages there. Turn on "Post messages" for me in the channel's admin settings.`,
        ).catch(() => undefined);
      }
    } else if (current?.id === u.chat.id) {
      await this.store.delete(["channel", "sidecar", "folders"]);
      if (this.owner) {
        await this.bot.send(this.owner, "⚠️ I was removed from your TelePC channel, so I can't save files any more. Reconnect me from the TelePC website.").catch(() => undefined);
      }
    }
  }

  private async folders(): Promise<{ paths: string[]; known: boolean; error?: string }> {
    const ref = await this.store.get<SidecarRef>("sidecar");
    const cache = await this.store.get<FolderCache>("folders");
    if (ref && cache?.msgId !== ref.msgId) {
      try {
        const sidecar = JSON.parse(new TextDecoder().decode(await this.bot.download(ref.fileId)));
        const fresh: FolderCache = { msgId: ref.msgId, paths: folderPaths(sidecar) };
        await this.store.put("folders", fresh);
        return { paths: fresh.paths, known: true };
      } catch (e) {
        const error = e instanceof TelegramError ? e.description : e instanceof Error ? e.message : String(e);
        // Keep using the last good list. Remember the failure so we don't download it on every tap.
        await this.store.put("folders", { msgId: ref.msgId, paths: cache?.paths ?? [], error } satisfies FolderCache);
        return { paths: cache?.paths ?? [], known: !!cache, error };
      }
    }
    return { paths: cache?.paths ?? [], known: !!cache, error: cache?.error };
  }

  // ---- the question -------------------------------------------------------

  private async render(b: Batch): Promise<{ text: string; keyboard: Keyboard }> {
    const channel = await this.store.get<ChannelInfo>("channel");
    const { paths, known } = await this.folders();
    if (b.cwd && !paths.includes(b.cwd)) [b.cwd, b.page] = ["", 0]; // the folder was removed meanwhile

    const lines = [`📥 <b>Where should ${describe(b.items, true)} go?</b>`];
    if (b.items.length > 1) {
      const names = b.items.slice(0, 6).map((it) => `• ${escapeHtml(it.name)}`);
      if (b.items.length > 6) names.push(`• …and ${b.items.length - 6} more`);
      lines.push(names.join("\n"));
    }
    if (!channel) {
      lines.push("", "⚠️ I'm not connected to your TelePC channel yet. On the TelePC website open <b>Settings → Account → Telegram bot</b> and press Connect, then tap Try again.");
      return {
        text: lines.join("\n"),
        keyboard: { inline_keyboard: [[btn("🔄 Try again", `r:${b.id}`), btn("✖️ Cancel", `x:${b.id}`)]] },
      };
    }

    lines.push("", `📂 <b>${escapeHtml(crumbs(b.cwd))}</b>`);
    if (!known) lines.push("<i>I haven't seen your folders yet. Open the TelePC website once so it syncs, then tap Try again.</i>");

    const children = childrenOf(paths, b.cwd);
    const pages = Math.max(1, Math.ceil(children.length / PAGE_SIZE));
    b.page = Math.min(b.page, pages - 1);
    b.shown = children.slice(b.page * PAGE_SIZE, (b.page + 1) * PAGE_SIZE);

    const rows: InlineButton[][] = [];
    for (let i = 0; i < b.shown.length; i += 2) {
      rows.push(b.shown.slice(i, i + 2).map((p, j) => btn(`📁 ${baseName(p)}`, `o:${b.id}:${i + j}`)));
    }
    if (pages > 1) {
      rows.push([
        btn(b.page > 0 ? "‹ Prev" : "·", b.page > 0 ? `p:${b.id}:${b.page - 1}` : `r:${b.id}`),
        btn(`${b.page + 1} / ${pages}`, `r:${b.id}`),
        btn(b.page < pages - 1 ? "Next ›" : "·", b.page < pages - 1 ? `p:${b.id}:${b.page + 1}` : `r:${b.id}`),
      ]);
    }
    rows.push([btn(`✅ Save in ${b.cwd ? baseName(b.cwd) : "Home"}`, `s:${b.id}`)]);
    rows.push(b.cwd ? [btn("⬅️ Back", `u:${b.id}`), btn("➕ New folder", `n:${b.id}`)] : [btn("➕ New folder", `n:${b.id}`)]);
    rows.push([btn("📥 Decide later", `l:${b.id}`), btn("✖️ Cancel", `x:${b.id}`)]);
    if (!known) rows.push([btn("🔄 Try again", `r:${b.id}`)]);
    return { text: lines.join("\n"), keyboard: { inline_keyboard: rows } };
  }

  private async showPrompt(b: Batch): Promise<void> {
    const { text, keyboard } = await this.render(b);
    await this.store.put(`b:${b.id}`, b);
    if (b.prompt && (await this.bot.edit(b.chat, b.prompt, text, keyboard))) return;
    const msg = await this.bot.send(b.chat, text, {
      reply_markup: keyboard,
      reply_parameters: { message_id: b.items[0].mid, allow_sending_without_reply: true },
    });
    b.prompt = msg.message_id;
    await this.store.put(`b:${b.id}`, b);
  }

  private async openBatch(p: Pending): Promise<void> {
    const id = ((await this.store.get<number>("seq")) ?? 0) + 1;
    await this.store.put("seq", id);
    const b: Batch = { id, chat: p.chat, items: p.items, cwd: "", page: 0, shown: [], state: "open", done: 0, failed: [], created: Date.now() };
    await this.store.put(`b:${id}`, b);
    await this.showPrompt(b);
  }

  // ---- saving -------------------------------------------------------------

  private async startSave(b: Batch, target: { folder: string; inbox: boolean }): Promise<void> {
    b.state = "saving";
    b.target = target;
    await this.store.put(`b:${b.id}`, b);
    if (b.prompt) {
      const where = target.inbox ? "your TelePC Inbox" : `📁 ${escapeHtml(crumbs(target.folder))}`;
      await this.bot.edit(b.chat, b.prompt, `⏳ Saving ${describe(b.items)} to ${where}…`).catch(() => undefined);
    }
    await this.schedule(Date.now());
  }

  /** Runs inside alarm(), which Cloudflare retries if it throws, so progress is stored after every file. */
  private async runSave(b: Batch): Promise<void> {
    const key = `b:${b.id}`;
    const channel = await this.store.get<ChannelInfo>("channel");
    const target = b.target ?? { folder: "", inbox: true };
    let blocked = !channel;
    for (let i = b.done; i < b.items.length && !blocked; i++) {
      const it = b.items[i];
      const meta: CaptionMeta = {
        v: 1,
        f: target.folder,
        m: it.date,
        s: it.src ? { n: it.src, k: "telegram" } : undefined,
        t: it.note,
        in: target.inbox ? 1 : undefined,
      };
      try {
        await this.bot.call("copyMessage", {
          chat_id: channel!.id,
          from_chat_id: b.chat,
          message_id: it.mid,
          disable_notification: true,
          ...(it.noCaption ? {} : { caption: encodeCaption(meta) }),
        });
      } catch (e) {
        if (!(e instanceof TelegramError)) throw e; // network trouble: the alarm retries from this file
        if (e.noAccess) {
          blocked = true;
          break;
        }
        b.failed.push(it.name);
      }
      b.done = i + 1;
      await this.store.put(key, b);
      if (b.prompt && b.items.length > 4 && b.done % 5 === 0 && b.done < b.items.length) {
        await this.bot.edit(b.chat, b.prompt, `⏳ Saving… ${b.done} of ${b.items.length}`).catch(() => undefined);
      }
    }

    await this.store.delete(key);
    const saved = b.items.slice(0, b.done).filter((it) => !b.failed.includes(it.name));
    const lines: string[] = [];
    if (blocked) {
      lines.push("⚠️ I can't post in your TelePC channel any more. Reconnect me from the TelePC website (Settings → Account → Telegram bot), then send the files again.");
      if (saved.length) lines.push(`(${describe(saved)} saved before that.)`);
    } else if (target.inbox) {
      lines.push(`📥 Put ${describe(saved, true)} in your TelePC <b>Inbox</b>. Sort ${saved.length === 1 ? "it" : "them"} into a folder on the website.`);
    } else {
      lines.push(`✅ Saved ${describe(saved, true)} to 📁 <b>${escapeHtml(crumbs(target.folder))}</b>.`);
    }
    if (b.failed.length) lines.push(`⚠️ Couldn't save: ${b.failed.map(escapeHtml).join(", ")}`);
    if (saved.some((it) => it.compressed)) {
      lines.push("", "💡 Photos and videos sent as Photo/Video are compressed by Telegram. To keep the originals, send them as a <b>File</b>.");
    }
    const text = lines.join("\n");
    if (!b.prompt || !(await this.bot.edit(b.chat, b.prompt, text).catch(() => false))) {
      await this.bot.send(b.chat, text).catch(() => undefined);
    }
  }

  // ---- timers -------------------------------------------------------------

  private async schedule(at: number): Promise<void> {
    const current = await this.store.getAlarm();
    if (current === null || at < current) await this.store.setAlarm(at);
  }

  async alarm(): Promise<void> {
    const now = Date.now();
    const pending = await this.store.get<Pending>("pending");
    if (pending && pending.due <= now) {
      await this.store.delete("pending");
      await this.openBatch(pending);
    }

    const batches = await this.store.list<Batch>({ prefix: "b:" });
    for (const b of batches.values()) {
      if (b.state === "saving") await this.runSave(b);
      else if (!b.prompt) await this.showPrompt(b); // sending the question failed last time
      else if (now - b.created > BATCH_TTL) await this.store.delete(`b:${b.id}`);
    }

    const next = await this.store.get<Pending>("pending");
    if (next) await this.schedule(next.due);
  }
}

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

function btn(text: string, data: string): InlineButton {
  return { text, callback_data: data };
}

/** "report.pdf" or "4 files" (bold names when `bold`). */
function describe(items: Item[], bold = false): string {
  if (items.length === 1) return bold ? `<b>${escapeHtml(items[0].name)}</b>` : escapeHtml(items[0].name);
  if (!items.length) return "nothing";
  return `${items.length} files`;
}

function stamp(ms: number): string {
  return new Date(ms).toISOString().slice(0, 19).replace(/[:T]/g, "-");
}

function originName(o: MessageOrigin | undefined): string | undefined {
  if (!o) return undefined;
  switch (o.type) {
    case "user":
      return [o.sender_user.first_name, o.sender_user.last_name].filter(Boolean).join(" ") || o.sender_user.username;
    case "hidden_user":
      return o.sender_user_name;
    case "chat":
      return o.sender_chat.title;
    case "channel":
      return o.chat.title;
  }
}

/** The file in a message, if it has one. */
function itemOf(m: Message): Item | undefined {
  const date = (m.forward_origin?.date ?? m.date) * 1000;
  const base = { mid: m.message_id, date, src: originName(m.forward_origin), note: m.caption?.trim() || undefined };
  if (m.document) return { ...base, name: m.document.file_name || `file_${stamp(date)}` };
  if (m.photo) return { ...base, name: `photo_${stamp(date)}.jpg`, compressed: true };
  if (m.video) return { ...base, name: m.video.file_name || `video_${stamp(date)}.mp4`, compressed: true };
  if (m.audio) {
    const tagged = [m.audio.performer, m.audio.title].filter(Boolean).join(" - ");
    return { ...base, name: m.audio.file_name || `${tagged || `audio_${stamp(date)}`}.mp3` };
  }
  if (m.voice) return { ...base, name: `voice_${stamp(date)}.ogg` };
  if (m.animation) return { ...base, name: m.animation.file_name || `animation_${stamp(date)}.mp4` };
  if (m.video_note) return { ...base, name: `round_video_${stamp(date)}.mp4`, noCaption: true };
  return undefined;
}
