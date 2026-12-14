# TelePC

Your computer's files, in the cloud you already have. TelePC is a file browser in the browser that keeps your files
in **your own Telegram account**. Its look and features are modelled on [Homy](https://tryhomy.app), the macOS file
home ("your files, finally beautiful"). TelePC was called Homy Web until December 2026.

It runs entirely in the browser: no server, no database. TelePC signs in to Telegram with MTProto (GramJS), creates a
private channel called **TelePC**, and stores every file there as a message.

**Live:** https://telepc.pages.dev

## Deploy

```bash
npm run deploy
```

This builds the site without the API keys in `.env` (see `.env.hosted`), so they don't end up in public files, and
uploads `dist/` to the `telepc` project on Cloudflare Pages. It needs `CLOUDFLARE_API_TOKEN` and
`CLOUDFLARE_ACCOUNT_ID` in the environment (kept in `../telepc-bot/.secrets.local`, which git ignores).

## Run it

```bash
npm install
npm run dev        # http://localhost:5173
npm run build      # static files in dist/ — host anywhere (HTTPS required for production)
```

On first launch TelePC asks for a Telegram **api_id** and **api_hash**. Create them at
<https://my.telegram.org/apps> (any app name, platform "Web"). To skip that screen, copy `.env.example` to `.env` and
fill in `VITE_TG_API_ID` / `VITE_TG_API_HASH`. Then sign in with your phone number, the code Telegram sends you, and
your two-step password if you have one.

## What's in it

| Homy (macOS) | TelePC |
| --- | --- |
| Home: greeting, Library (Images, Videos, Music, Documents, Archives, Apps), Clean Up, Downloaded From | Same look, but the cards are your **real top-level folders** (see below), plus files kept at the top level |
| Sidebar: Recents, kinds, Large Files, Screenshots, Duplicates, Clean Up, Downloaded From, Locations | A Notion-style **folder tree**, **Tags**, Saved Searches, then the smart lists (Large Files, Screenshots, Duplicates, Clean Up, Downloaded From, Trash) |
| "Search like you talk": `pdfs from last week`, `invoices from this year`, chips under "Understood as" | Same parser: kinds, dates, sizes, sources and folders, plus words matched in names and in text found inside files |
| Text in screenshots (Live Text / Vision) | OCR in the browser with tesseract.js; PDF text through pdf.js |
| Duplicates (content hash) and look-alike photos | SHA-256 on upload (Telegram document id for forwarded files) and a perceptual hash on thumbnails |
| Clean Up: Duplicates, Forgotten Downloads, Old Screenshots, Unused Apps, with a progress panel | Duplicates, Forgotten Downloads, Old Screenshots, Old Installers, Large Videos. Everything goes to the Trash first |
| Automatic clean-up rules | File screenshots by month, trash old installers or forgotten downloads, empty the Trash after 30 days |
| Downloaded From (browser download origin) | The forwarding chat for files forwarded to the channel, the site for "Add from a link", or the app inferred from the file name |
| Quick Search panel (⇧⌘Space) | ⌘K / Ctrl+K in the app (browsers can't register global hotkeys) |
| Menu-bar Recent Downloads | The ⤓ button in the top bar |
| Playful / Minimal themes | Same, plus light and dark |

**Files and folders:** like Linux or Notion pages, files and folders are the only building blocks. Folders nest as
deep as you like, and files can also sit at the top level (Home). A new TelePC starts with Images, Videos, Music,
Documents, Archives and Apps, but they're ordinary folders: rename, recolour, move, nest or delete them. Each folder
can carry **tags** (any words: Images, Work, Travel…). Tags appear as chips, in a sidebar section with their own page,
and in search (`#work invoices`, `photos tagged travel`). A file counts as tagged when any folder above it has the
tag. Drag files or folders onto any folder in the tree or on a page to move them. Deleting a folder sends its files
to the Trash, with Undo.

**Music player:** opening a song shows a Now Playing window with cover art (read from the song's tags), shuffle,
repeat, seek, volume, playback speed and an Up Next queue built from the list you opened it in. Minimise it (Esc) and
a player bar stays at the bottom while you browse. Your keyboard's media keys and the lock screen/notification
controls work through the Media Session API. Shortcuts in the window: Space play/pause, ←/→ seek 10 s, ↑/↓ volume,
N/P next/previous, M mute, S shuffle, R repeat, Q queue.

Other features: grid and list views, a details inspector, a full-screen preview (images, video, PDF and text
with ←/→), multi-select with ⌘/⇧-click, right-click menus, and drag-and-drop upload of files or
whole folders. You can also **forward any file to the TelePC channel** from any Telegram chat and it shows up in TelePC.

**Telegram bot and Inbox:** for big files, send them to your own TelePC bot (`../telepc-bot`) from the Telegram app
instead of uploading through the browser. The app uploads at full speed. The bot asks which folder the files go in and
copies them into the channel on Telegram's servers, so nothing is uploaded twice. Files you tell it to "Decide later",
and anything posted or forwarded straight into the channel, wait in the **Inbox** tray (bottom right). Drag them onto
a folder, use *Move to…*, or ✓ to keep them at Home. Connect the bot in **Settings → Account → Telegram bot**. New
channel posts arrive as live updates, so they appear within a second or two.

## How storage works

- **One file = one channel message,** sent as an untouched document (`force_file`), so Telegram never recompresses it.
  After each upload TelePC checks that Telegram kept a document of exactly the same size. If not, it deletes that
  copy and reports the upload as failed.
- **Fast uploads** (from Tele-Photo): parts go over up to 4 connections to your home data centre, 16 parts (8 MB) in
  flight, 3 files at a time, oldest first. Both ciphers every byte goes through run on the browser's own AES instead
  of JavaScript (`src/telegram/nativeCrypto.ts`, `fastCtr.ts`). A rate limit from Telegram pauses every connection
  at once. The upload panel shows the live speed. Parts are read only when it's their turn, so a file is never fully
  loaded into memory.
- **Files over 1.95 GB** (Telegram's limit is 4000 parts of 512 KB) go up as numbered 1 GB pieces, `name.001`,
  `name.002`… TelePC shows them as one file, and joins them for preview, streaming and download. An interrupted upload
  carries on from the first missing piece. `cat name.* > name` rebuilds the file without TelePC.
- **Captions** hold facts that never change: the original folder, the modified time, a content hash, the source and
  **what the file says about itself** (`x`): date taken, camera, lens, exposure and GPS for photos, recording date
  for videos, album for songs, pages, title and author for PDFs. They read like `📁 Downloads` followed by
  `#telepc {...}`, within Telegram's 1024 characters (the least useful facts go first if a caption runs long).
  Files are typed by their bytes, not their names. Photos and videos without metadata (from the bot, or older
  uploads) get it read later from the first few kilobytes, without downloading the file.
- **The sidecar** (`telepc-state.json`, a document in the same channel) holds what does change: renames, moves, Trash,
  favourites, recognised text, saved searches and settings. Changes are merged per file (newest wins), so two
  devices can stay in sync. Older sidecars are deleted after each save.
- **Downloads** fetch 1 MB chunks, six at a time, from the data centre that holds the file. GramJS's own downloader
  fetches 128 KB at a time, one after another. Expired file references are refreshed once and every chunk retries.
- **Streaming:** videos and songs play after the first chunk arrives. A service worker (`public/telepc-sw.js`) answers
  the player's range requests by asking the page for those bytes (`src/store/stream.ts`), and the page keeps recent
  chunks in memory and fetches a few ahead. Seeking jumps straight to the right chunk. Without a service worker
  (e.g. plain HTTP), files download in full before playing, as before.
- **Thumbnails** first show Telegram's tiny inline preview, blurred, which comes with the message itself, while the
  real thumbnail loads (eight at a time).
- **Local cache:** IndexedDB keeps the index and thumbnails so the app opens instantly. Telegram is the source of
  truth; *Refresh* re-reads the channel.
- **Trash:** files are only flagged as trashed. *Empty Trash* deletes the messages from Telegram for good.
- **Saving to your device:** past 200 MB a file streams from Telegram straight to disk through the browser's save
  dialog, with its SHA-256 checked on the way. Several files, or a folder (*Download as zip*), save as one zip.
- **Check Telegram storage** (Settings → Account) sends four test files, downloads them back, compares hashes,
  deletes them, and reports your real upload and download speed.

## Borrowed from Tele-Photo

Tele-Photo (`~/Projects/Tele-Photos`) is the photos-only sibling of TelePC. These came from it: the multi-connection
uploader and browser-native crypto, the after-upload size check, EXIF and video-date reading, embedded previews for
HEIC and RAW, splitting large files into pieces, streaming saves and zips, the storage check, the timeline by month for
Images and Videos, and fixes for findings S4 (sign-out that waits for the network), S5 (a library that may not be
private) and S6 (an unchecked state file) from its security audit. Not taken: the libheif decoder, which that audit
found vulnerable.

## Notes and limits

- The Telegram session is stored in this browser's `localStorage`. Anyone with access to the browser profile can use
  your Telegram account, so sign out on shared machines.
- `telegram` (GramJS) is archived upstream; its maintained fork `teleproto` targets Node only. GramJS works in
  browsers today. Watch for MTProto layer changes.
- OCR downloads the tesseract engine and English data from a CDN the first time it runs (~10 MB). You can turn it off
  in Settings.
- "Add from a link" asks Telegram's servers to fetch the URL, so CORS doesn't apply, but Telegram limits the file
  size (roughly 20 MB for most links).
- HEIC images and some video codecs can't be previewed by every browser. They still upload and download.

## Project layout

```
src/
  telegram/   client.ts (auth & session) · storage.ts (channel, captions, chunked upload, bot admin) · download.ts (parallel chunks)
  store/      store.ts (zustand state, merged library) · actions.ts (sync, sidecar, uploads, clean-up, OCR, routing)
              stream.ts (video/audio streaming through public/telepc-sw.js)
  lib/        nlsearch.ts · search.ts · cleanup.ts · media.ts (hash/thumbs) · ocr.ts · similar.ts · kinds · sources
  components/ Sidebar, TopBar, HomeView, FileViews, MainView, Inspector, Preview, QuickSearch, CleanupViews, …
  styles/     app.css (tokens for Playful/Minimal × light/dark)
```

In development the store is exposed as `window.__telepc` for debugging.

## Renamed from Homy

Older versions were called Homy Web. TelePC still reads everything they wrote, so nothing needs re-uploading:

- **Channel:** the first time TelePC finds your old "Homy" channel, it renames it "TelePC" and updates its
  description.
- **Captions:** captions written as `#homy {...}` are still understood. New ones use `#telepc {...}`.
- **This browser:** your sign-in and settings (`homy.*` keys in localStorage) and the local cache (IndexedDB `homy`)
  move to the new names on first load, so you stay signed in.
