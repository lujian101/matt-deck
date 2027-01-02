# Contributing to Matt Deck

Thanks for taking the time to contribute. Matt Deck is a local-first, read-only-by-default developer workbench that renders specs, implementation tickets, dependency graphs, wayfinder maps, ADRs, glossaries, and skill upstream status from Markdown files on disk.

Please read this guide before opening a pull request.

## Prerequisites and local commands

- **Node.js >= 22** (see `engines` in `package.json`). No global build tools, bundlers, or transpilers are required for development.
- Dependencies are locked by `package-lock.json`; use `npm ci` for a clean, reproducible install.

| Command | What it does |
|---|---|
| `npm ci` | Install exact locked dependencies (also used by CI). |
| `npm start` | Start browser mode (`node server.mjs`) on loopback `http://127.0.0.1:4317`. Local browser-mode config is written to `deck.local.json` (git-ignored). |
| `npm run desktop` | Launch the Electron desktop app in development (`electron .`), using `app://matt` and `.desktop-data/` for local data. Only `public/` changes auto-reload; changes to `desktop/` or root `.mjs` modules require restarting the process. |
| `npm run check` | Run `node --check` syntax validation across all listed runtime, frontend, script, and support modules. |
| `npm test` | Run the full `node --test` unit test suite (`test/*.test.mjs`). |
| `npm run dist` | Regenerate icons (`make-icon.mjs`), run seed-safe build preparation (`prepare-build.mjs`), and package desktop installers into `release/` with `electron-builder`. |

Never commit `deck.local.json`, `build/seed-deck.json`, `.desktop-data/`, `release/`, or `node_modules/`. `npm run dist` only includes a local project seed when `MATT_DECK_INCLUDE_SEED=1` is explicitly set; public CI builds always keep it disabled.

## Architecture and engineering ground rules

### Zero-build, native ESM

- The package is native ESM (`"type": "module"` in `package.json`), running directly on Node.js >= 22 without a compilation step.
- Frontend files in `public/` are plain ES modules (`*.mjs`, `*.js`) and CSS served as-is — **zero build step**. Do not introduce JSX, TypeScript compilation, or a bundler requirement into the frontend.
- Separation of concerns:
  - `server.mjs`: HTTP adapter for browser mode.
  - `routes.mjs`: transport-agnostic routing core and static asset whitelist; Markdown responses are rendered via `markdown-renderer.mjs`.
  - `catalog.mjs`, `query.mjs`, `skills.mjs`, `skills-upstream.mjs`, `app-update.mjs`, `ticket-assessment.mjs`, `ticket-overlay.mjs`, `ticket-overlay-protocol.mjs`, `demo-project.mjs`: domain scanning, parsing, and query logic (`app-update.mjs` handles GitHub Releases version checking, asset matching, and SHA-256 verification; `ticket-overlay.mjs` preserves the legacy work-state parser and explicit migration helpers without auto-activating old files; `ticket-overlay-protocol.mjs` discovers two-tier declarative overlay definitions and projects read-only and interactive slots into the unified overlay contract).
  - `desktop/`: Electron main process (`main.mjs`), custom `app://matt` protocol handler (`protocol.mjs`), store, tray, watcher, and trusted IPC handlers (`preload.cjs` bridge). Keep Node/Electron privileged APIs out of renderer code.
- Markdown and rendering libraries that runtime code imports (`markdown-it`, `highlight.js`) must live in `dependencies` of `package.json`, **not** `devDependencies`. Packaging uses `asar: false` and runs from the packaged `node_modules`, so a dev-only runtime import breaks installed apps.

### Strict Content Security Policy

The app is served with a strict Content Security Policy:

`default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'`

When editing HTML, JS, or Markdown rendering:

- **No inline `<script>` blocks, no `style="..."` attributes, and no inline event handlers** (`onclick`, etc.) — browsers and Electron enforce `script-src 'self'` and `style-src 'self'`.
- Do not load external scripts, stylesheets, fonts, or images from CDNs; keep everything same-origin under `public/`.
- Use CSS classes defined in `public/style.css` and toggle classes/attributes from JS instead of setting inline styles where layout rules belong. If an element's dynamic position must be set from JS, keep it minimal and verify it does not rely on a `<style>` attribute policy bypass.
- All icons go through `public/icons.mjs` (and the local `public/favicon.svg`), never external icon URLs.
- Markdown rendering must escape untrusted text and reject unsafe link schemes (`javascript:` etc.); add regression tests for any new Markdown syntax.

