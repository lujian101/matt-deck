# 安装与部署指南（Matt Deck）

[English](deployment.md) · [返回中文 README](../README.zh-CN.md)

本文说明如何在 Windows、macOS 与 Linux 上安装、运行、升级和自行打包 **Matt 工作台（Matt Deck）**。贡献工程规范见 [CONTRIBUTING.md](../CONTRIBUTING.md)，术语定义见 [GLOSSARY.md](../GLOSSARY.md)。

## 1. 选择运行形态

Matt Deck 有两种运行形态：

| 运行形态 | 请求分发方式 | 网络暴露面 | 适用场景 |
|---|---|---|---|
| **桌面版**（日常推荐使用） | Electron 窗口通过自定义协议 `app://matt` 加载 | **不监听任何 HTTP 端口** | 日常浏览、人工验收登记、系统原生目录选择框、系统托盘驻留 |
| **浏览器模式**（`npm start`） | 本地 HTTP 服务（`server.mjs`），地址 `http://127.0.0.1:4317` | 仅本机回环（`127.0.0.1` / `localhost`） | 开发调试、以及在同一台电脑上核对窄屏/手机宽度布局 |

> **安全说明——浏览器模式仅限本机单用户使用。**
> `server.mjs` 只绑定 `127.0.0.1`，并拒绝 `Host` 头不是 `127.0.0.1:<端口>` 或 `localhost:<端口>` 的请求（同时校验 `Origin` 与 `Sec-Fetch-Site` 防止跨站请求）。它没有用户登录鉴权，也没有 TLS 终结。**不要把浏览器模式暴露给局域网或公网，也不要放到公网反向代理后面**——非回环 `Host` 头的请求按设计会返回 `403`。

两种形态对**已登记项目文件默认只读**。唯一写回项目文件的路径是桌面版的人工验收登记（经受信主窗口 IPC 校验项目、状态、原文版本与真实路径）。其余写入仅发生在工作台自己的配置/数据目录，或在数据目录内生成「示例项目」文件。

---

## 2. 方式一：安装官方预构建桌面版（推荐普通用户）

