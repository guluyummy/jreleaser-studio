<p align="center">
  <img src="src-tauri/icons/icon.png" width="96" height="96" alt="JReleaser Studio">
</p>

# JReleaser Studio

在 Mac 上开发，也能为 Windows 用户打包。JReleaser Studio 把代码上传、GitHub Actions 构建和 [JReleaser](https://jreleaser.org/) 发布放在同一个桌面应用里。你可以从源码生成一份 GitHub Release 草稿，也可以把已经做好的安装包直接交给本地引擎发布。

[![下载发行版](https://img.shields.io/github/v/release/guluyummy/jreleaser-studio?label=Release)](https://github.com/guluyummy/jreleaser-studio/releases) [![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](#-许可证)

| 你手上有什么？ | 从哪里开始 | 完成后会得到什么？ |
| --- | --- | --- |
| 一份项目源码 | [云端自动打包](#方式一--云端自动打包推荐) | 配套工作流为所选平台编译安装包，生成待审核的 Release 草稿 |
| 已经打好的 `.dmg`、`.exe` 或 `.zip` | [本地引擎发布](#方式二--本地引擎发布) | 先查看预演日志，确认后由本机执行正式发布 |
| 刚下载本项目的源码，想运行 Studio | [自己构建](#-快速开始自己构建) | 可调试的桌面应用或本机安装包 |

> **只想打一个平台？** 进入「发布流水线」，点击「云端双端打包」右侧的 **▾**，选择「仅打包 Windows」或「仅打包 macOS」。看到另一张平台卡片显示「已跳过」后，再点主按钮确认打包。

## ✨ 功能亮点

### 项目与版本管理

- **多项目切换**。从左上角添加、切换或移除最近项目。下次启动时，应用会尝试重新打开上次使用的目录。
- **自动读取项目信息**。打开项目根目录后，应用会读取已有的 `jreleaser.yml`，并尝试从 `.git/config`、`package.json` 和 `Cargo.toml` 补全仓库、项目名和版本号。
- **图形化 Git 历史**。在分支图上查看提交、合并、标签和当前 `HEAD`。选中提交即可查看文件变更，也可以先备份工作区，再回退到目标版本。
- **覆盖更新保留偏好**。最近项目、当前目录、语言和主题独立于安装包保存。界面支持中文、英文，以及跟随系统切换深浅色。

### 配置与凭据

- **表单和 YAML 双向编辑**。用表单填写发布信息，或编辑 YAML 后应用到表单。解析失败时保留当前表单。
- **常用字段快捷填写**。版本框旁可一键 `+0.0.1`，作者、版权和许可证等字段可填入默认值。离开输入框或保存时会提示缺失项。
- **系统凭据存储**。GitHub Token 保存到系统钥匙串或凭据管理器。可在「密钥管理」测试连接，检查令牌有效性和可识别的权限。

### 打包与发布

- **从空目录起步**。「上传代码」可以按需初始化 Git、补齐提交身份、创建或关联 GitHub 仓库。常规上传和同步都能在界面完成。
- **提交前检查文件**。默认排除常见安装包、ZIP 压缩包和至少 50 MiB 的大文件，可在确认框检查路径和调整选项。
- **远端更新后继续上传**。确认同步后，应用会备份本地改动、同步当前分支，并沿用原来的提交说明和上传选项重试。
- **按平台构建**。默认同时打包 macOS 和 Windows，也可只选一端。五个节点分别显示代码同步、工作流触发、两个平台的构建进度和草稿状态。
- **本地预演与发布**。将现有产物拖入配置页，使用内置引擎检查配置、查看实时日志。运行中的本地任务可以取消。

## 📦 下载安装

打开 [GitHub Releases](https://github.com/guluyummy/jreleaser-studio/releases)，选择版本并展开 **Assets**。如果该版本只构建了一个平台，请选择包含你所需安装包的版本。

| 系统 | 下载文件 | 安装方式 |
| --- | --- | --- |
| macOS · Apple Silicon（M 系列） | `.dmg` | 打开磁盘镜像，把 JReleaser Studio 拖入「应用程序」 |
| Windows | `.exe` 或 `.msi` | 任选一种安装程序，按提示完成安装 |

macOS 安装包采用本地临时签名，未经 Apple 公证。若系统阻止首次打开，请先核实下载来源，再到「系统设置 → 隐私与安全性」查看是否提供「仍要打开」选项。

安装版已包含本地 JReleaser 引擎。要使用代码上传、版本历史或标签推送，请先在本机安装 [Git](https://git-scm.com/downloads)。使用云端打包时，编译工具由目标仓库的 GitHub Actions 工作流准备。

## 📝 使用说明（首次发布必看）

### 先准备项目和密钥

1. 在「项目配置」打开源码根目录。以本仓库为例，GitHub 所有者填 `guluyummy`，仓库名填 `jreleaser-studio`。界面会显示 `guluyummy/jreleaser-studio`。仓库名一栏只填短名称。
2. 在「密钥管理」粘贴 [GitHub 个人访问令牌](https://github.com/settings/tokens)，点击「保存到系统钥匙串」，再点「测试连接」。
3. 核对项目标识和版本号。可以先点「填入常用默认值」，再把作者、版权、许可证、主页和文档链接改成项目自己的信息。编辑 YAML 后先点「应用并回填表单」。
4. 点击「保存配置到项目目录」。云端打包可以留空产物区。本地发布需要先添加安装包，等文件暂存完成后再保存。

> **发版前核对版本号。** 表单里的 `+0.0.1` 调整的是发布配置。Tauri 项目还要核对 `src-tauri/tauri.conf.json` 等构建配置中的应用版本，避免 Release 标题和安装包版本不一致。

**令牌需要哪些权限？** 使用细粒度令牌时，先让令牌能访问目标仓库，再根据实际操作授权。

| 操作 | 需要核对的权限 |
| --- | --- |
| 上传代码、推送标签、通过本地引擎发布 | Contents 读写 |
| 查看云端运行和任务进度 | Actions 读取 |
| 从应用触发单端打包 | Actions 读写 |
| 上传或修改 `.github/workflows/` 下的文件 | Workflows 写入及 Contents 写入 |
| 新建仓库 | 目标账号或组织允许建库，并授予令牌相应的仓库管理权限 |

经典令牌访问私有仓库通常需要 `repo`，提交工作流文件还需 `workflow`。组织可能另外要求审批或单点登录授权。连接测试通过后，某项操作仍可能因目标仓库的权限限制而失败。

### 方式一 · 云端自动打包（推荐）

打开「发布流水线」即进入云端视图。首次操作按 **上传代码 → 选择平台 → 确认打包 → 检查草稿** 的顺序完成。

#### 第一步 · 上传代码

在「环境状态」下方核对仓库、分支和目标版本，点击「上传代码」。暂时没定版本号也能先上传源码，开始打包前再补上。

| 当前情况 | 在界面里怎么做 |
| --- | --- |
| 还没有 GitHub 仓库 | 核对 `所有者/仓库名`，选择私有或公开，点击「新建并预览」。默认私有，应用会按需初始化本地 Git |
| GitHub 仓库已存在，本地未关联 | 核对目标后点「关联并预览」。已有仓库的可见性保持不变 |
| 本地 `origin` 指向另一个仓库 | 暂停上传，核对项目目录、所有者和仓库名，避免把代码发到错误的仓库 |
| 已关联正确的仓库 | 检查提交信息和排除清单，点击「提交并推送」 |
| 远端有新提交 | 点击「同步远端更新并继续上传」。遇到冲突时应用会停止，处理方法见常见问题第 3 条 |

新建或关联完成后，应用会再次显示上传预览。核对分支、提交摘要和排除清单，再点「提交并推送」。在这一步取消会保留已建仓库和 `origin` 关联。等待确认时如果切换了分支或产生新提交，请重新点「上传代码」获取预览。

**第一次提交需要姓名和邮箱。** 应用优先沿用有效的本地或全局 Git 身份。缺少信息时，会尝试读取 GitHub 登录名和已验证的公开主邮箱。主邮箱未公开时，会使用 GitHub 隐私邮箱。获取失败时，在页面填写提交者姓名和邮箱，点击「保存并继续上传」。补充的信息只写入当前仓库。离线时可先保存，推送需要联网。

> 提交记录会保留作者信息。若不希望私人邮箱出现在公开历史中，请使用 GitHub 提供的 `noreply` 地址。首次上传前也请检查项目里有没有密钥、私有配置或用户数据。

#### 上传代码时，哪些文件会进入 Git？

上传确认框把「本次排除」和「.gitignore 始终忽略的安装包和压缩包」分开列出。检查数量和相对路径后，可以独立调整以下两个默认勾选的选项。

| 选项 | 勾选后的行为 |
| --- | --- |
| 包含未跟踪的新文件 | 提交符合过滤条件、尚未跟踪且未被 Git 忽略的新文件 |
| 排除安装包、压缩包和大文件 | 跳过任意目录下的 `.dmg`、`.exe`、`.msi`、`.zip`，扩展名不区分大小写，同时跳过其他 **≥ 50 MiB** 的文件 |

取消排除后，Git 忽略规则仍然有效。已手动暂存的受排除文件会保留在暂存区，正常的文件删除记录仍可提交。过滤只影响本次自动提交，无法清除已有提交中的文件。

长期生成的安装包建议放进项目已忽略的输出目录。已被 Git 跟踪的文件还需要单独停止跟踪，处理方法见常见问题第 9 条。

#### 新项目还没有工作流？

如果环境检查提示缺少工作流，点击「一键生成 release.yml 模板」。应用不会覆盖已有的 `.github/workflows/release.yml`。检查生成内容后，**再点一次「上传代码」**，让 GitHub 能读取新文件。

- **Tauri 模板**使用 `npm ci` 和 `npm run tauri build`。如果项目需要其他包管理器、额外资源、签名步骤或不同的产物目录，请按项目调整。
- **通用模板**保留了平台选择和构建占位步骤。项目维护者需要补上实际编译命令、产物上传和草稿创建逻辑。占位步骤运行成功不代表已经生成安装包。

#### 第二步 · 选择打包平台

点击主按钮右侧的 **▾**。选择只会更新按钮和流水线卡片，点击主按钮并确认后才会启动构建。

| 下拉选项 | 主按钮 | 配套 Tauri 工作流的产物 |
| --- | --- | --- |
| 双端打包（macOS + Windows），默认 | 云端双端打包 | macOS 的 `.dmg`，Windows 的 `.exe` 和 `.msi` |
| 仅打包 Windows | 云端打包 (Windows) | `.exe` 和 `.msi`，macOS 卡片显示「已跳过」 |
| 仅打包 macOS | 云端打包 (macOS) | `.dmg`，Windows 卡片显示「已跳过」 |

**双端打包**会创建并推送版本标签。`0.6.1` 和 `v0.6.1` 都会得到 `v0.6.1`，请使用尚未占用的标签。两个平台可以并行编译。

**单端打包**从已推送的当前分支触发工作流，传入目标版本和所选平台，应用不会推送 Git 标签。未选中的任务会跳过，无需等待另一端的运行器。旧项目首次使用时，请先确认默认分支和当前分支都已包含支持单端打包的工作流，详见常见问题第 13 条。

#### 第三步 · 确认打包，查看流水线

核对确认框里的仓库、版本、提交摘要和工作流。双端模式还要检查标签，单端模式请检查分支和平台。**云端只会构建已提交并推送的代码。** 如果刚修改了项目配置，先保存并上传。

| 流水线节点 | 如何判断进度 |
| --- | --- |
| 代码同步 | 「待上传」时先检查工作区。「已同步」后仍会核对远端分支的提交 |
| 标签触发 / 分支触发 | 双端推送标签，单端请求 GitHub Actions 从当前分支运行 |
| macOS 打包 | 查看 macOS 编译进度。仅选 Windows 时卡片置灰 |
| Windows 打包 | 查看 Windows 编译进度。仅选 macOS 时卡片置灰 |
| 发布草稿 | 所选平台全部成功后，配套工作流校验对应附件并写入草稿 |

应用每 10 秒查询一次运行状态。如果约两分钟后仍找不到本次运行，自动刷新会暂停，你可以查看 Actions 或手动刷新。已经找到且正在排队的任务会继续刷新。点击「查看 Actions 日志」可检查排队情况和具体失败步骤。「停止刷新」只会停止本地轮询，仍可点击「手动刷新」。如需取消云端运行，请到 GitHub Actions 操作。

#### 第四步 · 检查并发布草稿

点击「在 GitHub 查看草稿」，核对版本、发布说明和安装包。建议下载附件实际安装一次，再在 GitHub 上发布。

分两次补齐平台安装包时，请使用相同版本和同一条 Git 提交。配套工作流只允许给目标提交完整 SHA 一致的草稿补包，同名附件可能被替换。旧草稿如果只记录了分支名、来源不明或提交不同，工作流会停止。请先核对并保留已有附件，必要时用新版本从同一提交重新打包。已公开的 Release 不会被覆盖。

### 方式二 · 本地引擎发布

已经有安装包时，可以直接使用本地引擎，跳过云端编译。

1. 在「项目配置」把 `.dmg`、`.exe` 或 `.zip` 拖入产物区。文件名带空格时，应用会创建暂存副本，例如 `JReleaser Studio.dmg` 会变成 `JReleaser-Studio.dmg`。原文件保留。等暂存完成后保存配置。
2. 进入「发布流水线」，点击「发布执行」右上角的「本地调试（高级）」。点击「检测内置引擎」，核对版本和仓库环境。
3. 点击「模拟预演 (Dry-Run)」，展开「流水线日志」检查配置、产物路径和诊断提示。可以先在本机预演，正式上传时需要联网。
4. 核对目标仓库、版本和附件，点击「正式发布」。如果需要准备仓库，先检查提示中的目标和可见性。**最终确认会实际执行发布。**
5. 点击「返回云端自动打包」即可回到默认视图。

本地流水线按「校验和 → 签名 → 发布 → 打包 → 公告」展示引擎进度。执行哪些阶段取决于项目配置。签名和公告的高级设置尚未接入图形界面。

### 切换项目与保存草稿

切换项目时，若表单有未保存的改动，可以保存、放弃或取消切换。若 YAML 草稿还未应用，请先应用并回填表单，或明确放弃草稿。重复选择当前项目会保留编辑。读取已有版本时，`-SNAPSHOT` 后缀会原样保留。

### 版本回退与覆盖更新

**回退项目代码**时，先在「版本历史」中选中提交，查看文件变更，再点「回退到此版本」。若工作区有改动，可以授权应用通过 Git stash 备份，包含未跟踪文件。请记下备份 SHA，方便之后找回改动。

- 默认的**安全回退**会将目标版本的文件树保存为一条新提交，保留原有历史。
- **硬重置**会移动当前分支指针，执行前需要二次确认。两种回退都只在本地执行。

**覆盖安装 Studio** 时，请保留系统应用配置目录。从 v0.3.0 起，`studio-state.json` 保存最近项目、当前目录、语言和主题，首次启动会尝试迁移可读取的旧设置。各项目的发布配置仍保存在自己的 `jreleaser.yml` 中。

## 🚀 快速开始（自己构建）

### 环境要求

开发 Studio 需要 Git、Node.js、npm、[Rust 工具链](https://rustup.rs/) 和 [Tauri 系统依赖](https://v2.tauri.app/start/prerequisites/)。建议使用 Node.js 24 或 22.18 及以上的 22.x 版本，以便直接运行 TypeScript 相关测试。

### 第一次跑起来

```bash
git clone https://github.com/guluyummy/jreleaser-studio.git
cd jreleaser-studio
npm ci
npm run download:jreleaser
npm run tauri dev
```

下载脚本会为当前平台准备独立引擎，放入 `src-tauri/resources/jreleaser/`。默认查询最新版本。要复现指定引擎版本，可运行 `npm run download:jreleaser -- --version=1.27.0`。

### 运行检查

在项目根目录执行以下命令。

```bash
node scripts/check-version.mjs
node --test
npm run build
cargo check --manifest-path src-tauri/Cargo.toml
cargo test --manifest-path src-tauri/Cargo.toml
cargo fmt --manifest-path src-tauri/Cargo.toml --all -- --check
cargo clippy --manifest-path src-tauri/Cargo.toml --locked --all-targets -- -D warnings
```

[质量检查](.github/workflows/quality.yml)会在向 `main` 推送或提交合并请求时自动运行。Studio 自身的发布工作流会对照目标版本、前后端清单、锁文件和 `jreleaser.yml`，并检查编译后的应用版本。侧栏版本从 `package.json` 读取。

### 打包

按当前系统选择一条命令。

```bash
# macOS
npm run tauri build -- --bundles app,dmg

# Windows
npm run tauri build -- --bundles nsis,msi
```

默认输出目录为 `src-tauri/target/release/bundle/`。显式指定 `--target` 时，产物位于 `src-tauri/target/<target>/release/bundle/`。

本仓库的[发布工作流](.github/workflows/release.yml)接受 `v*` 标签推送和手动触发。macOS 与 Windows 构建任务各有 30 分钟执行时限。macOS 任务面向 Apple Silicon，校验应用签名和 DMG 完整性，并额外生成 `.app.tar.gz`。Windows 任务收集 NSIS 和 MSI 安装包。工作流只为所选平台核对产物，最终写入 Release 草稿。

## ⚙️ 工作原理

```text
React 界面 · 项目配置 / 版本历史 / 密钥管理 / 发布流水线
    └── Tauri 命令 → Rust 后端
          ├── 项目配置 → 项目根目录的 jreleaser.yml
          ├── 凭据管理 → 系统钥匙串 / 凭据管理器
          ├── 代码上传 → 检查文件与身份 → 提交并推送当前分支
          ├── 云端打包 → 标签推送或分支触发 → GitHub Actions → Release 草稿
          └── 本地发布 → 内置 JReleaser → 预演日志或正式发布
```

**云端触发与追踪**。后端会检查工作区、当前分支、`origin`、已提交的工作流及远端提交，确认时再次核对提交 SHA。双端构建检查同名标签，通过标签推送触发。单端使用 `workflow_dispatch`，传入 `target`、`version`、唯一的 `request_id` 和确认时的 `expected_sha`。轮询时同时匹配事件、分支、提交、工作流路径和运行名称，区分同一提交上的多次构建。

**本地引擎与配置**。后端从开发目录或应用资源中定位 JReleaser，启动子进程并返回日志和退出状态。生成配置沿用 JReleaser 1.27.0 的字段约定，仓库名写入 `release.github.name`，校验和使用 `checksum.algorithms: [SHA-256]`，分发配置位于 `distributions.app`。GitHub 上传默认连接超时为 60 秒，读取超时为 300 秒。

**凭据存放**。应用使用服务标识 `com.jreleaser.desktop` 从系统凭据存储读写 GitHub Token。应用不会把令牌写入项目 YAML、`studio-state.json` 或 `.git/config`。Git 提交姓名和邮箱属于提交身份，与访问令牌分开管理。

## 🗂 项目结构

```text
src/
  App.tsx                       页面导航与项目会话挂载
  context/ProjectContext.ts     共享项目状态与操作接口
  hooks/useProjectSession.ts    项目切换、配置读写、草稿与产物状态
  pages/project/                配置表单、YAML 编辑和产物拖放
  pages/pipeline/               发布入口、本地仓库检查、引擎执行与日志
  pages/KeysPage.tsx            凭据管理
  i18n/                         中英文词典与语言设置
  components/ProjectSwitcher.tsx 最近项目菜单与目录选择
  components/CloudBuild.tsx     平台选择、构建状态和草稿链接
  components/cloud/             云端预检、上传和打包确认
  components/PipelineTrack.tsx  云端与本地共用的五节点流水线
  components/GitHistory.tsx     历史加载、刷新与回退执行
  components/history/           提交行、文件详情与回退确认
  components/SettingsModal.tsx  设置弹窗
  utils/cloudBuild.ts           云端操作、运行状态轮询与项目隔离
  utils/cloudStages.ts          Actions 任务与流水线节点映射
  utils/gitGraph.ts             Git 分支图布局
  utils/studioState.ts          设置迁移与顺序写入
  utils/errorTranslator.ts      引擎日志诊断与处理建议
src-tauri/src/
  runner.rs                     引擎定位、子进程和日志
  config_io.rs                  配置读写与项目信息扫描
  git_history.rs                Git 提交图与文件摘要
  git_history/rollback.rs       本地回退与备份
  studio_state.rs               应用设置文件读写
  vault.rs                      系统凭据存储
  github.rs                     GitHub Token 连接测试
  theme.rs                      跟随系统深浅色
  repo_setup.rs                 仓库准备、产物暂存与 GitHub API
  upload_code.rs                代码预览与上传流程
  upload_code/git.rs            文件过滤、暂存、提交和推送
  upload_code/identity.rs       当前仓库的提交身份补全
  upload_code/sync.rs           远端同步、备份与恢复
  cloud_build.rs                云端构建预检与触发入口
  cloud_build/git.rs            分支、提交、工作流检查与标签推送
  cloud_build/dispatch.rs       单端工作流检查与请求派发
  cloud_build/status.rs         Actions 运行匹配与任务状态查询
  cloud_build/template.rs       Tauri 和通用工作流模板
tests/                          前端逻辑与工作流回归测试
scripts/download-jreleaser.mjs  跨平台引擎下载脚本
scripts/process-app-icon.py     应用图标处理脚本
icons-source/vitro/             Vitro 图标源工程
.github/workflows/release.yml   Studio 自身的云端打包与草稿发布
```

## 🛠 技术栈

| 模块 | 使用的技术 |
| --- | --- |
| 桌面应用与系统集成 | [Tauri v2](https://v2.tauri.app/)、Rust |
| 用户界面 | React 19、TypeScript、Tailwind CSS 4、Vite |
| 版本管理与云端构建 | Git、GitHub Actions、GitHub Releases |
| 本地发布 | [JReleaser](https://jreleaser.org/) standalone 引擎，v0.6.1 本地安装包使用 1.27.0 |
| 图标 | [Vitro](https://github.com/jhao941/Vitro) 液态玻璃图标源工程 |

## ❓ 常见问题

**1. 提示 `repository doesn't have a remote named 'origin'`，怎么办？**

先核对项目目录、GitHub 所有者和仓库名，再点「上传代码」。远端已有仓库就选择「关联并预览」，还没建库就选择「新建并预览」。如果 `origin` 已经指向其他仓库，应用会停止操作，请先确认打开了正确的项目。

**2. 点「云端双端打包」后，提示检查 GitHub 上的标签和工作流状态，怎么办？**

先检查目标仓库的 Tags 和 Actions。网络中断时，远端可能已经收到了标签。如果已有对应运行，直接查看进度。若尚未推送，检查工作区是否有未提交内容、当前分支是否已上传、工作流是否已提交并支持 `v*` 标签。新版本请使用未占用的标签。

**3. 上传代码时提示远端有新提交，怎么保留本地改动？**

点击「同步远端更新并继续上传」。应用会先备份未提交改动，再拉取当前分支的更新，把本地提交接到远端提交之后，恢复改动并按原选项上传。发生冲突时会停止上传。如果提示备份尚未恢复，请记下备份标识，先核对工作区和冲突文件，避免重复操作或丢弃备份。

**4. 模拟预演通过，正式发布却报 `failed to upload ... Unexpected error`？**

先确认产物路径有效。带空格的文件如果暂存失败，点「重试暂存」，成功后重新保存配置。再检查远程默认分支是否已有提交、同版本草稿里是否已有附件。需要定位具体 HTTP 错误时，查看项目目录下 `out/jreleaser/trace.log` 的末尾。

**5. 校验阶段提示「配置缺少必填项」？**

核对项目标识、版权声明、作者、许可证、主页链接和文档链接，确认仓库名不含空格。编辑过 YAML 时，先应用到表单，再保存到项目目录。

**6. 预演或发布时报「未找到内置 JReleaser 可执行文件」？**

安装版请确认已完整安装应用，再重新打开。macOS 包内的引擎通常位于 `Contents/Resources/resources/jreleaser/`。开发版请运行 `npm run download:jreleaser`，确认 `src-tauri/resources/jreleaser/bin/` 下有当前平台的启动文件。

**7. Token 测试返回 401，或测试成功后操作仍返回 403？**

401 通常表示令牌过期、撤销或粘贴不完整。重新保存后点「测试连接」。403 请核对令牌能否访问目标仓库、组织授权是否生效，以及本次操作需要的权限。单端打包尤其要检查 Actions 写入权限。

**8. 上传安装包时报 `SocketTimeoutException` 或 `Read timed out`？**

先查看网络、代理和草稿里已有的附件，避免重复上传。生成的 GitHub 配置默认使用 `connectTimeout: 60` 和 `readTimeout: 300`，单位为秒。已有配置若自定义了超时值，请核对实际保存的 YAML。

**9. 上传完成后，代码同步为什么仍显示「待上传」？**

检查排除清单中是否还有本地改动。被过滤的文件仍保留在磁盘上，已经跟踪的文件即使后来加入 `.gitignore`，也可能继续影响工作区状态。要保留本地安装包并停止跟踪，可在 Git 客户端中将其从索引移除，把对应规则写入 `.gitignore`，再确认并提交这次删除记录。已有历史不会被清除。

**10. 显示「已同步」，为什么仍提示分支未推送？**

工作区干净只说明文件没有待提交改动。本地分支可能还有提交尚未推送。点击「上传代码」同步当前分支，若远端也有更新，再按提示同步并继续上传。

**11. Windows 已经成功，macOS 还在等待，为什么看不到草稿？**

双端打包需要两个任务都成功。打开 Actions 查看 macOS 任务是否已分配运行器。运行器容量不足时，延长编译超时无法缩短排队时间。如果只需要 Windows 安装包，下次启动前可以选择「仅打包 Windows」。

**12. 标签已推送，构建失败后如何重试？**

在 GitHub Actions 按标签和提交摘要找到原来的运行，选择重新运行失败的任务。若已经修改源码或工作流，请先上传改动，双端打包时使用新版本号。避免删除或覆盖已发布的标签。

**13. 旧项目能双端打包，为什么单端提示工作流不支持？**

旧工作流可能只监听标签，或者每次都启动两个平台。请维护者对照[配套工作流](.github/workflows/release.yml)更新默认分支和实际构建分支，保留项目自己的依赖安装、编译、签名和产物路径。

- 为 `workflow_dispatch` 添加 `target`、`version`、`request_id` 和可选字符串 `expected_sha`。应用会传入预览中的完整提交 SHA。`target` 可选 `all`、`windows`、`macos`，默认 `all`。
- 从新版模板同步 `run-name`、`sha_mismatch` 和独立的 `macos`、`windows` 任务条件。分支推进后，工作流会在编译前停止。应用按这些约定检查兼容性并匹配运行。自定义写法即使能在 GitHub 执行，也可能无法通过应用预检。
- 让草稿任务接受未选平台的 `skipped` 状态，同时要求所选平台成功，只校验对应的安装包。上传工作流后再重试。

**14. 单端打包后没看到新标签，如何确认任务已启动？**

单端模式直接从分支触发。点击「查看 Actions 日志」，按目标分支和提交摘要查找本次运行。配套工作流的运行名包含 `JRS`、平台和请求标识。如果请求时网络中断，请先确认是否已经排队，再决定是否重新触发。

**15. 只想把代码传到 GitHub，可以先不发布吗？**

可以。填好所有者、仓库名并配置令牌后，只点「上传代码」即可。配套工作流在推送 `v*` 标签或手动触发时才打包。如果目标仓库另有监听分支推送的工作流，上传代码也可能触发那些任务。

## 📄 许可证

MIT License。