### Whitelist and packaging linkage checklist

Before submitting a change, check every item that applies:

- [ ] **New static file under `public/`**: registered in `routes.mjs` in the `assets` whitelist (otherwise requests return `404`), and referenced via same-origin paths only.
- [ ] **New `.mjs`, `.js`, or `.cjs` runtime or script file**: added to the `scripts.check` script in `package.json` so `npm run check` validates its syntax.
- [ ] **New runtime module in the repository root**: also listed under `files:` in `electron-builder.yml` (`public/**` and `desktop/**` are already wildcarded there), in `PUBLIC_ROOT_FILES` of `scripts/export-public.mjs` (mirrored in the `ROOT_PUBLIC_FILES` fixture of `test/export-public.test.mjs`) and in the root-module lists of this file, because the public export is an explicit allow-list.
- [ ] **New npm package imported at runtime**: placed in `dependencies` in `package.json` with `package-lock.json` updated (`npm install <pkg> --save` or `npm install --save-dev <pkg>` for dev-only tooling).
- [ ] **Icon changes**: `build/icon.png`, `build/trayTemplate.png`, `build/trayTemplate@2x.png`, and `public/favicon.svg` are tracked and tested against `scripts/make-icon.mjs` by `test/icon-assets.test.mjs`. After changing icon geometry, run `node scripts/make-icon.mjs` (or `npm run dist`) and commit the regenerated assets.
- [ ] **CI / packaging configs**: `ci.yml` runs only `npm ci`, `npm run check`, and `npm test` with no private secrets; public export must not need private process directories.

## Testing conventions

- Tests use built-in `node:test` and `node:assert/strict`, run with `npm test` (`node --test test/*.test.mjs`).
- Write tests against observable public interfaces (HTTP routes, exported functions, CLI exit codes and outputs) rather than private internals.
- **Self-contained temporary fixtures**: create temporary directories with `fs.mkdtempSync(path.join(os.tmpdir(), '<prefix>-'))` and clean them up in `t.after(() => fs.rmSync(dir, { recursive: true, force: true }))`.
- Do **not** rely on real files from `.agentic-dev/`, `.scratch/`, or `.agents/` in this repository inside unit tests — those directories are private process directories and do not exist in clean public clones. The one deliberate exception is `test/project-manager-skill.test.mjs`, which tests a maintainer-local skill under `.agents/skills/project-manager-dispatch/` when present and explicitly skips with `t.skip(...)` when `.agents/` is absent (e.g. in a public export).
- Run `npm run check` and `npm test` locally before pushing. GitHub Actions (`.github/workflows/ci.yml`) runs both on `windows-latest`, `macos-15-intel`, and `ubuntu-latest` with Node.js 22 (macOS is pinned to the standard Intel runner pool instead of `macos-latest`, which currently targets the capacity-constrained ARM64 pool). `.gitattributes` pins LF checkout for text files (`* text=auto eol=lf`) and binary handling for images so Windows `core.autocrlf=true` checkouts do not break line-ending-sensitive tests.

## Public repository export boundary

This repository is developed in a private workspace that carries local process history (`.agentic-dev/`, `.agents-ruler/`, `.scratch/`, `.agents/`). The public GitHub repository is initialized from a clean export so none of that private history or machine-local configuration is pushed.

`scripts/export-public.mjs` performs a deterministic, allow-list-only export (never "copy everything and delete blocklisted folders"):

```bash
# Preview the exact file manifest without writing anything to disk
node scripts/export-public.mjs --out /path/to/matt-deck-public --dry-run

# Export into a new or empty directory
node scripts/export-public.mjs --out /path/to/matt-deck-public

# Explicitly rebuild an existing non-empty target directory (removes its previous contents)
node scripts/export-public.mjs --out /path/to/matt-deck-public --force
```

Contract guarantees:

