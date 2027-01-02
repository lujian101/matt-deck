# Deployment & Installation Guide

[中文说明](deployment.zh-CN.md) · [Back to README](../README.md)

This guide explains how to install, run, upgrade, and package **Matt Deck** on Windows, macOS, and Linux. For contributor engineering rules see [CONTRIBUTING.md](../CONTRIBUTING.md); for domain terms see [GLOSSARY.md](../GLOSSARY.md).

## 1. Choose how to run Matt Deck

Matt Deck has two run modes:

| Mode | How requests are served | Network exposure | Best for |
|---|---|---|---|
| **Desktop app** (recommended for daily use) | Electron window loading custom protocol `app://matt` | Opens **no HTTP port** | Daily browsing, human ticket acceptance registration, native folder pickers, system tray |
| **Browser mode** (`npm start`) | Local HTTP server (`server.mjs`) at `http://127.0.0.1:4317` | Loopback only (`127.0.0.1` / `localhost`) | Development, debugging, and narrow-screen/mobile-width layout testing on the same machine |

> **Security note — browser mode is single-machine only.**
> `server.mjs` binds strictly to `127.0.0.1` and rejects requests whose `Host` header is not `127.0.0.1:<port>` or `localhost:<port>` (or whose `Origin` / `Sec-Fetch-Site` headers indicate a cross-site request). There is no user authentication and no TLS termination. **Do not expose browser mode to a LAN or the public internet, and do not put it behind a public reverse proxy** — requests with non-loopback `Host` headers receive `403` by design.

Both modes read registered project files **read-only by default**. The only write-back into a registered project is human ticket acceptance registration in the desktop app (trusted main-window IPC with path and version checks). Everything else Matt Deck writes is its own configuration/data, or files explicitly created for the built-in demo project inside its data directory.

---

## 2. Option A — Install prebuilt desktop packages (recommended)

