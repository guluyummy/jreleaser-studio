# JReleaser Studio 产品需求

## 产品目标

面向 macOS 与 Windows 的 JReleaser 桌面发布工具，以 Tauri v2、Rust、React、TypeScript 与 Tailwind CSS 构建。

## MVP 范围

- 选择或拖入产物目录，识别并展示待发布文件。
- 使用表单生成标准 `jreleaser.yml`，覆盖项目、发行版本与 GitHub 发布所需配置。
- GitHub Token 存入系统钥匙串或系统凭据管理器，运行时读取，禁止以明文写入 YAML、日志或仓库。
- 支持 Dry-run 验证与正式发布，明确显示执行状态与错误。
- 可视化流水线日志展示阶段、进度及执行输出，并隐藏敏感内容。

## 本轮交付（第 3 步）

- 文件对话框 + 文件读写：前端 `@tauri-apps/plugin-dialog` 选项目目录/产物文件，后端 `tauri-plugin-dialog` v2；`jreleaser.yml` 读写走后端命令 `read_project_config` / `write_project_config`（`src/config_io.rs`，固定文件名、目录钳制防穿越、大小上限、临时文件+重命名落盘），不开放通用 fs 权限。
- 项目配置页真实表单（替代占位）：项目目录（对话框选文件夹+只读展示，含「若目录已有 jreleaser.yml 则自动回填」）、name/version/description、GitHub owner/repo（YAML 字段 `release.github.name`，表单标签仍称 repo）、产物文件多选添加（显示文件名+相对路径，支持移除；不在项目目录内时警告并 best-effort 保存），另含可选填的引擎校验元数据（Java groupId、copyright、authors、license、links.homepage/documentation，留空省略）。用 js-yaml 实时生成 YAML，含 `checksum.algorithms: [SHA-256]` 顶层区块与 `distributions.app.artifacts[].path`（相对路径以 `/` 分隔），绝不写 Token；右上「可视化表单 / YAML 源码预览」可切换，预览为可编辑 textarea +「应用 YAML」回填（解析失败报错不覆盖表单）；「保存配置到项目目录」写 `<projectDir>/jreleaser.yml`，覆盖已有文件前端 `dialog ask` 二次确认。未选目录 / name·version·owner·repo 为空 / 无产物时保存禁用并行内中文校验。
- 发布流水线页升级：顶部横向 5 节点（校验和 checksum → 签名 sign → 发布 release → 打包 package → 公告 announce）由日志 `stage` 实时驱动（进行中/已完成/失败，颜色+图标+文字）；按钮「模拟预演 (Dry-Run)」主推 +「正式发布」危险样式（先二次确认，含 dry-run=false 说明）+ 保留「检测内置引擎」；调用已有 `run_release`，执行中禁用按钮；底部可折叠日志终端（执行时自动展开，保留阶段 chip + 自动滚动，失败保留现场）。项目目录经 App 层共享状态与配置页一致。新增 `src/utils/errorTranslator.ts` 把常见英文报错翻成中文诊断卡片（标题+解释+建议，去重、最多 3 条、可关闭）。
- 保留第 2 步：内置 JReleaser standalone 下载优先跨平台脚本 `node scripts/download-jreleaser.mjs`（CI 与 Windows 首选；`scripts/download-jreleaser.sh` 保留供本地 Unix）→ `src-tauri/resources/jreleaser/`，bundle.resources 打包，二进制不提交；第 5 步云端打包：`.github/workflows/release.yml` 在 push `v*` tag / 手动触发时打包 macOS(Apple Silicon) 与 Windows 安装包并上传同一 Draft release；`vault` keyring 钥匙串（`save_secret/get_secret/delete_secret`，前端仅脱敏值，完整 Token 仅后端经环境变量注入）；`runner` 的 `check_engine` / `run_release`（逐行 `jreleaser-log` 事件）；密钥页最小表单。

## 本轮不做

- 拖入（drag-drop）产物、产物自动扫描/构建检测、签名/公告等高级配置项、各包管理器分发配置。
- Windows 真机验证（仅代码与脚本层兼容 `.exe`/`.bat` 路径、隐藏黑框与 UTF-8 环境变量）。

## 已知引擎约束（实测 1.27.0）

- `release.github` 合法字段以引擎报错为准：含 `owner`、`name`、`overwrite` 等；`repo` 不是合法字段（写了会报 Unrecognized field），`checksum.enabled` 也不是合法字段（checksum 合法字段仅 algorithms/files/artifacts/individual/name），故生成的 YAML 只用已证实字段：`checksum: { algorithms: [SHA-256] }`、`release.github: { owner, name, overwrite: true }`。结构经真实引擎 `config` 解析零未知字段；极简四项（name/version/owner/repo）+产物可被解析，但引擎完整校验还要求 Java groupId/copyright/authors/license/homepage/documentation —— 已在表单「项目元数据」可选填（已用临时目录验通：补齐后 `full-release --dry-run` 成功）。分发 key 固定 `app`（与官方 init 默认一致），避免与产物命名冲突。

## 后续架构

后续在现有内置引擎与钥匙串基础上，补齐产物选择、复杂配置表单、正式发布操作界面与更细的流水线状态展示。macOS 与 Windows 分别验证资源打包、运行依赖、凭据存储及进程行为。

## 本轮验收

- `npx tsc --noEmit`、`npm run build`、`cargo check` 均通过。
- 用临时目录跑官方 `jreleaser config` / dry-run 校验生成 YAML 结构可被引擎解析（零未知字段；临时目录验后清理，不动任何真实仓库发布）。
- `npm run tauri dev` 窗口进程在跑（日志无编译错误）；GUI 按钮点测如未自动化则如实记录，靠引擎二进制实测 + 命令注册代码取证。
- 三项中文导航可切换，布局适配窗口缩放，状态文案与实际功能一致。
- 三页共享同一 projectDir（App 层共享状态，流水线按钮据此执行）。
