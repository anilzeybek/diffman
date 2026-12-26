# Diffman: full-file diffs for GitHub

A fast, lightweight, read-only Chrome extension that opens any GitHub **Pull Request**, **Commit**, or **Compare** page in **Monaco, the editor that powers VS Code** — with expandable full-file context and **no GitHub access token required**.

## Why?
- **GitHub's web diff** drops word-level highlighting whenever a line is heavily edited or split across multiple lines.
- **`github.dev` / VS Code's PR extension** boot a full IDE and can feel sluggish just to read a diff.
- **Patch-based diff extensions** only have GitHub's 3-line patch hunks, so you can't expand surrounding lines to read the full file.

Diffman loads **only** Monaco's standalone `DiffEditor` (using VS Code's `advanced` diff algorithm) and fetches base/head files lazily using your existing browser session — giving you instant VS Code-grade diffs in a single click.

## Features
- **VS Code's `advanced` diff algorithm** — accurate word/phrase intraline highlights across multi-line edits and rewritten prose, plus moved-block detection and syntax highlighting for 75+ languages.
- **Two view modes (`T`)** — switch from the top bar:
  - **Stacked** — scroll through all changed files with unchanged lines hidden behind VS Code's clickable `N hidden lines` bars. Collapse any file with the minus button beside it, or all of them at once (`C`).
  - **Single file** — one whole file at a time, with nothing hidden.
- **Hideable file list (`Cmd+B` / `Ctrl+B`)** — or use the button at the left of the top bar.
- **Zero access tokens** — works on both public and private repos using your existing logged-in GitHub browser session (read-only, no PATs, no OAuth apps, no third-party servers).
- **Works across GitHub diff pages** — Pull Requests (`/pull/N`, `/pull/N/files`, `/pull/N/changes`, `/pull/N/commits/<sha>`), Commits (`/commit/<sha>`), and Comparisons (`/compare/a...b`).

## Install in Chrome (or Arc / Brave / Edge)

### Option 1: Download a prebuilt release
1. Download the zip from the latest [GitHub Release](../../releases) and unzip it.
2. Open `chrome://extensions` and enable **Developer mode** (top right).
3. Click **Load unpacked** and select the unzipped folder.

### Option 2: Build from source
```bash
git clone https://github.com/anilzeybek/diffman.git
cd diffman
npm install
npm run build
```
Then open `chrome://extensions`, enable **Developer mode**, click **Load unpacked**, and select the `dist/` directory.

## Usage
Open any GitHub Pull Request, Commit, or Compare page and do any of the following:
- Click the **Diffman** button injected into the page header.
- Click the **Diffman** icon in your browser toolbar.
- Right-click any GitHub PR/commit/compare link → **Open in Diffman**.

### Keyboard Shortcuts
| Key | Action |
| --- | --- |
| `F7` / `Shift+F7` | Jump to next / previous change |
| `[` / `]` | Jump to previous / next file |
| `/` | Filter files in sidebar |
| `T` | Switch between **Stacked** and **Single file** |
| `C` | Collapse / expand all files (Stacked) |
| `S` | Toggle **Split** / **Inline** diff |
| `W` | Toggle word wrap |
| `Cmd+B` / `Ctrl+B` | Hide / show the file list (`B` alone works too) |
| `V` | Mark active file as Viewed |

## Privacy & Security
- **100% local & read-only:** Makes zero requests to any external server and includes zero telemetry.
- **No tokens stored:** Uses your existing `github.com` browser session (`credentials: 'include'`) exclusively against `github.com`, `raw.githubusercontent.com`, and `patch-diff.githubusercontent.com`.
- **Gentle lazy loading:** Fetches files on demand (max 3 concurrent in Stacked view) and caches them in memory per tab.

See the full [privacy policy](./PRIVACY.md).

## Development
```bash
npm run typecheck   # TypeScript type check
npm test            # Run Vitest unit tests
npm run build       # Build production extension into dist/
npm run watch       # Rebuild automatically on file changes
```

## License
[MIT](./LICENSE)

This is an independent project, not affiliated with or endorsed by GitHub or Microsoft.