从 [GitHub Releases 页面](https://github.com/lujian101/matt-deck/releases) 下载已正式发布的安装包；如需核对完整性，可对照发布说明中的 SHA-256 清单。

### 2.1 该下载哪个文件

下表 `<version>` 指版本号（例如 `0.1.0`）：

| 平台 | 安装包 | 免安装压缩包 | 说明 |
|---|---|---|---|
| **Windows (x64)** | `MattDeck.Setup.<version>.exe`（NSIS 安装程序） | `MattDeck-<version>-win.zip` | 本地构建出的文件名为 `MattDeck Setup <version>.exe`（带空格）；上传到 GitHub Release 后空格被规范为点号 `MattDeck.Setup.<version>.exe`，两者是同一个安装程序。 |
| **macOS（Apple Silicon，arm64）** | `MattDeck-<version>-arm64.dmg` | `MattDeck-<version>-arm64-mac.zip` | 适用于 M1/M2/M3/M4 等 Apple Silicon 芯片 Mac。 |
| **macOS（Intel，x64）** | `MattDeck-<version>.dmg` | `MattDeck-<version>-mac.zip` | 适用于 Intel 芯片 Mac（文件名不带 `-arm64`）。 |
| **Linux (x64)** | `matt-deck_<version>_amd64.deb` | `MattDeck-<version>.AppImage` | Debian/Ubuntu 系 `.deb` 安装包，或免安装 AppImage。 |

不确定 Mac 芯片类型：点击屏幕左上角 **苹果菜单 → 关于本机**，看「芯片 / Chip」一栏（Apple M 系列选 `arm64`，Intel 选 `x64`）。

### 2.2 Windows 安装步骤

1. 下载 `MattDeck.Setup.<version>.exe`（或免安装 zip）。
2. 若出现 **Windows SmartScreen** 提示「Windows 已保护你的电脑」，点击 **「更多信息 → 仍要运行」**（英文系统：**More info → Run anyway**）。
   - 若下载的 `.zip` 被系统标记锁定，先右键 zip 文件 →「属性」→ 勾选 **「解除锁定」** → 确定，再解压。
3. 运行 NSIS 安装向导：当前用户级安装（`perMachine: false`，无需管理员权限），可自选安装目录，自动创建开始菜单与桌面快捷方式 **MattDeck**。
   - 使用免安装 zip 时，解压到任意目录后直接运行其中的 `MattDeck.exe`。
4. 首次启动进入空状态开箱引导：点击 **「加载示例项目」** 可立即体验全部视图，或登记本机已有项目目录。

### 2.3 macOS 安装步骤

1. 按芯片下载对应 `.dmg`（或 `.zip`）。
2. 打开 `.dmg`，将 **MattDeck.app** 拖入「应用程序」（Applications）；zip 则解压后把 `MattDeck.app` 移入「应用程序」。
3. 构建采用 ad-hoc 签名且**未经 Apple 公证**，首次打开可能触发 **macOS Gatekeeper** 提示：
   - 右键 `MattDeck.app` → **「打开」** → 在弹窗中再次点击 **「打开」**；或
   - 打开 **「系统设置 → 隐私与安全性」**，下拉到 MattDeck 的安全提示处点击 **「仍要打开」**；
   - 若提示 **「应用已损坏，无法打开」**，在终端执行以下命令后重新打开：

     ```bash
     xattr -dr com.apple.quarantine /Applications/MattDeck.app
     ```

### 2.4 Linux 安装步骤（x64）

- **AppImage（免安装）**：

  ```bash
  chmod +x MattDeck-<version>.AppImage
  ./MattDeck-<version>.AppImage
  ```

  AppImage 依赖 FUSE；在默认未装 `libfuse2` 的新发行版上，可安装 `libfuse2`（或 `libfuse2t64`），或使用 `./MattDeck-<version>.AppImage --appimage-extract-and-run` 运行。

- **`.deb` 安装包（Debian / Ubuntu）**：

  ```bash
  sudo apt install ./matt-deck_<version>_amd64.deb
  ```

  或使用 `dpkg` 安装后补依赖：

  ```bash
  sudo dpkg -i matt-deck_<version>_amd64.deb
  sudo apt-get install -f
  ```

### 2.5 窗口、托盘与开机自启动行为

- 桌面版使用 `app://matt` 进程内分发请求，**不启动本地 HTTP 服务，也不监听网络端口**。
- 关闭窗口时：**Windows 与 macOS 默认最小化到系统托盘**（「关闭窗口时最小化到托盘」开启）；**Linux 默认关闭即退出**，可在托盘菜单手动开启最小化到托盘。托盘菜单可重新打开窗口、切换开机自启动（Windows 与 macOS 提供，Linux 不提供）或彻底 **「退出」**。
- 若强制结束进程，窗口里尚未提交的表单编辑内容会丢失；已保存的项目登记与窗口设置均已持久化在磁盘上。

### 2.6 升级与卸载

- **应用内更新（推荐）**：桌面打包版启动后、常驻后台每 4 小时以及距上次检查满 4 小时再次唤起窗口时，会静默查询 GitHub 最新正式版（可在托盘菜单或更新弹窗中开关「自动检查更新」）。发现新版时会在侧栏左下角版本号旁亮起翡翠绿更新徽章，并弹出一次系统通知（点击通知、版本号或托盘菜单「检查更新…」即可打开更新弹窗查看说明、跳过该版本，或下载安装包并自动校验 `SHA256SUMS.txt` 中的 SHA-256 哈希）。
  - Windows NSIS 安装版校验通过后自动退出旧实例并拉起交互安装向导。
  - Windows 便携版 `.zip`、macOS `.dmg` 与 Linux `.AppImage`/`.deb` 校验通过后直接打开或定位安装包并给出指引。
  - 若校验缺失或不匹配，一律拒绝自动执行并引导前往 GitHub 发布页手动处理。
  - 浏览器模式（`npm start`）与桌面开发模式（`npm run desktop`）不自动检查；点击版本号仍可查询最新正式版与更新日志并跳转下载页。
- **手动升级**：先在托盘菜单点击 **「退出」** 彻底退出旧实例（仅关窗口在 Windows/macOS 上仍在托盘驻留），再运行新版安装向导（或替换 `.app` / 解压目录）。
  - **覆盖安装不会改动已登记项目、窗口状态与桌面设置**，因为它们保存在安装目录之外的本地数据目录中。
  - 免安装 zip 用户可把新版解压到新目录再运行其中的 `MattDeck.exe`，数据目录仍然共用同一份。
- **卸载**：通过 Windows「设置 / 控制面板」卸载、在 macOS 删除「应用程序」中的 `MattDeck.app`、或在 Linux 执行 `sudo apt remove matt-deck`。**卸载不会删除本地数据目录**——只有当你也想清除登记记录与配置时才手动删除该目录。

### 2.7 桌面版本地数据目录与文件

桌面版的数据保存在「本地数据目录」中：

| 平台 | 默认本地数据目录 |
|---|---|
| Windows | `%APPDATA%\matt-deck`（通常是 `C:\Users\<用户名>\AppData\Roaming\matt-deck`） |
| macOS | `~/Library/Application Support/matt-deck` |
| Linux | `$XDG_CONFIG_HOME/matt-deck`（未设置 `XDG_CONFIG_HOME` 时为 `~/.config/matt-deck`） |
| 桌面开发模式（`npm run desktop`） | 仓库内 `<repo>/.desktop-data/`（已被 `.gitignore` 忽略） |
| 任意形态覆盖 | 设置环境变量 `MATT_DECK_DATA_DIR` 指向目标目录 |

目录内包含：

| 文件 / 目录 | 作用 |
|---|---|
| `deck.json` | 已登记项目列表（`projects` 数组及其顺序）、已授权目录链接、交接记录与界面偏好，原子写入。 |
| `window-state.json` | 上次窗口位置、尺寸与最大化状态。 |
| `desktop-settings.json` | 界面语言、调试模式等桌面偏好。 |
| `ticket-overlay.json` | 旧版本遗留的工作台本地叠加态文件（浏览器模式为 `deck.local.ticket-overlay.json`）。常规扫描不再自动读取、激活或修改，原样保留供桌面端显式预览并导出为 `<projectRoot>/.matt-deck/overlays/<layerId>.deck-state.json` 与对应图层定义。 |
| `demo-project/` | 点击「加载示例项目」时按需生成的内置示例项目 Markdown 文件。 |

- **重置登记数据**：先彻底退出桌面版，再删除（或移走）`deck.json`，下次启动即回到空状态开箱引导。删除整个本地数据目录则连同窗口记忆与偏好一起重置。
- **首次启动迁移旧配置**：若启动时 `deck.json` 尚不存在，桌面版可按顺序尝试从 `MATT_DECK_LEGACY_DECK` 指定文件、开发模式仓库根的 `deck.local.json`、或随包 `build/seed-deck.json`（仅 `MATT_DECK_INCLUDE_SEED=1` 打包时存在）复制初始配置。一旦 `deck.json` 已存在，这些来源都不会再覆盖它。

---

## 3. 方式二：从源码部署与运行

### 3.1 前置要求与获取源码

- **Node.js >= 22** 与 npm（见 `package.json` 的 `engines`）。
- Git（用于克隆仓库）。源码直接运行**无需编译器、bundler 或全局构建工具**。

```bash
git clone https://github.com/lujian101/matt-deck.git
cd matt-deck
npm ci
```

部署和 CI 建议用 `npm ci`，严格按 `package-lock.json` 安装锁定版本；只有主动增删依赖时才用 `npm install`。

> **国内网络镜像**：安装 Electron 或打包下载二进制超时，可先设置镜像环境变量再执行 `npm ci` 或 `npm run dist`：
>
> ```bash
> ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/
> ELECTRON_BUILDER_BINARIES_MIRROR=https://npmmirror.com/mirrors/electron-builder-binaries/
> ```

### 3.2 浏览器模式（本机回环 Web 应用）

前台启动（跨平台）：

```bash
npm start
# 或：node server.mjs
```

浏览器访问 `http://127.0.0.1:4317`。启动前设置 `MATT_DECK_PORT` 可改端口。

**Windows 幂等后台启动脚本**（`start-matt-deck.bat` 调用 `scripts/launch.mjs`）：

```bat
npm ci
start-matt-deck.bat           :: 启动或复用后台服务，并打开默认浏览器
start-matt-deck.bat --no-open :: 仅确保后台服务就绪，不打开浏览器标签页
```

- 若端口上已有标题匹配的 Matt Deck 服务在运行，脚本直接复用并返回 `0`，不会重复拉起进程。
- 若端口被其他程序占用，脚本以退出码 `2` 退出并提示端口被占用，此时改设 `MATT_DECK_PORT` 后重试。
- 后台服务日志追加写入系统临时目录（`os.tmpdir()`）下的 `matt-deck-<端口>.log`。

**浏览器模式配置（`deck.local.json`）**：

- 保存在应用根目录 `deck.local.json`（已加入 `.gitignore`）。删除该文件即可重置浏览器模式的登记。
- 若 `deck.local.json` **尚不存在**，可用环境变量 `MATT_DECK_DEFAULT_PROJECTS` 预置初始项目（推荐 JSON 数组，目录必须在磁盘上真实存在才会被采纳）：

  ```bash
  MATT_DECK_DEFAULT_PROJECTS='[{"root":"/path/to/project-a","name":"项目甲"},{"root":"/path/to/project-b"}]' npm start
  ```

  也支持分隔路径列表（Windows 按 `,` 或 `;` 分隔；macOS/Linux 按 `:`、`,` 或 `;` 分隔）。一旦 `deck.local.json` 已存在，以文件内容为准，`MATT_DECK_DEFAULT_PROJECTS` 不再生效；两者都没有时，默认把应用目录自身作为初始项目。

**长期驻留运行**：本机长期使用可保持终端窗口打开，或用你自己的进程守护工具运行 `node server.mjs`。请始终把它当作**仅本机回环使用**的服务，不要对外网或局域网开放。

### 3.3 桌面开发模式

```bash
npm ci
npm run desktop
```

- 执行 `electron .` 启动桌面窗口，数据默认写入仓库内 `.desktop-data/`（可用 `MATT_DECK_DATA_DIR` 覆盖）。
- 修改 `public/` 下文件会自动刷新窗口；修改 `desktop/` 或根目录 `.mjs` 模块需要重启 `npm run desktop`。

### 3.4 自行打包安装包

为**当前宿主操作系统与架构**打包，产物输出到 `release/`：

```bash
npm run dist
```

`npm run dist` 依次执行：生成图标（`scripts/make-icon.mjs`）→ 准备构建信息与可选种子（`scripts/prepare-build.mjs`）→ 调用 `electron-builder` 打包（`electron-builder.yml`）。各平台产物：

| 打包平台 | `release/` 中的产物 |
|---|---|
| Windows (x64) | NSIS 安装包 `MattDeck Setup <version>.exe` 与免安装包 `MattDeck-<version>-win.zip` |
| macOS (x64 与 arm64) | `MattDeck-<version>.dmg` / `MattDeck-<version>.zip`（x64）以及 `MattDeck-<version>-arm64.dmg` / `MattDeck-<version>-arm64-mac.zip`（arm64） |
| Linux (x64) | `MattDeck-<version>.AppImage` 与 `matt-deck_<version>_amd64.deb` |

常用打包环境变量：

- `CSC_IDENTITY_AUTO_DISCOVERY=false`：跳过搜索本机代码签名证书（本机未签名打包推荐设置；macOS 配置本身已使用 ad-hoc `identity: '-'`）。
- `MATT_DECK_INCLUDE_SEED=1`：显式把本机 `deck.local.json` 复制为 `build/seed-deck.json` 随包分发，使首次安装能迁移你的项目清单。**默认关闭**（每次构建 `prepare-build.mjs` 都会清理旧种子），避免把个人项目路径打进公开产物。
- 在 Linux 上打 `.deb` 包需要安装 `libarchive-tools` 与 `rpm`（Debian/Ubuntu 执行 `sudo apt-get install -y libarchive-tools rpm`），并要求 `package.json` 有 `homepage`、`electron-builder.yml` 有 `linux.maintainer`（仓库内均已配置）。

打包前可先执行自检确认源码完整：

```bash
npm run check
npm test
```

---

## 4. 环境变量一览

| 环境变量 | 作用范围 | 说明 |
|---|---|---|
| `MATT_DECK_PORT` | 浏览器模式 | 回环监听端口（默认 `4317`）。 |
| `MATT_DECK_DEFAULT_PROJECTS` | 浏览器模式 | 仅在 `deck.local.json` 不存在时提供初始项目（JSON 数组或分隔路径列表）。 |
| `MATT_DECK_DATA_DIR` | 桌面版 | 覆盖本地数据目录（默认打包版用系统应用数据目录、开发版用 `.desktop-data/`）。 |
| `MATT_DECK_LEGACY_DECK` | 桌面版（仅首次） | 指定旧 `deck.local.json` 路径，仅在 `deck.json` 不存在时迁移一次。 |
| `MATT_DECK_SKILLS` | 两种形态 | 显式指定技能目录；未设置时按 应用内配置 → `~/.agents/skills` → `~/.claude/skills` → `~/.codex/skills` 顺序解析。 |
| `GITHUB_TOKEN` | 两种形态 | 可选 GitHub 令牌，用于提高查询 `mattpocock/skills` 上游状态时的 GitHub API 限额（只读网络请求）。 |
| `MATT_DECK_NO_OPEN` | 浏览器启动脚本 | 设为 `1` 时 `start-matt-deck.bat` 不自动打开浏览器（等价于 `--no-open`）。 |
| `MATT_DECK_INCLUDE_SEED` | `npm run dist` | 设为 `1` 才把 `deck.local.json` 作为 `build/seed-deck.json` 打入安装包，默认关闭。 |
| `ELECTRON_MIRROR` / `ELECTRON_BUILDER_BINARIES_MIRROR` | `npm ci` / `npm run dist` | 受限网络下下载 Electron 与打包二进制的镜像地址。 |

---

## 5. 网络访问与写入边界小结

- **零云账户、零遥测**：已登记项目的 Markdown 文件始终留在本机读取，不上传到任何服务器。
- **出站网络请求**：仅在检查官方 GitHub Releases 更新（以及用户确认下载校验安装包）、主动检查技能上游状态/差异（访问 GitHub 上 `mattpocock/skills`）以及 `npm`/打包工具下载依赖时发生。文档里的外部 `http(s)` 链接一律交给系统默认浏览器打开，应用窗口不跳转外链。
- **磁盘写入范围**：工作台在本地数据目录内维护自身配置与数据文件（`deck.json` / `deck.local.json`、窗口状态、桌面设置）及示例项目目录；浏览器模式对已登记项目严格只读。桌面版受信主窗口仅开放两类受限项目写入入口：其一是票据「人工验收写回」（受项目登记、当前待验收状态、原文内容指纹与真实路径白名单多重校验）；其二是声明式交互图层的项目内运行时状态（严格限定 `<项目物理真实根>/.matt-deck/overlays/<layerId>.deck-state.json`，禁止符号链接逃逸与借用 `allowedLinks`，示例项目只读，绝不修改图层定义、`.gitignore` 或 Agent 规范）。旧 `ticket-overlay.json` 不再自动激活或修改。
