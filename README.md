# TelePC

**Your computer, in your Telegram cloud.** 🌐 **[telepc.pages.dev](https://telepc.pages.dev)**

TelePC is a file browser that keeps your files in a private channel in your own Telegram account. There's no
server and no database: everything runs in your browser and goes straight to Telegram.

| Folder | What it is |
|---|---|
| [`telepc-web/`](telepc-web/) | The website, live at **https://telepc.pages.dev** (Cloudflare Pages) |
| [`telepc-bot/`](telepc-bot/) | The Telegram bot [@homyv1_bot](https://t.me/homyv1_bot): send it files and it puts them in your library |

## Using it

1. Open **https://telepc.pages.dev**.
2. The first time, paste an `api_id` and `api_hash` from [my.telegram.org/apps](https://my.telegram.org/apps). They
   stay in that browser.
3. Log in with your Telegram account. TelePC creates its private channel and you're in.
