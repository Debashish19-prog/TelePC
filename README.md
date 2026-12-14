<div align="center">

<img src="telepc-web/public/icon-512.png" width="104" alt="TelePC icon">

# TelePC

### Your computer, in your Telegram cloud.

<a href="https://telepc.pages.dev"><img alt="Open TelePC" src="https://img.shields.io/badge/Open%20TelePC-telepc.pages.dev-2AABEE?style=for-the-badge&logo=telegram&logoColor=white"></a>

<img alt="No server" src="https://img.shields.io/badge/server-none-22c55e?style=flat-square">
<img alt="Storage" src="https://img.shields.io/badge/storage-your%20Telegram-2AABEE?style=flat-square">
<img alt="Price" src="https://img.shields.io/badge/price-free-a855f7?style=flat-square">
<img alt="Runs in the browser" src="https://img.shields.io/badge/runs%20in-your%20browser-f97316?style=flat-square">
<a href="LICENSE"><img alt="MIT license" src="https://img.shields.io/badge/license-MIT-64748b?style=flat-square"></a>

</div>

<br>

> **TelePC organizes the files and folders in your Telegram, so they're easy for anyone to browse, and keeps everything in one place.**
>
> **Basically, it's a Telegram wrapper for organized file storage and retrieval.**

Telegram gives every account free, unlimited cloud storage, but it's built for chats, not files. TelePC turns it into a
proper file manager: folders, tags, search, previews, a music and video player, and clean-up tools. Every file stays
in a private channel in **your own** Telegram account.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/home-dark.png">
  <img alt="TelePC home screen: colourful folders, tags and recent files" src="docs/screenshots/home-light.png">
</picture>

## 🔒 Your files are yours

> **No data reaches me. Nobody can see your files unless they have access to your Telegram account.**

- **There is no TelePC server and no database.** The website is a set of static files on Cloudflare Pages. Once it has
  loaded, your browser talks **directly to Telegram** over its encrypted MTProto protocol.
- **Your login stays on your device.** Your Telegram session and API keys are kept in your browser and are never sent
  anywhere else.
- **Your files live in a private channel in your account.** TelePC warns you if that channel is ever made public or
  has other members.
- **The work happens on your device.** Hashing, thumbnails, photo details and reading text in images all run in your
  browser. The text reader downloads its English language model from a public CDN once; your pictures never leave
  your device except to go to Telegram.
- **The code is open.** Everything described here can be checked in this repository.

<sub>Like all your Telegram cloud chats, the files are stored on Telegram's servers. Turn on two-step verification in
Telegram (Settings → Privacy and Security) to keep your account, and your files, safe.</sub>

## 🎬 See it in action

<div align="center">
  <img src="docs/demo.gif" alt="A 25-second tour of TelePC: folders, a photo's details, search, Clean Up and Duplicates" width="100%">
  <br>
  <sub>▶ <a href="docs/demo.mp4">Watch it in full quality (MP4)</a> · sample files, made up for the demo</sub>
</div>

## ✨ Features

<table>
  <tr>
    <td width="50%" valign="top">
      <h4>🗂️ Folders and tags</h4>
      Nested folders with colours and tags, drag and drop, and a sidebar tree. Upload whole folders from your computer.
    </td>
    <td width="50%" valign="top">
      <h4>🔎 Search that understands you</h4>
      Type <i>“pdfs from last week”</i> or <i>“ladakh”</i>. Filter by kind, date and size, and save searches for later.
    </td>
  </tr>
  <tr>
    <td valign="top">
      <h4>🖼️ Photos with their story</h4>
      Thumbnails, camera, lens, exposure and the place a photo was taken, read from the file itself.
    </td>
    <td valign="top">
      <h4>🎵 Play and stream</h4>
      A music player with a queue, and video that streams straight from Telegram without a full download.
    </td>
  </tr>
  <tr>
    <td valign="top">
      <h4>🧹 Clean Up and duplicates</h4>
      Finds identical copies, look-alike photos, forgotten downloads, old installers and large videos.
    </td>
    <td valign="top">
      <h4>⚡ Fast, resumable uploads</h4>
      Files already in TelePC are skipped instantly, so re-uploading a folder after a broken connection carries on
      where it stopped. Files over 2 GB are stored in 1 GB pieces.
    </td>
  </tr>
  <tr>
    <td valign="top">
      <h4>🤖 Telegram bot (optional)</h4>
      Forward files to your own TelePC bot from any Telegram app and it files them into the folder you pick.
    </td>
    <td valign="top">
      <h4>🌗 Light, dark and phone</h4>
      Follows your system theme and works on phones as well as desktops.
    </td>
  </tr>
</table>

