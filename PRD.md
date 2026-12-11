# JReleaser Studio 产品需求

## 产品目标

面向 macOS 与 Windows 的 JReleaser 桌面发布工具，以 Tauri v2、Rust、React、TypeScript 与 Tailwind CSS 构建。

## MVP 范围

- 选择或拖入产物目录，识别并展示待发布文件。
- 使用表单生成标准 `jreleaser.yml`，覆盖项目、发行版本与 GitHub 发布所需配置。
- GitHub Token 存入系统钥匙串或系统凭据管理器，运行时读取，禁止以明文写入 YAML、日志或仓库。
- 支持 Dry-run 验证与正式发布，明确显示执行状态与错误。
- 可视化流水线日志展示阶段、进度及执行输出，并隐藏敏感内容。

## 本轮交付（第 2 步）

- 内置 JReleaser standalone 运行时：通过可复现脚本 `scripts/download-jreleaser.sh` 按当前系统/架构拉取最新版资产，解压展平至 `src-tauri/resources/jreleaser/`（`bin/jreleaser` 可执行），并经 Tauri `bundle.resources` 打包；资源二进制不提交到仓库，由脚本按需生成。
- Rust 后端模块 `vault`：基于 keyring crate（apple-native / windows-native）读写系统钥匙串，提供 `save_secret` / `get_secret` / `delete_secret` 命令。面向前端仅返回脱敏值，完整 Token 仅供后端 runner 通过环境变量注入子进程，绝不写文件、YAML、日志或前端持久化存储。
- Rust 后端模块 `runner`：`check_engine` 调用内置引擎 `--version` 并返回版本字符串；`run_release(project_dir, dry_run)` 以项目目录为工作目录拉起 `full-release`（dry-run 时追加 `--dry-run`），子进程 stdout/stderr 逐行经 `jreleaser-log` 事件实时推送并识别阶段（checksum/sign/release/package/announce）。
- 前端最小联通：密钥管理页提供 GitHub Token 密码输入、保存/删除与脱敏状态显示（不使用任何持久化存储）；发布流水线页提供“检测内置引擎”按钮（加载中/版本号/错误反馈）与日志预留区域；项目配置页仍为占位。尚未提供正式发布按钮与复杂配置表单。

## 本轮不做

- 产物选择或拖入、配置生成复杂表单与实际写入 `jreleaser.yml`。
- 前端“正式发布 / Dry-run”操作按钮（后端 `run_release` 命令已就绪，待后续步骤接入界面）。
- Windows 真机验证（仅代码与脚本层兼容 `.exe`/`.bat` 路径、隐藏黑框与 UTF-8 环境变量）。

## 后续架构

后续在现有内置引擎与钥匙串基础上，补齐产物选择、复杂配置表单、正式发布操作界面与更细的流水线状态展示。macOS 与 Windows 分别验证资源打包、运行依赖、凭据存储及进程行为。

## 本轮验收

- `npx tsc --noEmit`、`npm run build` 通过；每次 Rust 修改后执行 `cargo check` 并通过。
- 尝试 `npm run tauri dev`，仅在确认真实窗口后认定桌面启动通过。
- 内置引擎 `--version` 可实际运行并返回真实版本（禁止手写假版本）。
- 钥匙串回环：临时凭据可保存、页面仅显示脱敏值、删除后状态消失；不得以用户真实 Token 试探。
- 三项中文导航可切换，布局适配窗口缩放，状态文案与实际功能一致。