- **Included by allow-list**: the twelve listed root runtime modules (`server.mjs`, `routes.mjs`, `app-update.mjs`, `markdown-renderer.mjs`, `catalog.mjs`, `ticket-assessment.mjs`, `ticket-overlay.mjs`, `ticket-overlay-protocol.mjs`, `demo-project.mjs`, `skills.mjs`, `skills-upstream.mjs`, `query.mjs`), `start-matt-deck.bat` (referenced by `README.zh-CN.md`), `package.json`, `package-lock.json`, `electron-builder.yml`, `.gitignore`, `.gitattributes`, `README*`, `roadmap.md`, `GLOSSARY.md`, `LICENSE`, `CONTRIBUTING.md`, public `AGENTS.md` (written to the exported root from the **ruler-compiled public guide** `.agents-ruler/build/AGENTS.md`, which is compiled from `.agents-ruler/sources-public/` fragments via `agents.public.json`), `.github/`, `desktop/`, `docs/`, `public/`, `scripts/`, `test/`, and only the three tracked icon files `build/icon.png`, `build/trayTemplate.png`, `build/trayTemplate@2x.png`. Other root `.mjs` scripts (for example a local helper script) and other root Markdown files are **not** exported.
- **Always excluded (at any depth)**: `.git`, `.agentic-dev/`, `.agents-ruler/` (including `.agents-ruler/build/` as a directory — only its public `AGENTS.md` compilation is mapped to exported root `AGENTS.md`), `.scratch/`, `.agents/`, other local agent tool directories (`.claude/`, `.codex/`, `.opencode/`, `.zcode/`), `deck.local.json` (and temp variants), `CLAUDE.md`, **any literal `AGENTS.md` file in the source tree** (the maintainer's private root `AGENTS.md` and nested `AGENTS.md` files are never copied to public `AGENTS.md`), `*.bak`, `.desktop-data/`, `release/`, `node_modules/`, `build/seed-deck.json`, `build/build-info.json`, `__pycache__`, and compiled Python files (`*.pyc`, `*.pyo`, `*.pyd`).
- **Generated-file rule for `AGENTS.md`**: no `AGENTS.md` is ever hand-edited. In the maintainer's full workspace, private `AGENTS.md` and `CLAUDE.md` compile from `.agents-ruler/sources/` (`agents.json`), while the public guide compiles from `.agents-ruler/sources-public/` (`agents.public.json`) into `.agents-ruler/build/AGENTS.md`; `ruler.bat apply --yes` compiles both configurations in one run. Export copies the compiled public guide to the exported root `AGENTS.md` (re-exporting an already-exported public checkout without `.agents-ruler/` copies its root `AGENTS.md` unchanged, so export is idempotent). Unit tests verify the `ruler-fingerprint` matches the `sources-public/` fragments and that exported `AGENTS.md` has no private paths or broken links.
- **Filesystem walk, not git index**: whitelisted directories are walked on the filesystem (so brand-new public files are included before `git add`), which means untracked local notes placed inside `public/`, `docs/`, `test/`, etc. would be picked up. Always audit `--dry-run` output and the printed manifest before initializing a public repository.
- **No symlinks followed**: symbolic links, directory junctions, and non-regular files are skipped during collection so linked private directories cannot leak into exports. Existing `--out` directories that are themselves symlinks/junctions are refused outright.
- **Strict CLI option values**: `--out` and `--source` require an explicit directory argument that does not start with `--`; missing or option-like values fail with exit code 1 and write nothing.
- **Source stays strictly read-only**: the script never writes to `sourceRoot`. Target overlap guards refuse `--out` paths inside the source repo, equal to it, an ancestor of it, a filesystem root, or the user home directory / any ancestor of the home directory (resolved through real paths). Exporting into ordinary subdirectories of the home folder (such as a dedicated export folder on the Desktop or temp folder) is allowed.
- **Non-empty target safety**: an existing non-empty target directory is refused by default and nothing is written or deleted. Only with explicit `--force` does the script rebuild it in place — and even `--force` refuses Git working trees (directories containing `.git`) and exact special system/user folders (`Desktop`, `Downloads`, `Documents`, `%APPDATA%`, `%LOCALAPPDATA%`, home itself) before touching anything.
- **Output summary**: prints file count, total bytes, per-directory breakdown, and the full relative file manifest so you can audit the boundary before `git init`.

To start or update a clean public checkout:

1. Export into an empty temporary directory and inspect `Total files` and the printed manifest.
2. Run `git status` in your source repository to confirm the export did not modify it.
3. In the clean export directory, run `npm ci && npm run check && npm test` to confirm external contributors can build and test from a clean checkout.
4. Initialize a fresh Git repository (`git init`) in the exported directory — never point the export target at your private clone or add a public remote to the private repository.

For subsequent one-way syncs from the source workspace into an **already initialized, clean** public Git working tree, `scripts/sync-public.mjs` mirrors the allow-listed file set without touching `.git` or git-ignored local files (such as `node_modules/` and `release/`):

```bash
# Read-only preview of added/changed/deleted public files
node scripts/sync-public.mjs --target /path/to/existing-public-clone --dry-run

# Mirror + run npm run check & npm test in target, then commit locally (add --push to push)
node scripts/sync-public.mjs --target /path/to/existing-public-clone --message "Sync public files" --push
```

`sync-public.mjs` refuses dirty target working trees by default (override only deliberately with `--allow-dirty`), refuses targets overlapping the source workspace, refuses `--push` unless `origin` matches the expected public repository (or explicit `--expect-remote`), and when given `--tag vX.Y.Z` verifies the tag equals `v` + target `package.json.version` and does not already exist locally or on `origin` before tagging.

## CI and release automation

- **Continuous integration (`.github/workflows/ci.yml`)**: runs on every `push` and `pull_request` across `windows-latest`, `macos-15-intel`, and `ubuntu-latest` with Node.js 22 (`npm ci`, `npm run check`, `npm test`). It has read-only repository permissions and uses no secrets. macOS is pinned to `macos-15-intel` because `macos-latest` currently targets ARM64 (`arm64`) hosted runners that suffer capacity queue timeouts (`job was not acquired by Runner`); `macos-15-intel` runs in the standard x64 pool and `electron-builder.yml` still cross-builds both `x64` and `arm64` macOS packages during releases.
- **Release pipeline (`.github/workflows/release.yml`)**: runs only when a `v*` tag is pushed:
  - A build matrix on Windows, macOS, and Linux runs `npm ci`, `npm run check`, and `npm test`, then builds unsigned desktop packages (`npm run dist -- --publish never` with `MATT_DECK_INCLUDE_SEED: '0'` and `CSC_IDENTITY_AUTO_DISCOVERY: 'false'`).
  - A verification step fails the build if `build/seed-deck.json` exists in the workspace or inside packaged resources, so maintainer-local project paths cannot ship in public installers.
  - Build artifacts are uploaded as workflow artifacts (`.exe`/`.zip` for Windows, `.dmg`/`.zip` for macOS `x64` and `arm64`, `.AppImage`/`.deb` for Linux).
  - The `Draft Release` job downloads all installers, writes release notes with SmartScreen/Gatekeeper first-launch instructions and SHA-256 checksums, and creates (or updates) a **Draft GitHub Release** using `gh release create --draft`.
- **Draft-first publishing rule**: pushing a tag never publishes a public release automatically. The workflow updates a release **only while it is still a draft**; if the tag already has a published release, the job refuses to overwrite its assets and fails. A maintainer inspects the draft assets, verifies checksums and release notes, and clicks **Publish release** on GitHub.
- For end-user installation and deployment instructions, see [docs/deployment.md](docs/deployment.md).

## Commit and pull request conventions

- Keep commits focused on one logical change; do not mix unrelated refactors, formatting churn, or local config edits.
- Write clear, concise commit subject lines that state the concrete change in imperative form (for example, `Add public export whitelist guard` or `修复停靠面板窄屏宽度收敛`), with optional body lines explaining non-obvious trade-offs.
- Update user-facing documentation (`README.md`, `README.zh-CN.md`, `roadmap.md`) and `GLOSSARY.md` when you add or rename user-visible capabilities or domain terms. Update `docs/deployment.md` and `docs/deployment.zh-CN.md` together when install, deployment, data-directory, or packaging behavior changes. Update `AGENTS.md` rules through rule fragments — `.agents-ruler/sources/` for the maintainer workspace and `.agents-ruler/sources-public/` for the public guide — and regenerate with `ruler.bat apply` (never hand-edit generated `AGENTS.md` files). Architectural decisions with lasting trade-offs belong in `docs/adr/`.
- Open pull requests with a clear description of **what changed**, **why**, and **how it was verified** (`npm run check`, `npm test`, manual browser/desktop verification). Reference an issue if one exists.

## Reporting bugs and proposing features

Use the issue templates in `.github/ISSUE_TEMPLATE/`:

- **Bug Report** asks for operating system, app edition/version, Node.js version (for browser mode or source runs), and reproduction steps.
- **Feature Request** asks for problem/motivation and proposed solution.

Prebuilt desktop packages are currently unsigned; on Windows, SmartScreen's "Windows protected your PC" prompt is expected on first launch (**More info → Run anyway**). That prompt by itself is not a bug — please only file issues for crashes, broken rendering, CSP errors, or incorrect data behavior.
