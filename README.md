# JReleaser Studio

> 一款用 Tauri 2 + React 构建的桌面端 GitHub 发布工作台。它把 JReleaser 的本地发布能力和 GitHub Actions 云端打包放在同一套界面里：日常维护项目、同步代码、生成 `jreleaser.yml`、发起双端构建、查看 Git 版本、回滚代码，都可以直接在应用里完成。

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

<!-- GitHub 网页端不能直接渲染仓库相对路径的 video 标签；在编辑本文件时，可把 assets/preview.mov 拖入编辑框替换下方链接。 -->
<video src="assets/preview.mov" data-autoplay="true" muted loop playsinline></video>

## 目录

- [功能总览](#功能总览)
- [两种发布方式](#两种发布方式)
- [快速开始](#快速开始)
- [使用指南](#使用指南)
- [Git 操作安全边界](#git-操作安全边界)
- [项目结构](#项目结构)
- [技术与安全](#技术与安全)
- [开发与验证](#开发与验证)
- [常见问题](#常见问题)
- [已发布版本的调试命令](#已发布版本的调试命令-workaround)
- [参与开发](#参与开发)
- [许可证](#许可证)

## 功能总览

| 页面或功能 | 能做什么 | 后端入口 |
|---|---|---|
| 项目配置 | 选择项目目录，扫描 Git、`package.json`、`Cargo.toml`，回填项目信息；用表单维护项目元数据，实时预览并同步 `jreleaser.yml` | `config_io.rs` |
| 产物管理 | 拖入或多选安装包；云端打包时可以不添加产物，本地发布时配置产物路径 | `project.ts`、`release.ts` |
| 历史版本 | SVG 分叉树展示提交、分支、合并、HEAD 和标签；点击提交查看变更文件 | `git_history.rs` |
| 安全回退 | 默认创建新提交完成回退，保留原历史；高危硬重置需二次确认；脏工作区可先自动 stash 备份 | `git_history/rollback.rs` |
| 密钥管理 | GitHub Token 通过系统钥匙串保存，支持保存与连接测试；完整 Token 不进入前端日志、配置或仓库 | `vault.rs`、`github.rs` |
| 云端发布 | 一键上传代码；打版本标签触发 GitHub Actions；轮询 macOS 与 Windows 构建状态；成功后跳转草稿 Release | `upload_code.rs`、`cloud_build/*` |
| 本地发布 | 使用内置 JReleaser 引擎执行预演或正式发布，实时查看五阶段日志并接收错误诊断 | `runner.rs` |
| GitHub 仓库准备 | 检测仓库存在性、默认分支和空仓库状态；缺少仓库时可按表单信息自动准备 | `repo_setup.rs` |
| 应用设置 | 最近项目、上次打开项目、语言和主题保存到本地 `studio-state.json`，覆盖安装后保留 | `studio_state.rs` |

完整界面包含六个主要入口：项目配置、历史版本、密钥管理、发布流水线、项目切换器和设置弹窗。其中，“发布流水线”页被拆成云端与本地两种模式，避免本地引擎状态干扰云端任务观察。

## 两种发布方式

### 方式一：云端自动打包（推荐）

适合正式发版、双端构建和多人复现。可以理解为两步：

```text
① 上传代码
   工作区体检 → 自动提交（含未跟踪文件）→ 推送 origin 同名分支

② 云端双端打包
   检查标签与远端分支 → 推送 vX.Y.Z 标签 → GitHub Actions 并行构建
   macOS 签名校验 → Windows 安装包收集 → 创建 Draft Release
```

界面细节：

- “发布流水线”顶部默认选中“云端自动打包”模式。
- “上传代码”先做只读预览，确认后提交并推送；默认包含未跟踪文件，被 `.gitignore` 忽略的文件不会被提交。
- 远端落后或本地与远端分叉时直接拦截，不自动合并、不自动变基。推送被拒绝时保留本地提交，不做 `reset`、`checkout` 或强制推送。
- “云端双端打包”先检查工作流、origin、分支、远端同步状态、本地与远端标签，然后再创建并推送标签。
- 标签已存在时，界面会提示递增版本号，避免覆盖同一个发布。
- 触发后每 10 秒刷新一次双端任务状态；支持手动刷新、停止轮询和跳转 Actions / Releases。构建结束、切换项目或组件卸载时会清理定时器，迟到响应会被丢弃。
- GitHub Actions 工作流只有在 macOS 与 Windows 两条构建线都成功后，才创建或更新同名 Draft Release。macOS 构建会校验 `.app`、DMG 镜像以及 DMG 内 `.app` 的签名完整性，失败会在上传前拦截。

云端工作流触发方式：

- 推送以 `v` 开头的标签，例如 `v0.5.0`，生成正式的 Draft Release。
- 在 GitHub Actions 手动运行 `Release`，生成临时开发标签 `v0.1.0-dev.<short-sha>` 的草稿版本，仅用于手动检查构建。

当前工作流可以在 [`.github/workflows/release.yml`](.github/workflows/release.yml) 查看。

### 方式二：本地引擎发布

适合本地调试、复现 JReleaser 问题或只发布本机产物。包含：

- 本地 Git 与 GitHub 仓库环境检测
- 一键准备 GitHub 仓库（仅在目标仓库不存在或需要初始化时显示可见性选项）
- 五阶段流水线：校验和 → 签名 → 发布 → 打包 → 公告
- Dry-Run 预演与正式发布；正式发布需要二次确认
- 实时日志、错误诊断卡片和执行取消
- 发布成功后直达 GitHub Releases

本地发布生成的 YAML 由 `js-yaml` 实时渲染，并通过受限的后端命令读写项目根目录下的 `jreleaser.yml`。GitHub 仓库名写入 `release.github.name`，校验和固定为 SHA-256，分发键固定为 `distributions.app`；GitHub 上传连接超时默认为 60 秒，读取超时为 300 秒。

## 下载安装

从 [GitHub Releases](https://github.com/guluyummy/jreleaser-studio/releases) 下载对应安装包后覆盖安装即可。项目状态保存在系统应用配置目录，正常覆盖更新后应保留项目列表、当前项目、语言和主题。

| 平台 | 安装包 | 说明 |
|---|---|---|
| macOS（Apple Silicon） | `.dmg`，或同名 `.app.tar.gz` | 应用通过 Ad-hoc 完整性签名校验，但没有 Apple Developer ID 签名与公证 |
| Windows（x64） | `.exe` / `.msi` | 云端构建生成安装包；Windows 侧当前未配置商业代码签名 |

### macOS 首次打开

macOS 安装包未做 Apple 公证。首次打开可能被 Gatekeeper 拦截，推荐先尝试在访达中右键 App 并选择“打开”。如果仍然无法打开，可以运行：

```bash
xattr -cr "/Applications/JReleaser Studio.app"
```

这会清除下载文件的隔离属性。该命令只解决本机隔离标记问题，不等同于 Apple 公证；正式分发仍需要 Developer ID 签名与公证。

## 快速开始

### 环境要求

- Node.js 18+（本项目在 Node 24 下开发验证；Node 的原生测试运行器要求 Node 22.18+ 或 24）
- Rust：通过 [rustup](https://rustup.rs) 安装
- Tauri v2 平台依赖：见 [Tauri 前置说明](https://v2.tauri.app/start/prerequisites/)
- GitHub Token：用于访问目标仓库与 Actions（见下方权限说明）
- 内置 JReleaser 引擎：通过下载脚本拉取到 `src-tauri/resources/jreleaser/`

### 本地运行

```bash
# 1. 安装前端依赖
npm ci

# 2. 下载内置 JReleaser 引擎（约 110 MB）
npm run download:jreleaser

# 3. 启动开发模式
npm run tauri dev
```

### 本机打包

```bash
# macOS 仅打应用与 DMG
npm run tauri build -- --bundles app,dmg

# 按开发机平台打默认安装包
npm run tauri build
```

产物位于 `src-tauri/target/release/bundle/`。本机包与云端包的用途不同：本机包适合验证本机代码，正式双端发版建议用标签触发 GitHub Actions。

## 使用指南

### 1. 准备项目与 GitHub 仓库

在“项目配置”中选择项目根目录。应用会扫描 `.git/config`、`package.json`、`Cargo.toml` 等信息，并回填空缺字段。已有 `origin` 时，应用会核对它是否与表单中的所有者/仓库一致；不一致时不会擅自覆盖。

如果目标仓库不存在，可以在“本地引擎发布”模式中执行自动准备。仓库已经就绪时，界面会隐藏“新建仓库可见性”。远端为空时，准备流程会使用独立临时仓库创建一个空根提交并推送，不读取或上传用户工作区文件，也不会伪造本地历史。

### 2. 配置密钥

在“密钥管理”粘贴 GitHub Personal Access Token 并保存到系统钥匙串，再使用“测试连接”验证权限。

建议权限遵循最小原则：

- 只上传已提交代码到自有仓库：至少需要目标仓库写权限。
- 触发 GitHub Actions：Token 还需要允许推送工作流或修改 Actions 相关配置，具体以仓库权限和 Token 类型为准。
- 触发云端双端打包：需要对目标仓库的标签推送与 Release 写入权限。

不要把 Token 写进 `jreleaser.yml`、`.git/config`、提交信息、日志或截图中。应用只把完整 Token 放在子进程的临时凭据通道中。

### 3. 填写项目配置

补齐项目名称、版本、描述、所有者、仓库、版权、作者、许可证、主页与文档链接等元数据，然后保存配置。

注意事项：

- GitHub 所有者与仓库名不能包含空格或路径分隔符。
- 项目版本在界面里通常填写不带 `v` 的版本，例如 `0.5.0`；云端触发器会自动生成 `v0.5.0` 标签。
- 表单未落盘的改动不会自动上传。云端前检查发现工作区不干净时会阻止打标签；请先保存配置并提交，或按提示先处理工作区。
- 产物区对云端打包可选；本地发布需要明确的产物路径。产物文件名不要包含空格，建议使用短横线或下划线命名。

### 4. 一键上传代码

在“发布流水线 → 云端自动打包”中点击“上传代码”：

1. 先预览当前分支、HEAD 和工作区状态。
2. 可选填写提交信息；留空时使用默认信息。
3. 可选择是否包含未跟踪新文件。关闭后仅提交已跟踪文件的改动。
4. 确认后自动提交并推送到 `origin` 同名分支。

上传前的体检包括：根目录是否为 Git 工作区、origin 是否与目标仓库匹配、当前分支是否分离、远端是否已经产生本地未同步的提交。任一检查失败都会停止，不会把“看起来能推”当作可以覆盖远端。

### 5. 一键云端双端打包

确认代码已经上传后，点击“云端双端打包”：

1. 后端先检查发布工作流、origin、分支、工作区、远端分支同步状态和标签冲突。
2. 确认框展示目标仓库、即将创建的标签 `vX.Y.Z`、当前提交短 Hash 和命中的工作流文件。
3. 确认后，以临时非交互凭据推送该标签，返回标签、HEAD SHA 和工作流路径。
4. 界面开始轮询 GitHub Actions。每 10 秒刷新一次 Job 状态，手动刷新和停止轮询均可用。
5. 构建成功后可前往 GitHub Releases 查看草稿；构建失败时可直达 Actions 日志。

停止轮询不会取消已经开始的远端构建。切换项目、离开组件或构建进入终态后，界面会自动清理定时器。

### 6. 本地引擎发布

如果需要用本机引擎验证配置或直接发布：

1. 切换到“本地引擎发布”模式。
2. 点击环境状态区的“重新检测”，确认本地 Git、origin 和远端仓库状态无误。
3. 先运行 Dry-Run，查看日志与诊断卡片。
4. 确认产物、配置和仓库无误后，再执行正式发布；正式发布会二次确认。
5. 长任务执行期间可以取消。取消只停止当前子进程，不会清理日志现场。

### 7. 查看与回退 Git 历史

“历史版本”页用 SVG 分叉树展示提交图谱，默认读取最近 100 条，并可点击提交查看变更文件摘要。回退前会检查当前分支、工作区、HEAD 和未完成操作：

- 默认安全回退：以目标提交的文件树创建一条新的回退提交，保留原历史。
- 如果工作区有改动，会提示用户处理或显式授权自动 `git stash -u` 备份；备份失败时不会继续破坏性操作。
- 高危硬重置只在明确二次确认后执行，而且只在本地执行，绝不自动强制推送远端。

## Git 操作安全边界

JReleaser Studio 对 Git 操作做了刻意的限制，避免 GUI 的便利变成数据风险：

- **Token 不落盘**：完整 Token 只存系统钥匙串，并通过临时子进程环境注入；不会写入 `.git/config` 明文、YAML 或应用状态文件。
- **不擅自改远端**：已有 `origin` 与表单不一致时停止；不自动改写 `origin` 地址，不自动合并或变基。
- **自动上传可拦截**：远端落后或分叉时停止上传；推送被拒绝时保留本地提交，不做 `reset --hard`、强制推送或自动冲突处理。
- **空仓库初始化隔离**：只有确认远端为空时，才从独立临时仓库推送一个空根提交；不触碰用户本地历史、工作区或暂存区。
- **云端打包防呆**：工作区不干净、确认后 HEAD 变化、标签已存在、远端未同步或工作流缺失时都不会创建标签。
- **回退先备份**：有未提交改动时必须明确选择备份；硬重置是单独确认的高危操作。

## 项目结构

```text
src/
  App.tsx                              四页、项目切换、发布流水线双模式
  components/
    CloudBuild.tsx                     云端上传代码与双端打包卡片
    cloud-build.css                    云端卡片样式（Notion 双色、深浅主题）
    GitHistory.tsx                     版本历史与回退确认
    git-history.css                    历史页样式
    SettingsModal.tsx                  设置弹窗
  utils/
    cloudBuild.ts                      云端轮询、项目隔离与状态会话
    errorTranslator.ts                 JReleaser 常见英文报错的双语诊断
    gitGraph.ts                        SVG 分叉图布局计算
    project.ts                         项目配置状态与 YAML 对象生成
    release.ts                         发布产物暂存与命名清洗
    studioState.ts                     应用设置迁移与顺序写入
  i18n/
    zh.ts / en.ts                      中英文词典
    index.tsx                          语言上下文与系统语言初始化
  hooks/useSystemTheme.ts              跟随系统深浅色主题
  main.tsx                              应用入口（挂载前初始化应用状态）
  styles.css                           全局样式与模式选择器

src-tauri/src/
  lib.rs                               Tauri 命令注册入口
  config_io.rs                         jreleaser.yml 受限读写与项目扫描
  runner.rs                            内置引擎定位、子进程、日志与取消
  vault.rs                             系统钥匙串 Token 存取
  github.rs                            GitHub Token 测活
  repo_setup.rs                        仓库准备、产物暂存与 GitHub API 客户端
  repo_setup/git.rs                    origin 检查与隔离推送基础能力
  repo_setup/setup.rs                  空仓库准备流程
  upload_code.rs                       上传代码命令
  upload_code/git.rs                   自动提交、同步体检与推送
  upload_code/tests.rs                 上传代码的临时仓库回归测试
  cloud_build.rs                       云端打包前体检与标签触发命令
  cloud_build/git.rs                   工作流、标签、远端同步与标签推送检查
  cloud_build/status.rs                GitHub Actions Run / Jobs 状态查询
  cloud_build/tests.rs                 云端打包 Git 行为测试
  cloud_build/status/tests.rs          Actions 状态解析测试
  git_history.rs                       Git 提交图、文件摘要和回退命令
  git_history/rollback.rs              安全回退、硬重置与备份逻辑
  git_history/tests.rs                 Git 历史与回退测试
  studio_state.rs                      studio-state.json 原子读写与旧数据保护
  theme.rs                             系统主题事件监听

scripts/
  download-jreleaser.mjs                   跨平台下载内置 JReleaser 引擎
  process-app-icon.py                      液态玻璃图标处理工具
.github/workflows/release.yml              标签触发的 macOS / Windows 云端打包
.prettierrc.json                           前端格式化配置
tests/
  cloudBuild.test.mjs                      云端会话、轮询与项目隔离测试
  gitGraph.test.mjs                        Git 图布局计算测试
  project.test.mjs                         项目配置与未保存草稿测试
  release.test.mjs                         产物暂存逻辑测试
  studioState.test.mjs                     应用状态迁移与写入测试
  uploadTimeout.test.mjs                   上传超时默认值与双语错误诊断测试
```

## 技术与安全

### 技术栈

- [Tauri v2](https://v2.tauri.app/)：桌面壳、Rust 后端、系统对话框、系统钥匙串和打开外部链接
- Rust：Git 操作、GitHub API、配置读写、状态持久化与构建状态查询
- React 19 + TypeScript：前端界面与状态管理
- Tailwind CSS 4 + 自定义主题变量：Notion 极简双色风格，支持深浅色
- 内置 JReleaser standalone 引擎：本地发布由它完成打包、签名、校验与 Release 上传等工作流阶段
- GitHub Actions：云端双平台构建、macOS 签名完整性复核、Draft Release 创建

### 凭据与权限模型

- GitHub Token 只持久化到系统钥匙串或凭据管理器，服务标识为 `com.jreleaser.desktop`。
- 前端通过 Tauri 命令读取脱敏状态；完整 Token 只在后端子进程调用时短暂存在。
- 项目配置只允许读写项目目录内的固定文件 `jreleaser.yml`，不开放通用文件系统访问。
- GitHub API 请求与 Git 推送不把 Token 写入 URL、命令行参数、仓库配置或日志。
- 仅在确认远端为空且用户触发准备流程时，才创建空根提交；不会从当前工作区自动取文件初始化新仓库。

### 状态持久化

以下应用级数据会保存在系统应用配置目录的 `studio-state.json`：

- 最近打开的项目列表
- 当前打开的项目目录
- 语言偏好
- 主题偏好

首次升级时会从旧版 WebView 存储中迁移可读取的数据；后续写入使用顺序保存、临时文件同步和原子替换。文件损坏或含未知字段时，应用会保护原文件，不会用默认值静默覆盖。

## 开发与验证

```bash
# 安装依赖
npm ci

# 下载内置引擎
npm run download:jreleaser

# 前端类型检查与生产构建
npm run build

# 前端单元测试（需要 Node 22.18+ 或 24）
node --test

# Rust 测试与编译检查（在 src-tauri 目录）
cargo test
cargo check

# 启动开发模式
npm run tauri dev
```

本仓库的常规验收命令如下：

```bash
cargo test       # src-tauri/ 下运行
cargo check      # src-tauri/ 下运行
node --test      # 项目根目录运行
npm run build    # 项目根目录运行
```

项目结构与模块边界以当前源码为准；如果README 与代码不一致，应优先以代码和测试为准并同步文档。

## 常见问题

### 1. `repository doesn't have a remote named 'origin'`

本地项目还没有配置 GitHub 远端。请先在项目目录确认仓库地址，然后在应用的“项目配置”页核对表单中的所有者与仓库名是否一致。只有在明确需要新建仓库时，才在发布流水线中执行自动准备。

### 2. 提示“操作未完成，请检查 GitHub 上的标签和工作流状态”

这通常表示云端打包前检查失败，常见原因包括：

- 目标标签 `vX.Y.Z` 已经存在（包括指着旧提交的失败标签）
- 工作区还有未提交改动，或确认期间 HEAD 已经变化
- 当前提交还没有推送到 `origin`
- 远端有本地没有的新提交，或本地与远端已经分叉
- `origin` 与表单中的所有者/仓库不一致
- 项目中缺少已提交的 GitHub Actions 工作流
- Token 缺失、过期或权限不足

处理方法：先查看界面中的具体错误提示；如果只是版本号已经被占用，请把项目版本递增到下一个版本，再重新触发，不要删除或强制移动已有标签。失败的云端构建可以保留在 GitHub Actions 中作为排查记录。

### 3. 标签已经存在，但我希望重新发布同一个版本

不建议删除或强制移动标签。这样会让同一个版本号对应两套不同内容，容易让已下载的用户和 Release 记录混淆。更稳妥的做法是递增版本号，例如从 `v0.5.0` 改为 `v0.5.1`，并重新同步所有版本文件后再触发。

### 4. 上传代码时提示远端有新提交

应用会先拦截，不会自动合并。处理顺序建议：

1. 在本地先拉取并处理远端提交，确认冲突解决并完成本地提交；
2. 回到应用重新执行“上传代码”预览；
3. 工作区干净且远端同步后，再点击云端双端打包。

### 5. 本地预演通过，但正式发布上传失败

优先检查：

- 产物文件名是否包含空格，建议改成无空格命名，例如 `JReleaser-Studio_0.5.0_aarch64.dmg`；
- 目标 GitHub 仓库是否存在，默认分支是否正常；
- 是否残留失败的空草稿 Release，可在 GitHub 仓库的 Releases 页面清理；
- Token 是否还有写权限、是否被撤销或过期。

更详细的 HTTP 错误码可以查看项目目录下 JReleaser 的 `trace.log`，但分享日志前请先遮蔽 Token、邮箱等敏感信息。

### 6. 校验阶段提示配置缺少必填项

请补齐“项目配置”页的项目标识、版权、作者、许可证、主页链接和文档链接，并点击保存。GitHub 仓库名不能包含空格；如果本地引擎校验仍不通过，可在“项目配置”中切换到 YAML 文本视图对照检查，但不要在 YAML 中写入 Token。

### 7. 找不到内置 JReleaser 可执行文件

- 开发模式：重新运行 `npm run download:jreleaser`，确认 `src-tauri/resources/jreleaser/bin/jreleaser` 存在。
- 打包版：引擎位于应用资源目录，后端兼容单层与双层资源布局；重新覆盖安装或重启 App 后再试。
- 物产物仍在本机本地构建：不要为了云端构建在本地保留临时产物路径；云端流程会在 GitHub Runner 上重新下载引擎并构建。

### 8. Token 检测返回 401

常见原因是 Token 已过期、粘贴时带入空格、填了错误的 Token 类型，或 Token 没有目标仓库权限。请在“密钥管理”中重新粘贴并保存，确认 Token 未过期且权限覆盖当前仓库。

### 9. GitHub API 提示限流或超时

云端状态轮询遇到限流时会停止自动刷新，请稍后手动刷新。本地发布生成的 YAML 默认包含：

```yaml
release:
  github:
    connectTimeout: 60
    readTimeout: 300
```

如果大安装包在弱网下仍然超时，先检查网络、代理或稍后重试；不要把连接超时改成无限期。

## 已发布版本的调试命令 (Workaround)

早期发布的 macOS 安装包可能需要先清除隔离属性才能打开。安装并把应用放到 `/Applications` 后，可以运行：

```bash
xattr -cr "/Applications/JReleaser Studio.app"
```

该命令只移除本机下载隔离标记，不替代 Apple Developer ID 签名与公证。后续工作流生成的 Draft Release 也已经加入签名完整性校验，但仍需要正式分发签名时再通过完整公证流程处理。

## 贡献指南

欢迎贡献代码、测试和文档。建议遵循以下约定：

1. 先阅读根目录的 `CLAUDE.md`，确认项目规则与技术栈约束。
2. 只修改当前任务涉及的文件；不要顺带重构无关模块。
3. 不要让 Token、密钥或本机绝对路径进入代码、日志、测试夹具和文档。
4. Rust 改动运行 `cargo test`、`cargo check`；前端改动运行 `node --test`、`npm run build`。
5. 涉及 Git 行为时，使用临时仓库和裸仓库测试，禁止对用户真实仓库做破坏性验证。
6. 提交信息建议说明变更范围，例如 `feat(release): ...`、`fix(cloud): ...` 或 `docs: ...`。

## 许可证

MIT License，见 [LICENSE](LICENSE)。
