# Matt Deck

[中文说明](README.zh-CN.md)

<p>
  <a href="https://github.com/mattpocock/skills">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="https://res.cloudinary.com/total-typescript/image/upload/v1777382277/skills-repo-dark_2x.png">
      <source media="(prefers-color-scheme: light)" srcset="https://res.cloudinary.com/total-typescript/image/upload/v1777382277/skill-repo-light_2x.png">
      <img alt="mattpocock/skills" src="https://res.cloudinary.com/total-typescript/image/upload/v1777382277/skill-repo-light_2x.png" width="220">
    </picture>
  </a>
</p>

> Unofficial local companion workbench built for [mattpocock/skills](https://github.com/mattpocock/skills) (*Skills for Real Engineers* by Matt Pocock).

A local-first, read-only-by-default developer workbench for visualizing projects managed with Matt Pocock's agent skills — specs, implementation tickets, dependency graphs, wayfinder maps, ADRs, glossaries, handoffs, and skill upstream status in one place.

![Matt Deck dark overview with the built-in sample project](docs/screenshots/overview-dark.png)

![Dependency graph canvas with ticket prerequisites and statuses](docs/screenshots/graph-canvas.png)

![Skill capability map with upstream sync status](docs/screenshots/capability-map.png)

*Screenshots show the built-in sample project; the UI switches instantly between English and Chinese (`中 / EN`) and dark/light themes.*

> **Platform & Language Status**
> - **Desktop app (Electron)**: Packaged for **Windows (x64)**, **macOS (x64 / arm64)**, and **Linux (x64)**. Installers are built automatically by GitHub Actions when a `v*` tag is pushed and attached to a draft GitHub Release for review.
> - **Browser mode (`npm start`)**: Works cross-platform on **Windows, macOS, and Linux** with Node.js >= 22 (loopback-only at `http://127.0.0.1:4317`).
> - **UI language**: Full **English (`en`)** and **Simplified Chinese (`zh-CN`)** bilingual UI with automatic system/browser locale detection, a top-bar `中 / EN` instant switcher, and bilingual built-in sample projects (user Markdown files remain untranslated).

---

## Why Matt Deck?

Matt Pocock's agent skills (`to-spec`, `to-tickets`, `wayfinder`, `grill-with-docs`, `domain-modeling`, `triage`, `handoff`, etc.) produce clean, structured Markdown files directly inside your repo — but across multiple active projects, it is hard to see:

- Which tickets are **ready to start** vs. blocked by upstream dependencies or waiting on human review
- How specs, exploration maps, ADRs, and glossary terms connect across projects
- Which local Matt Pocock skills are **out of date** or **locally modified** compared to `mattpocock/skills`

Matt Deck reads those Markdown files directly from disk with **zero external accounts, zero cloud sync, and zero build step** (native ESM + vanilla JS + strict CSP).

---

## Features

- **Cross-Project Overview**: Actionable tickets, blocked/waiting items, human-review queue, and unread status-change indicators across all registered local repositories.
- **Interactive Dependency Graph Canvas**: Pan, zoom, fit-to-view, obstacle-avoiding cross-layer edges, drag-to-arrange cards, and dependency chain highlighting.
- **Full Artifact Coverage**:
  - Specs (`.scratch/<feature>/spec.md`) & Implementation Tickets (`issues/*.md`)
  - Wayfinder Exploration Maps (`map.md` with `research` / `prototype` / `grilling` / `task` badges)
  - Architecture Decision Records (`docs/adr/*.md`) & Ubiquitous Language Glossary (`GLOSSARY.md`)
  - Inbox & Bug Records (auto-detected `inbox/` and `bugs/` folders), Knowledge & Research Docs, and Full Project Doc Tree
  - Auto-discovered Temp Handoffs (`handoff` skill output)
- **Skill Capability Map & Upstream Diff Status**: Auto-detects `~/.agents/skills`, `~/.claude/skills`, and `~/.codex/skills` (or switchable in-app), compares local `SKILL.md` git blob SHAs against `mattpocock/skills`, and copies ready-to-run `npx skills` commands.
- **Built-in Demo Project**: Start empty and click **Load Demo Project** to explore every view without configuring a local repo first.
- **Strict Read-Only Default & Scoped Desktop Writes**: Registered project files are read-only by default, and browser mode never writes into projects. The Desktop edition exposes only two trusted main-window IPC write paths into registered projects: explicit human acceptance registration on a ticket, and per-layer interactive overlay runtime snapshots (`<projectRoot>/.matt-deck/overlays/<layerId>.deck-state.json`). Native ticket Markdown, overlay definitions, `.gitignore`, and agent rules are never altered by overlays.
- **Two-Tier Declarative Ticket Overlays**: Out of the box, Matt Deck displays only native Matt ticket statuses with no pre-installed interactive marks. Opt in by adding read-only or interactive JSON definitions in `~/.matt-deck/overlays/` (user-level) or `<projectRoot>/.matt-deck/overlays/` (project-level whole-layer override). Interactive marks save per project in `*.deck-state.json` (recommended in `.gitignore`), support single/multi-select options, optional notes, and explicit `autoClearWhen` rules, and ship with a copyable offline workspace agent handbook plus explicit preview/export migration for legacy `ticket-overlay.json` data.
- **Separated Project Settings & Global Defaults**: The project header opens **Project settings** (tracker folders, extra docs, allowed directory links) separately from **Manage registration** (name, local folder, remove registration); both dialogs and Global settings provide **Cancel** alongside Save. The top-bar gear opens **Global settings** to edit default scan folders (a simple relative-path list) that prefill tracker folders when creating or binding a project. Spec and map preview cards expose path copy, open-original, and open-containing-folder buttons directly. Task boards, custom `progress.md` files, and per-project advanced folder mappings are not hardcoded into scanning.

---

## Quick Start

> Full install, upgrade, data-directory, and source deployment details: see the [Deployment Guide](docs/deployment.md) (or [中文部署指南](docs/deployment.zh-CN.md)).

### Prerequisites

- **Node.js >= 22**

### Browser Mode (Windows / macOS / Linux)

```bash
git clone https://github.com/lujian101/matt-deck.git
cd matt-deck
npm ci
npm start
```

Open `http://127.0.0.1:4317` in your browser. On first launch, click **加载示例项目 (Load Demo Project)** to try all views immediately, or register any local repository. Browser mode is loopback-only by design — do not expose it to a LAN or the public internet.

### Desktop App (Windows / macOS / Linux)

Download the installer for your platform from the [GitHub Releases page](https://github.com/lujian101/matt-deck/releases):

| Platform | Installers | Notes |
|---|---|---|
| Windows (x64) | `MattDeck.Setup.<version>.exe` (NSIS installer) and `MattDeck-<version>-win.zip` (portable) | Extract the portable zip and run `MattDeck.exe`. |
| macOS (x64 / arm64) | `MattDeck-<version>.dmg` / `MattDeck-<version>-mac.zip` (Intel) and `*-arm64.dmg` / `*-arm64-mac.zip` (Apple Silicon) | Pick the build matching your Mac chip. |
| Linux (x64) | `matt-deck_<version>_amd64.deb` and `MattDeck-<version>.AppImage` (portable) | Make the AppImage executable (`chmod +x`) before running. |

To run or build the desktop app locally on the current platform:

```bash
npm ci
npm run desktop   # Run Electron desktop window in dev mode (hot-reloads public/)
npm run dist      # Build installers for the current platform into release/
```

`npm run dist` builds the NSIS installer and portable zip on Windows, `dmg` and `zip` packages for `x64` and `arm64` on macOS, and `AppImage` and `deb` packages on Linux. Pushing a `v*` tag triggers `.github/workflows/release.yml`, which runs the syntax check and test suite on all three platforms and attaches the installers to a GitHub Draft Release without bundling any local seed configuration.

#### First launch on unsigned builds

Prebuilt packages are not code-signed yet, so the operating system may show a one-time warning:

- **Windows SmartScreen**: if "Windows protected your PC" appears, click **More info → Run anyway**. If a downloaded archive is blocked, right-click it, open **Properties**, and check **Unblock**.
- **macOS Gatekeeper**: right-click the app and choose **Open**, then confirm **Open**, or approve it under **System Settings → Privacy & Security → Open Anyway**. If macOS reports that the app is damaged, run `xattr -dr com.apple.quarantine /Applications/MattDeck.app` in Terminal and open it again.

The desktop app uses a custom `app://matt` protocol (no local HTTP port opened), persists window bounds and dark/light theme, minimizes to the system tray on Windows and macOS (Linux closes the window by default and exposes a tray toggle), and supports native folder pickers.

---

## Environment Variables

| Variable | Description |
|---|---|
| `MATT_DECK_PORT` | HTTP port for browser mode (default: `4317`, loopback `127.0.0.1` only). |
| `MATT_DECK_SKILLS` | Explicit skill directory override. If unset, resolves in order: in-app setting → `~/.agents/skills` → `~/.claude/skills` → `~/.codex/skills`. |
| `GITHUB_TOKEN` | Optional GitHub token to raise API rate limits when checking `mattpocock/skills` upstream status. |
| `MATT_DECK_DATA_DIR` | Override desktop data directory (default: platform app data directory `matt-deck` when packaged — `%APPDATA%` on Windows, `~/Library/Application Support` on macOS, `$XDG_CONFIG_HOME` or `~/.config` on Linux — and `.desktop-data/` in dev). |
| `MATT_DECK_NO_OPEN` | Set to `1` to skip auto-opening the browser in launch scripts. |

---

## Development & Testing

```bash
npm run check     # Syntax check across all runtime and script modules
npm test          # Run built-in node --test suite
```

For full installation and deployment details see [docs/deployment.md](docs/deployment.md); for the capability roadmap, engineering conventions, and contribution guidelines see [roadmap.md](roadmap.md) and [CONTRIBUTING.md](CONTRIBUTING.md). AI coding agents working on this repository should read [AGENTS.md](AGENTS.md).

---

## License

[MIT](LICENSE)
