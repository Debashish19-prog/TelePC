# TelePC bot

A Telegram bot that files what you send it into your TelePC library. Send or forward it files, photos, videos or music
from the Telegram app. It asks once which folder they go in, then puts them in your TelePC channel, where the
website picks them up.

- **Fast:** the Telegram app uploads at full speed, and the bot doesn't upload anything again. It asks Telegram
  to copy the message into the channel (`copyMessage`), which is instant for any size, up to Telegram's 2 GB file
  limit (4 GB with Premium).
- **One question per batch:** files that arrive within about 2.5 seconds of each other (an album, or several shared
  at once) are grouped, and the bot asks once for the whole group.
- **Your folders:** buttons for your real folder tree. Tap a folder to open it, then **Save in …**. You can also
  make a **New folder**, or tap **Decide later** to send the files to the **Inbox** on the website, where you drag
  them into a folder.
- **Private:** the bot only accepts files from `OWNER_ID`, and leaves any channel or group that someone else adds it to.
- **Keeps context:** forwarded files remember the chat they came from ("Downloaded From" on the website), the
  caption you typed, and their original date.

It runs as a Cloudflare Worker with one Durable Object. Both fit in Cloudflare's free plan.

## Set it up

You need a Cloudflare account (free) and Node 18+.

1. **Create the bot.** In Telegram, message [@BotFather](https://t.me/BotFather), send `/newbot`, and copy the token.
2. **Find your Telegram user ID.** It's a number. [@userinfobot](https://t.me/userinfobot) tells you, or the bot
   does once it's running without an `OWNER_ID`.
3. **Deploy:**

   ```bash
   cd telepc-bot
   npm install
   npx wrangler login                      # or set CLOUDFLARE_API_TOKEN
   npx wrangler secret put BOT_TOKEN       # paste the token from BotFather
   npx wrangler secret put OWNER_ID        # paste your user ID
   npx wrangler secret put WEBHOOK_SECRET  # any long random string: letters, digits, _ and - only
   npx wrangler deploy
   ```

   `wrangler deploy` prints the Worker's URL, e.g. `https://telepc-bot.<you>.workers.dev`.
4. **Point Telegram at it.** Open `https://telepc-bot.<you>.workers.dev/setup?key=<WEBHOOK_SECRET>` once. It sets the
   webhook, the bot's commands and its description.
5. **Connect it to your library.** On the TelePC website open **Settings → Account → Telegram bot**, type the bot's
   username, and press **Connect**. TelePC makes the bot an admin of your TelePC channel (it can post, and edit its own
   posts) and saves your folder list where the bot can read it. The bot then messages you that it's connected.

Send the bot a file to try it.

## How it works

```
Telegram app ──file──▶ bot (private chat)
                          │  waits ~2.5 s for more, then asks "Where should these go?"
                          ▼
you tap a folder ──▶ copyMessage into the TelePC channel, caption "📁 Work/Invoices\n#telepc {...}"
                          ▼
TelePC website: a live update arrives ──▶ sync ──▶ the file shows up in Work/Invoices
```

- **Folders:** the website posts its state file (`telepc-state.json`) to the channel whenever your library changes.
  Since the bot is a channel admin, it sees each new post and remembers the newest. When it needs your folders, it
  downloads that file and reads its `paths` list. Folders you create on the website therefore appear in the bot a few
  seconds after the website saves.
- **Captions** use the website's format (`src/telegram/storage.ts`): `f` is the folder, `m` the original time, `s` the
  forwarded-from source, `t` your caption, and `in: 1` means "Inbox".
- **Rate limits:** Telegram lets a bot post about 20 messages a minute in one channel. Big batches still go through:
  the bot waits when Telegram asks it to and shows progress ("Saving… 10 of 40"). Saving runs in the Durable
  Object's alarm, which retries if something fails partway, and progress is saved after every file.
- **Round videos** can't carry a caption, so they land in the Inbox. **Stickers** aren't saved.

## Commands

- `/start`: how to use it, and whether it's connected.
- `/status`: connection and how many folders it knows.

## Develop

```bash
cp .dev.vars.example .dev.vars   # fill in; TG_API can point at a fake Telegram for tests
npm run dev                      # http://localhost:8787, POST updates to /webhook
npm run typecheck
npm run tail                     # live logs from the deployed Worker
```
