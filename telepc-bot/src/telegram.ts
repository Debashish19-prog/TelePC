/** The slice of the Telegram Bot API that TelePC's bot uses. */

export interface User {
  id: number;
  is_bot: boolean;
  first_name: string;
  last_name?: string;
  username?: string;
}

export interface Chat {
  id: number;
  type: "private" | "group" | "supergroup" | "channel";
  title?: string;
  username?: string;
  first_name?: string;
  last_name?: string;
}

export interface FileInfo {
  file_id: string;
  file_unique_id: string;
  file_name?: string;
  mime_type?: string;
  file_size?: number;
}

export interface Audio extends FileInfo {
  title?: string;
  performer?: string;
}

export type MessageOrigin =
  | { type: "user"; date: number; sender_user: User }
  | { type: "hidden_user"; date: number; sender_user_name: string }
  | { type: "chat"; date: number; sender_chat: Chat; author_signature?: string }
  | { type: "channel"; date: number; chat: Chat; message_id: number; author_signature?: string };

export interface Message {
  message_id: number;
  date: number;
  chat: Chat;
  from?: User;
  text?: string;
  caption?: string;
  media_group_id?: string;
  document?: FileInfo;
  photo?: (FileInfo & { width: number; height: number })[];
  video?: FileInfo & { width: number; height: number; duration: number };
  audio?: Audio;
  voice?: FileInfo;
  animation?: FileInfo;
  video_note?: FileInfo;
  sticker?: FileInfo;
  forward_origin?: MessageOrigin;
  reply_to_message?: Message;
}

export interface CallbackQuery {
  id: string;
  from: User;
  message?: Message;
  data?: string;
}

export interface ChatMember {
  status: "creator" | "administrator" | "member" | "restricted" | "left" | "kicked";
  user: User;
  can_post_messages?: boolean;
}

export interface ChatMemberUpdated {
  chat: Chat;
  from: User;
  date: number;
  old_chat_member: ChatMember;
  new_chat_member: ChatMember;
}

export interface Update {
  update_id: number;
  message?: Message;
  channel_post?: Message;
  callback_query?: CallbackQuery;
  my_chat_member?: ChatMemberUpdated;
}

export interface InlineButton {
  text: string;
  callback_data?: string;
  url?: string;
}

export type Keyboard = { inline_keyboard: InlineButton[][] };

export class TelegramError extends Error {
  constructor(
    readonly method: string,
    readonly code: number,
    readonly description: string,
  ) {
    super(`${method}: ${code} ${description}`);
  }

  /** Errors that mean the bot can't post in the channel at all. */
  get noAccess(): boolean {
    return this.code === 403 || /rights|not a member|chat not found|CHAT_ADMIN_REQUIRED|CHAT_WRITE_FORBIDDEN/i.test(this.description);
  }

  get notModified(): boolean {
    return /message is not modified/i.test(this.description);
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class Bot {
  constructor(
    private readonly token: string,
    private readonly api = "https://api.telegram.org", // overridable for local testing
  ) {}

  async call<T = unknown>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      const res = await fetch(`${this.api}/bot${this.token}/${method}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(params),
      });
      const data = (await res.json().catch(() => ({ ok: false, description: `HTTP ${res.status}` }))) as {
        ok: boolean;
        result?: T;
        description?: string;
        error_code?: number;
        parameters?: { retry_after?: number };
      };
      if (data.ok) return data.result as T;
      // Telegram rate limits bots (about 20 posts a minute in one channel): wait and retry.
      if ((data.error_code === 429 || res.status >= 500) && attempt < 6) {
        await sleep((data.parameters?.retry_after ?? 2 ** attempt) * 1000 + 300);
        continue;
      }
      throw new TelegramError(method, data.error_code ?? res.status, data.description ?? "Telegram error");
    }
  }

  /** Downloads a file the bot can see (Telegram caps bot downloads at 20 MB). */
  async download(fileId: string): Promise<ArrayBuffer> {
    const file = await this.call<{ file_path?: string }>("getFile", { file_id: fileId });
    if (!file.file_path) throw new Error("Telegram returned no file path");
    const res = await fetch(`${this.api}/file/bot${this.token}/${file.file_path}`);
    if (!res.ok) throw new Error(`Download failed: HTTP ${res.status}`);
    return res.arrayBuffer();
  }

  /** Edits a message, ignoring "not modified". Returns false if it's gone. */
  async edit(chatId: number, messageId: number, text: string, keyboard?: Keyboard): Promise<boolean> {
    try {
      await this.call("editMessageText", {
        chat_id: chatId,
        message_id: messageId,
        text,
        parse_mode: "HTML",
        link_preview_options: { is_disabled: true },
        reply_markup: keyboard ?? { inline_keyboard: [] },
      });
      return true;
    } catch (e) {
      if (e instanceof TelegramError && e.notModified) return true;
      if (e instanceof TelegramError && e.code === 400) return false;
      throw e;
    }
  }

  send(chatId: number, text: string, extra: Record<string, unknown> = {}): Promise<Message> {
    return this.call<Message>("sendMessage", {
      chat_id: chatId,
      text,
      parse_mode: "HTML",
      link_preview_options: { is_disabled: true },
      ...extra,
    });
  }
}

export function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}