Prebuilt installers are attached to published releases on the [GitHub Releases page](https://github.com/lujian101/matt-deck/releases). Verify the SHA-256 checksums listed in the release notes if desired.

### 2.1 Which asset to download

Asset names below use `<version>` for the release version (for example `0.1.0`):

| Platform | Installer | Portable archive | Notes |
|---|---|---|---|
| **Windows (x64)** | `MattDeck.Setup.<version>.exe` (NSIS installer) | `MattDeck-<version>-win.zip` | Local builds name the installer `MattDeck Setup <version>.exe`; GitHub Release upload normalizes spaces to dots (`MattDeck.Setup.<version>.exe`). Both are the same NSIS installer. |
| **macOS (Apple Silicon, arm64)** | `MattDeck-<version>-arm64.dmg` | `MattDeck-<version>-arm64-mac.zip` | For M1/M2/M3/M4 or newer Apple Silicon Macs. |
| **macOS (Intel, x64)** | `MattDeck-<version>.dmg` | `MattDeck-<version>-mac.zip` | For Intel Macs (files without `-arm64` in the name). |
| **Linux (x64)** | `matt-deck_<version>_amd64.deb` | `MattDeck-<version>.AppImage` | Debian/Ubuntu-family `.deb` package or portable AppImage. |

Not sure which Mac chip you have? Open **Apple menu → About This Mac** and check **Chip** (Apple M-series = `arm64`; Intel = `x64`).

### 2.2 Windows install steps

1. Download `MattDeck.Setup.<version>.exe` (or the portable zip).
2. If Windows SmartScreen shows **"Windows protected your PC"**, click **More info → Run anyway** (Chinese Windows: **「更多信息 → 仍要运行」**).
   - If a downloaded `.zip` is blocked by Windows, right-click the zip → **Properties** → check **Unblock** → **OK** before extracting.
3. Run the NSIS installer. It is a per-user installer (`perMachine: false`) that lets you choose the installation directory and creates Start Menu and desktop shortcuts named **MattDeck**.
   - Alternatively, for the portable zip, extract it to a folder of your choice and run `MattDeck.exe` inside.
4. First launch opens the empty-state onboarding screen. Click **Load Demo Project (加载示例项目)** to try every view immediately, or register a local project folder.

### 2.3 macOS install steps

1. Download the `.dmg` (or `.zip`) matching your chip (`arm64` or `x64`).
2. Open the `.dmg` and drag **MattDeck.app** into **Applications** (for `.zip`, extract it and move `MattDeck.app` to **Applications**).
3. Builds are ad-hoc signed and **not notarized with Apple**, so macOS Gatekeeper may warn on first launch:
   - Right-click `MattDeck.app` → **Open** → confirm **Open**, or
   - Open **System Settings → Privacy & Security**, scroll to the security message for MattDeck, and click **Open Anyway**.
   - If macOS reports that the app **"is damaged and can't be opened"**, run this in Terminal and open the app again:

     ```bash
     xattr -dr com.apple.quarantine /Applications/MattDeck.app
     ```

### 2.4 Linux install steps (x64)

- **AppImage (portable)**:

  ```bash
  chmod +x MattDeck-<version>.AppImage
  ./MattDeck-<version>.AppImage
  ```

  AppImage requires FUSE (on newer Ubuntu releases without `libfuse2`, either install `libfuse2`/`libfuse2t64` or run with `--appimage-extract-and-run`).

- **`.deb` package (Debian / Ubuntu)**:

  ```bash
  sudo apt install ./matt-deck_<version>_amd64.deb
  ```

  Or with `dpkg` followed by dependency resolution:

  ```bash
  sudo dpkg -i matt-deck_<version>_amd64.deb
  sudo apt-get install -f
  ```

### 2.5 Window behavior, tray, and auto-start

- Desktop uses `app://matt` in-process routing and listens on no business HTTP port.
- Closing the window on **Windows and macOS** hides it to the system tray by default (**close-to-tray** is on); **Linux** closes/quits by default, with an optional tray toggle to minimize to tray. Use the tray menu to reopen the window, toggle launch at login (Windows/macOS; not offered on Linux), or **Quit** fully.
- Unsaved form input in an open window is lost if you force-close the app; saved project registrations and window settings are persisted on disk.

### 2.6 Upgrading and uninstalling

- **In-app updates (recommended)**: packaged desktop builds check official GitHub Releases (`latest`) automatically after startup, every 4 hours while running in the background, and when reopening the window after 4 hours (toggleable from the tray menu or update dialog). When a newer version is published, a subtle emerald badge appears next to the version label in the sidebar footer and a one-time system notification is shown (clicking either opens the release notes dialog where you can skip the version or download and verify the SHA-256 checksum from `SHA256SUMS.txt`).
  - Windows NSIS installs launch the interactive NSIS wizard and quit the running instance after verification.
  - Windows portable `.zip`, macOS `.dmg`, and Linux `.AppImage`/`.deb` builds verify SHA-256 and then open or reveal the downloaded package.
  - Missing or mismatched checksums block automatic execution and link to the official GitHub Releases page.
  - Browser mode (`npm start`) and desktop dev mode (`npm run desktop`) skip automatic checks; clicking the version label still checks release notes and opens the download page.
- **Manual upgrading**: fully quit Matt Deck from the tray menu (**Quit / 退出**, not just closing the window) and run the new installer (or replace the app bundle / unpacked folder).
  - Overwriting the installation **preserves** your registered projects, window state, and desktop settings, because they live in the data directory outside the install folder.
  - Portable `.zip` users can extract the new archive to a new folder and run `MattDeck.exe` from it — the data directory is still shared and unchanged.
- **Uninstalling**: uninstall via Windows Settings/Control Panel, remove `MattDeck.app` on macOS, or remove the `.deb` package (`sudo apt remove matt-deck`) on Linux. **Uninstalling does not delete your data directory** — remove it manually only if you also want to erase registrations and settings.

### 2.7 Desktop data directory and files

The desktop app stores its data in a **data directory** (`本地数据目录`):

| Platform | Default data directory |
|---|---|
| Windows | `%APPDATA%\matt-deck` (typically `C:\Users\<you>\AppData\Roaming\matt-deck`) |
| macOS | `~/Library/Application Support/matt-deck` |
| Linux | `$XDG_CONFIG_HOME/matt-deck` (or `~/.config/matt-deck` when `XDG_CONFIG_HOME` is unset) |
| Desktop dev mode (`npm run desktop`) | `<repo>/.desktop-data/` (git-ignored) |
| Any mode override | Set environment variable `MATT_DECK_DATA_DIR` to an absolute directory path |

Files inside the data directory:

| File / folder | Purpose |
|---|---|
| `deck.json` | Registered projects (`projects` array, including list order), authorized links, handoffs, and UI preferences. Written atomically. |
| `window-state.json` | Last window bounds and maximized state. |
| `desktop-settings.json` | Desktop preferences such as UI locale and debug-mode flag. |
| `ticket-overlay.json` | Legacy workbench-local overlay file from earlier versions (browser mode: `deck.local.ticket-overlay.json`). No longer auto-read, activated, or modified during normal scanning; preserved untouched for explicit desktop migration preview/export into `<projectRoot>/.matt-deck/overlays/<layerId>.deck-state.json`. |
| `demo-project/` | Built-in demo project Markdown files generated on demand when you click **Load Demo Project**. |

- **Reset registrations**: fully quit Matt Deck and delete `deck.json` (or move it elsewhere). The next launch starts from empty onboarding. Deleting the whole data directory also resets window state and settings.
- **Migrate an existing browser-mode config once**: if `deck.json` does not exist yet on startup, desktop mode can copy an initial config from `MATT_DECK_LEGACY_DECK` (explicit path) or from `<repo>/deck.local.json` in development, or from a bundled `build/seed-deck.json` (only present when built with `MATT_DECK_INCLUDE_SEED=1`). Once `deck.json` exists, startup never overwrites it from these sources.

---

## 3. Option B — Run or deploy from source

### 3.1 Prerequisites and checkout

- **Node.js >= 22** and npm (see `engines` in `package.json`).
- Git (to clone). No compiler, bundler, or global build tool is required for running from source.

```bash
git clone https://github.com/lujian101/matt-deck.git
cd matt-deck
npm ci
```

Use `npm ci` for reproducible installs from `package-lock.json` (and in CI). Use `npm install` only when intentionally changing dependencies.

> **Mainland China network mirrors**: if downloading Electron or electron-builder binaries times out, set mirrors before `npm ci` or `npm run dist`:
>
> ```bash
> ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/
> ELECTRON_BUILDER_BINARIES_MIRROR=https://npmmirror.com/mirrors/electron-builder-binaries/
> ```

### 3.2 Browser mode (loopback local web app)

Foreground start (cross-platform):

```bash
npm start
# or: node server.mjs
```

Then open `http://127.0.0.1:4317` in your browser. Change the port with `MATT_DECK_PORT=...` before starting.

**Windows background idempotent launcher** (`start-matt-deck.bat` → `scripts/launch.mjs`):

```bat
npm ci
start-matt-deck.bat           :: start or reuse background service and open default browser
start-matt-deck.bat --no-open :: ensure service is ready without opening a browser tab
```

- If the service is already answering with Matt Deck's page title at the configured port, the launcher reuses it instead of starting a duplicate.
- If another application occupies the port, the launcher exits with code `2` and prints a port-in-use message; set a different `MATT_DECK_PORT` in that case.
- Background server logs are appended to `matt-deck-<port>.log` in the OS temp directory (`os.tmpdir()`).

**Browser-mode configuration (`deck.local.json`)**:

- Stored at `<app root>/deck.local.json` (git-ignored). Deleting it resets browser-mode registrations.
- If `deck.local.json` does **not** exist yet, you can pre-seed initial projects via environment variable `MATT_DECK_DEFAULT_PROJECTS` using a JSON array (recommended; directories must already exist on disk):

  ```bash
  MATT_DECK_DEFAULT_PROJECTS='[{"root":"/path/to/project-a","name":"Project A"},{"root":"/path/to/project-b"}]' npm start
  ```

  A delimiter-separated path list (`;` or `,` on Windows, `:` / `,` / `;` on POSIX) is also accepted. Once `deck.local.json` exists, the file is the source of truth and `MATT_DECK_DEFAULT_PROJECTS` is ignored. Without either, an initial config defaults to registering the app directory itself.

**Keep it running**: for long-lived local use, keep the terminal session open or run `node server.mjs` under your own process supervisor bound to loopback. Remember it is **not** hardened for remote/multi-user access.

### 3.3 Desktop development mode

```bash
npm ci
npm run desktop
```

- Runs `electron .` with data stored in `<repo>/.desktop-data/` (override with `MATT_DECK_DATA_DIR`).
- Changes under `public/` reload the window automatically; changes to `desktop/` or root `.mjs` modules require restarting `npm run desktop`.

### 3.4 Build your own desktop installers

Package for the **current host OS/architecture** into `release/`:

```bash
npm run dist
```

`npm run dist` runs three steps: regenerate icons (`scripts/make-icon.mjs`), prepare build metadata and optional seed (`scripts/prepare-build.mjs`), and package with `electron-builder` (`electron-builder.yml`). Packaged targets:

| Host | Output files in `release/` |
|---|---|
| Windows (x64) | NSIS installer `MattDeck Setup <version>.exe` and `MattDeck-<version>-win.zip` |
| macOS (x64 & arm64) | `MattDeck-<version>.dmg` / `MattDeck-<version>.zip` (x64) and `MattDeck-<version>-arm64.dmg` / `MattDeck-<version>-arm64-mac.zip` (arm64) |
| Linux (x64) | `MattDeck-<version>.AppImage` and `matt-deck_<version>_amd64.deb` |

Useful build environment flags:

- `CSC_IDENTITY_AUTO_DISCOVERY=false` — skip searching for code-signing certificates (recommended for unsigned local builds; macOS config already uses ad-hoc `identity: '-'`).
- `MATT_DECK_INCLUDE_SEED=1` — explicitly copy your local `deck.local.json` into `build/seed-deck.json` so a fresh install can migrate your project list on first launch. **Off by default** (`prepare-build.mjs` deletes any stale seed on every run) so personal paths never ship in public artifacts.
- On Linux, building `.deb` requires `libarchive-tools` and `rpm` packages installed (`sudo apt-get install -y libarchive-tools rpm` on Debian/Ubuntu) as well as `homepage` in `package.json` and `linux.maintainer` in `electron-builder.yml` (both already configured in the repo).

To verify a clean checkout before packaging, run:

```bash
npm run check
npm test
```

---

## 4. Environment variables reference

| Variable | Applies to | Description |
|---|---|---|
| `MATT_DECK_PORT` | Browser mode | Loopback HTTP port (default `4317`). |
| `MATT_DECK_DEFAULT_PROJECTS` | Browser mode | Initial projects used only when `deck.local.json` does not exist yet (JSON array of `{ "root", "name"? }` objects/paths, or delimited path list). |
| `MATT_DECK_DATA_DIR` | Desktop | Override the desktop data directory (defaults to platform data dir when packaged, `.desktop-data/` in dev). |
| `MATT_DECK_LEGACY_DECK` | Desktop (first run) | Explicit path to a legacy `deck.local.json` to migrate into `deck.json` only when `deck.json` does not exist. |
| `MATT_DECK_SKILLS` | Both | Explicit skills root directory override. If unset: in-app setting → `~/.agents/skills` → `~/.claude/skills` → `~/.codex/skills`. |
| `GITHUB_TOKEN` | Both | Optional GitHub token to raise GitHub API rate limits when checking `mattpocock/skills` upstream status. Read-only network use. |
| `MATT_DECK_NO_OPEN` | Browser launch script | Set to `1` to skip opening a browser tab in `start-matt-deck.bat` / `scripts/launch.mjs` (equivalent to `--no-open`). |
| `MATT_DECK_INCLUDE_SEED` | `npm run dist` | Set to `1` to bundle `deck.local.json` as `build/seed-deck.json`. Default off. |
| `ELECTRON_MIRROR` / `ELECTRON_BUILDER_BINARIES_MIRROR` | `npm ci` / `npm run dist` | Mirror URLs for downloading Electron and packaging binaries in restricted networks. |

---

## 5. Network access and write boundary summary

- **No cloud accounts, no telemetry**: registered project Markdown files stay on your machine and are read locally.
- **Outbound network calls**: only when checking official GitHub Releases for app updates (and downloading/verifying an update you trigger), when checking skill upstream status/diffs against `mattpocock/skills` on GitHub (or loading skill content from upstream), plus `npm`/Electron downloads during install and packaging. External `http(s)` links inside documents open in your OS default browser.
- **Writes on disk**: Matt Deck writes its own config/data files (`deck.json` / `deck.local.json`, window state, desktop settings) and the demo project folder inside its own data directory. Browser mode is strictly read-only toward registered projects. In desktop builds, only two trusted main-window IPC paths may write inside a registered project: ticket acceptance write-back (guarded by registration, pending-acceptance status, expected content fingerprint, and real-path containment checks) and interactive overlay runtime state snapshots strictly scoped to `<projectRealRoot>/.matt-deck/overlays/<layerId>.deck-state.json` (no symlinks, no `allowedLinks` borrowing, demo project read-only, never editing overlay definitions, `.gitignore`, or agent rules). Legacy `ticket-overlay.json` is never auto-activated or modified.
