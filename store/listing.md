# Chrome Web Store submission text

Copy each block into the matching field of the [Developer Dashboard](https://chrome.google.com/webstore/devconsole).
**Product name:** Diffman: full-file diffs for GitHub (the store takes it from `name` in `manifest.json`)

## Store listing tab

**Summary** (comes from `description` in `manifest.json`, 132 characters at most)

> Read GitHub pull requests, commits and comparisons as full-file, word-level diffs in the Monaco editor. No access token needed.

**Category:** Developer Tools
**Language:** English

**Description**

```text
Open any GitHub pull request, commit or comparison in a full diff editor with one click.

GitHub shows a few lines around each change. Diffman loads the whole file on both sides, so you can expand the hidden lines and read a change in context. It uses Monaco, the open source editor that powers VS Code, with word-level highlighting, moved-block detection and syntax highlighting.

WHAT YOU CAN DO
• Scroll through every changed file in one page, or focus on one file at a time
• Expand unchanged regions, or show the full file
• Switch between split and inline diffs
• Filter files, mark them as viewed, and jump between changes from the keyboard
• Use a dark or light theme

HOW TO OPEN IT
• Click the button added to GitHub pull request, commit and compare pages
• Click the toolbar icon while on one of those pages
• Right-click a link to one and choose "Open in Diffman"

PRIVATE BY DESIGN
• Works with the public and private repositories you can already open in your browser
• No access token, sign-up, analytics or third-party server
• Read-only: it never changes anything on GitHub

Source code: https://github.com/anilzeybek/diffman

This is an independent project. It is not affiliated with or endorsed by GitHub or Microsoft. GitHub and Visual Studio Code are trademarks of their respective owners.
```

**Homepage URL:** https://github.com/anilzeybek/diffman
**Support URL:** https://github.com/anilzeybek/diffman/issues

**Graphics**
- Store icon: `dist/icons/icon128.png`
- Screenshots: 1 to 5, each 1280x800 or 640x400. Use a public repository, never private code. Suggested shots:
  1. Stacked view of a pull request with word-level highlights
  2. Hidden lines expanded inside a file
  3. The button on a GitHub pull request page
  4. Light theme with the inline diff

## Privacy practices tab

**Single purpose**

```text
Shows the diff of a GitHub pull request, commit or comparison in a full-file diff viewer.
```

**Permission justifications**

`storage`

```text
Saves the user's viewer settings, such as theme, layout and word wrap, on their device.
```

`contextMenus`

```text
Adds one right-click menu item on links to GitHub pull requests, commits and comparisons, which opens the link in the diff viewer.
```

Host permissions

```text
github.com: adds the button that opens the viewer to pull request, commit and compare pages, and downloads the diff and the changed files the user asks to see, using their existing GitHub session.
raw.githubusercontent.com: GitHub redirects requests for file contents to this host.
patch-diff.githubusercontent.com: GitHub redirects requests for pull request diffs to this host.
The extension contacts no other hosts.
```

**Remote code:** No, I am not using remote code. All scripts, including Monaco, are inside the package.

**Data usage**

Google asks for disclosure even when data is only processed or stored on the user's device. Suggested answers, to check against the wording shown in the dashboard:
- **Website content:** yes. The viewer reads diffs and file contents from GitHub.
- **Web history:** yes. The address of a diff is saved on the device when the user marks a file in it as viewed.
- **Everything else:** no. The browser attaches GitHub cookies to requests, but the extension never reads them.

Then tick the certification statements after reading them. The extension does not sell or transfer data, or use it for anything beyond showing diffs.

**Privacy policy URL** (works once `PRIVACY.md` is pushed to `main`)

https://github.com/anilzeybek/diffman/blob/main/PRIVACY.md

## Notes for the reviewer

```text
No account is needed. Open https://github.com/octocat/Hello-World/pull/1 and click the button added to the page, or click the toolbar icon. The viewer opens in a new tab.
```

## Before uploading

1. Load `dist/` through `chrome://extensions` and open a public pull request, a private one, a commit and a comparison.
2. Zip the contents of `dist/`, not the folder itself, so that `manifest.json` is at the top level. `diffman.zip` in the project folder is ready to upload; build it again after any change. CI builds the same package.
3. Each later upload needs a higher `version` in `manifest.json`.
