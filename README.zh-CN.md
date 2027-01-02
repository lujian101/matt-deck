# Matt 工作台（Matt Deck）

[English README](README.md)

<p>
  <a href="https://github.com/mattpocock/skills">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="https://res.cloudinary.com/total-typescript/image/upload/v1777382277/skills-repo-dark_2x.png">
      <source media="(prefers-color-scheme: light)" srcset="https://res.cloudinary.com/total-typescript/image/upload/v1777382277/skill-repo-light_2x.png">
      <img alt="mattpocock/skills" src="https://res.cloudinary.com/total-typescript/image/upload/v1777382277/skill-repo-light_2x.png" width="220">
    </picture>
  </a>
</p>

> 面向 [mattpocock/skills](https://github.com/mattpocock/skills)（Matt Pocock 的 *Skills for Real Engineers*）打造的本地配套工作台（社区非官方项目）。

跨项目开发工作台：浏览本机已登记项目的规格、实施票、依赖图、探索地图、关键决策、通用语言表、知识与调研、交接文档和技能信息，并在桌面版登记人工验收结果。安装、升级、数据目录与源码部署的完整说明见 [安装与部署指南](docs/deployment.zh-CN.md)（英文见 [Deployment Guide](docs/deployment.md)）；产品演进路线见 [roadmap.md](roadmap.md)，工程与贡献约定见 [CONTRIBUTING.md](CONTRIBUTING.md)。

## 界面预览

以下截图均基于内置中文「示例项目」生成（界面支持 `中 / EN` 中英文切换与深浅主题切换）：

![Matt 工作台深色主题总览（内置中文示例项目）](docs/screenshots/overview-dark-zh.png)

![实施票依赖关系画布（中文示例项目依赖链与状态）](docs/screenshots/graph-canvas-zh.png)

![技能能力大地图（中文界面与上游同步状态）](docs/screenshots/capability-map-zh.png)

## 桌面版（日常使用）

从 [GitHub Releases](https://github.com/lujian101/matt-deck/releases) 下载对应平台的安装包（由 GitHub Actions 在推送 `v*` 标签时自动执行三端检查、测试与打包，并将产物附加到 GitHub Draft Release，维护者核对后发布）：

| 平台 | 安装包 | 说明 |
|---|---|---|
| Windows (x64) | `MattDeck.Setup.<版本>.exe`（NSIS 安装程序）与 `MattDeck-<版本>-win.zip` 免安装包 | 免安装包解压后直接运行其中的 `MattDeck.exe` |
| macOS (x64 / arm64) | `.dmg` 安装镜像与 `.zip` 压缩包（区分 `arm64` 与 Intel 版） | 分别提供 Intel（`x64`）与 Apple Silicon（`arm64`）构建，详见部署指南 |
| Linux (x64) | `.AppImage` 免安装可执行文件与 `.deb` 安装包 | AppImage 赋予可执行权限后直接运行 |

### 首次打开提示（未签名构建）

安装包暂未配置商业代码签名证书，首次打开可能出现系统安全提示：

- **Windows SmartScreen**：提示「Windows 已保护你的电脑」时点击「更多信息 → 仍要运行」；若下载的压缩包被锁定，右键文件 →「属性」→ 勾选「解除锁定」。
- **macOS Gatekeeper**：提示无法验证开发者时，右键应用选择「打开」并确认「打开」，或在「系统设置 → 隐私与安全性」中点击「仍要打开」；若提示应用已损坏，在终端执行 `xattr -dr com.apple.quarantine /Applications/MattDeck.app` 后重新打开。

桌面版不启动本地服务，也不监听网络端口。

- 登记数据保存在各平台本地数据目录的 `matt-deck/deck.json`（Windows `%APPDATA%`、macOS `~/Library/Application Support`、Linux `$XDG_CONFIG_HOME` 或 `~/.config`；原子写入，删除即重置）。
- 首次启动若无已登记项目，总览页会展示开箱引导并支持「一键加载示例项目」体验全套视图；如需从既有配置迁移，可通过 `MATT_DECK_LEGACY_DECK` 指定文件，或开发模式下直接读取仓库根 `deck.local.json`。
- 默认构建产物**不包含**本机 `deck.local.json` 快照（需显式设置 `MATT_DECK_INCLUDE_SEED=1` 才生成随包种子）。
- 窗口大小、位置、最大化状态、深浅主题与界面语言（`中 / EN` 双语，默认按系统区域自动探测并支持无刷新切换与双语内置示例项目）在重启后保留。
- 关闭窗口行为按平台默认：Windows 与 macOS 关闭后驻留系统托盘，Linux 默认关闭即退出并可在托盘菜单开启「关闭窗口时最小化到托盘」；托盘菜单可重新打开窗口、切换开机自启动（Linux 不提供）或退出。
- 侧栏底部显示当前版本号，托盘提示也带版本；版本号来源为 `package.json`。
- 文档中的 `http(s)` 外链交给系统默认浏览器打开，应用窗口不随之导航。
- 开发运行使用仓库内 `.desktop-data/`（已忽略），可用 `MATT_DECK_DATA_DIR` 指定其他目录。

构建与开发：

```bash
npm ci
npm run desktop       # 开发模式启动桌面窗口，public/ 改动会自动刷新窗口
npm run dist          # 为当前平台生成安装包到 release/（Windows NSIS + zip、macOS dmg + zip、Linux AppImage + deb；默认不含本机种子配置）
```

覆盖安装新版安装包不会改动本地数据目录中的 `deck.json` 与 `window-state.json`，已登记项目与窗口记忆完整保留。完整安装、升级、数据目录与环境变量说明见 [安装与部署指南](docs/deployment.zh-CN.md)。开发期热更新只覆盖 `public/` 渲染资源；`desktop/` 主进程、`routes.mjs`、`catalog.mjs` 等主进程依赖改动仍需重启 `npm run desktop`。

国内网络首次安装 Electron 或打包工具时，可设置镜像后再执行安装或打包：

```bash
ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/
ELECTRON_BUILDER_BINARIES_MIRROR=https://npmmirror.com/mirrors/electron-builder-binaries/
```

## 浏览器模式（开发调试、跨平台与手机窄屏）

```bash
git clone https://github.com/lujian101/matt-deck.git
cd matt-deck
npm ci
npm start          # 监听 http://127.0.0.1:4317（仅回环）
npm run check      # 语法检查
npm test           # Node 内置 node --test
```

Windows 幂等启动（未启动则后台静默拉起并等就绪，已启动则直接复用并打开默认浏览器）：

```bat
start-matt-deck.bat           # 启动/复用工作台并打开浏览器
start-matt-deck.bat --no-open # 仅确保后台服务已就绪，不打开浏览器
```

环境变量：
- `MATT_DECK_PORT`：修改监听端口（默认 `4317`）
- `MATT_DECK_SKILLS`：显式指定技能目录（未设置时按应用内配置 → 自动探测 `~/.agents/skills`、`~/.claude/skills`、`~/.codex/skills` 顺序解析）
- `GITHUB_TOKEN`：可选，用于提高「技能维护」页检查 `mattpocock/skills` 上游状态时的 GitHub API 限额
- `MATT_DECK_NO_OPEN=1`：跳过自动打开浏览器

## 使用

- 登记保存在本机数据目录（桌面版）或 `deck.local.json`（浏览器模式），可删除重置。
- 项目页签：探索地图（有 `map.md` 时）、票据列表、依赖图、收件箱与缺陷、通用语言表、知识与调研、项目文档目录树；全局另提供总览、关键决策、交接文档与技能能力大地图。宽屏下选中条目在右侧停靠面板呈现，中屏（881px–1200px）自动收紧三栏比例，窄屏下滑入全屏查看，项目内 Markdown 链接可直接跳转。
- 桌面版登记项目或切换技能目录时可调用系统目录选择框；浏览器模式保持手工输入路径。
- 项目主页将「项目设置」（跟踪目录、补充文档、允许的目录链接）与「管理登记」（项目名称、本机目录、移除登记）分开，弹窗均提供「取消」与保存按钮；规格和地图预览卡直接提供复制相对/全局路径、打开原文与打开所在目录按钮。
- 顶栏齿轮「全局设置」可维护「全局默认扫描目录」（相对目录列表）；新建或绑定工程时会预填到「跟踪目录」作为默认值，留空则走默认自动发现，不批量改写已登记项目。任务面板、进度文件与高级目录映射不做硬编码解析。
- 手机竖屏用左上角菜单展开项目目录；依赖图支持缩放、拖拽平移与链路高亮。
- 右上角切换深浅主题，选择会保留。
- 总览展开「可开工票据」，可勾选「仅看可自动验收」。待人工验收的票可在桌面详情登记验收结果，保存后重新计算下游可开工项。
- 声明式两级票据附加层：默认只呈现 Matt 原生票据状态，不预置「开发中」等交互标记。按需在用户级 `~/.matt-deck/overlays/` 或项目级 `<projectRoot>/.matt-deck/overlays/` 放入只读或交互图层 JSON 定义（同标识由项目级整层覆盖）；交互标记按项目独立保存在 `<projectRoot>/.matt-deck/overlays/<layerId>.deck-state.json`（建议在 `.gitignore` 中忽略 `*.deck-state.json`），支持单选/多选、可选备注与显式 `autoClearWhen` 自动清理，并提供可复制的工作区 Agent 离线操作手册及旧 `ticket-overlay.json` 显式预览/导出迁移入口。

## 写入边界

桌面版配置保存在本地数据目录，浏览器模式配置保存在 `deck.local.json`。已登记项目默认只读，浏览器模式不向项目写入任何文件。桌面版受信主窗口仅提供两类受限项目写入入口：其一是票据详情的人工验收登记（写回范围和状态约定见 [人工验收与依赖放行](docs/agents/issue-tracker.md#人工验收与依赖放行)）；其二是声明式交互图层的项目内运行时状态（仅限 `<projectRoot>/.matt-deck/overlays/<layerId>.deck-state.json`，禁止路径穿越与符号链接逃逸，不修改原票据、图层定义、`.gitignore` 或 Agent 规范，详见 `docs/adr/0003-scoped-overlay-state-writes.md`）。旧版 `ticket-overlay.json` 不再自动读取、激活或删除，仅保留供桌面端显式迁移预览与导出使用。