## 📸 Screenshots

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/details.png" alt="A photo folder with the details panel open, showing camera and location"></td>
    <td width="50%"><img src="docs/screenshots/search.png" alt="Search results for ladakh"></td>
  </tr>
  <tr>
    <td align="center"><sub>Photo details: camera, exposure and location</sub></td>
    <td align="center"><sub>Search across your whole library</sub></td>
  </tr>
  <tr>
    <td><img src="docs/screenshots/music.png" alt="A music folder with album art"></td>
    <td><img src="docs/screenshots/cleanup.png" alt="Clean Up, suggesting duplicates and old installers to remove"></td>
  </tr>
  <tr>
    <td align="center"><sub>Music, with album art</sub></td>
    <td align="center"><sub>Clean Up: free space in a click</sub></td>
  </tr>
  <tr>
    <td><img src="docs/screenshots/duplicates.png" alt="Duplicates view listing identical copies"></td>
    <td><img src="docs/screenshots/videos-dark.png" alt="Videos folder in dark mode"></td>
  </tr>
  <tr>
    <td align="center"><sub>Duplicates: keep one, trash the rest</sub></td>
    <td align="center"><sub>Dark mode</sub></td>
  </tr>
</table>

<p align="center">
  <img src="docs/screenshots/phone-home.png" width="260" alt="TelePC home screen on a phone">
  &nbsp;&nbsp;&nbsp;
  <img src="docs/screenshots/phone-photos.png" width="260" alt="A photo folder on a phone">
</p>

## 🧭 How it works

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/architecture-dark.svg">
  <img alt="Architecture: Cloudflare Pages serves the app; your browser talks directly to your private Telegram channel; an optional bot files forwarded files; there is no TelePC server" src="docs/architecture-light.svg">
</picture>

1. **Cloudflare Pages** serves the app's code, and nothing else.
2. Your **browser** signs in to Telegram and talks to it directly. Every file becomes a message in your private
   **“TelePC”** channel. Its caption records the folder, a content hash and dates, and a small state file keeps
   renames, favourites and folder colours.
3. Optionally, your own **TelePC bot** files whatever you forward to it into the right folder.

<sub>✏️ The diagram is an Excalidraw drawing: open <a href="docs/architecture.excalidraw">docs/architecture.excalidraw</a>
at <a href="https://excalidraw.com">excalidraw.com</a> to edit it.</sub>

## 🚀 Get started

1. Open **[telepc.pages.dev](https://telepc.pages.dev)**.
2. The first time, create a free app at [my.telegram.org/apps](https://my.telegram.org/apps) (any name, platform
   “Web”) and paste its `api_id` and `api_hash`. Telegram asks every app for these; they stay in your browser.
3. Log in with your phone number. TelePC creates your private channel, and you're in.

<details>
<summary><b>Run it on your own computer</b></summary>

```bash
git clone https://github.com/Debashish19-prog/TelePC.git
cd TelePC/telepc-web
npm install
npm run dev        # http://localhost:5173
```

To deploy your own copy, see [`telepc-web/README.md`](telepc-web/README.md). To set up your own bot, see
[`telepc-bot/README.md`](telepc-bot/README.md).

</details>

## 🧱 Built with

<p>
  <img alt="React" src="https://img.shields.io/badge/React-20232a?style=flat-square&logo=react&logoColor=61dafb">
  <img alt="TypeScript" src="https://img.shields.io/badge/TypeScript-3178c6?style=flat-square&logo=typescript&logoColor=white">
  <img alt="Vite" src="https://img.shields.io/badge/Vite-646cff?style=flat-square&logo=vite&logoColor=white">
  <img alt="GramJS" src="https://img.shields.io/badge/GramJS-MTProto-2AABEE?style=flat-square&logo=telegram&logoColor=white">
  <img alt="Cloudflare" src="https://img.shields.io/badge/Cloudflare-Pages%20%2B%20Workers-f38020?style=flat-square&logo=cloudflare&logoColor=white">
</p>

GramJS for Telegram, zustand for state, pdf.js and tesseract.js for reading documents and images, exifr for photo
details, and hash-wasm for fast hashing.

| Folder | What's inside |
|---|---|
| [`telepc-web/`](telepc-web/) | The website: React + TypeScript, everything runs in the browser |
| [`telepc-bot/`](telepc-bot/) | The optional Telegram bot: a Cloudflare Worker |
| [`docs/`](docs/) | Screenshots, the demo video and the architecture diagram |

## 📄 License

[MIT](LICENSE): free to use, change and share, as long as the copyright notice stays.

## 🙏 Credits

The design is inspired by [Homy](https://tryhomy.app), a file app for macOS. The pictures in the screenshots and the
demo are sample files made for this page.

<div align="center">
<br>
<sub>Made by <a href="https://github.com/Debashish19-prog">@Debashish19-prog</a> · If TelePC helps you, give it a ⭐</sub>
</div>
