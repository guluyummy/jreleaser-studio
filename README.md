<p align="center">
  <img src="src-tauri/icons/icon.png" width="96" height="96" alt="JReleaser Studio">
</p>

# JReleaser Studio

> 从选项目、填配置到打包发布，把 Git、GitHub Actions 和 [JReleaser](https://jreleaser.org/) 的常用操作放进一个桌面应用。第一次发版，也可以跟着界面一步步完成。

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](#-许可证) [![下载发行版](https://img.shields.io/github/v/release/guluyummy/jreleaser-studio?label=Release)](https://github.com/guluyummy/jreleaser-studio/releases)

**v0.6.1 更新** · 上传代码前可以查看排除清单，默认跳过安装包、压缩包和至少 50 MiB 的大文件。

## ✨ 功能亮点

想在 Mac 上为 macOS 和 Windows 用户同时打包？打开「发布流水线 → 云端自动打包」，用四步准备一份 GitHub Release 草稿。

1. **选项目** —— 选择本地目录后，尝试从 `.git/config`、`package.json` 和 `Cargo.toml` 读取仓库、项目名和版本号。
2. **填配置** —— 可视化表单生成 `jreleaser.yml`，也可以直接编辑 YAML，再应用到表单。
3. **上传代码** —— 检查提交说明和排除清单，确认后将改动提交并推送到 `origin`。
4. **云端打包** —— 默认同时构建 macOS 和 Windows 安装包。也可以从打包按钮右侧的下拉菜单只选一个平台。

手上已经有安装包？点击「发布执行」右侧的「本地调试（高级）」，拖入产物并保存配置，先跑一次 Dry-Run 预演，查看日志后再决定是否正式发布。

### 项目与版本管理

- **多项目切换器**：左上角即可切换、添加、移除本地项目，自动记住上次打开的目录
- **图形化 Git 版本历史**：在分叉树上查看分支、合并、HEAD 和标签，点击提交查看文件变更。默认安全回退会新增一条提交，保留原历史。高危硬重置需要二次确认。工作区有改动时，可勾选自动备份到 Git stash，包含未跟踪文件。回退仅在本地执行。
- **覆盖更新保留配置**：从 v0.3.0 起，项目列表、上次打开的目录、语言和主题保存在系统应用配置目录的 `studio-state.json` 中。首次启动会自动迁移可读取的旧设置。正常覆盖安装时请保留该目录。

### 配置与凭据

- **版本号快捷递增**：版本框旁一键 `+0.0.1`
- **一键填充默认元数据**：版权、许可证等常用字段自动补齐，减少手敲
- **友好的校验提示**：刚打开不满屏红字，点保存或离开输入框后才提醒漏填
- **Token 安全测活**：保存到系统钥匙串后可测试连接，检查令牌有效性和可识别的仓库权限

### 打包与发布

- **双模式发布流水线**：云端自动打包（上传代码 → 选择平台 → 打包）与本地引擎发布（Dry-Run / 正式发布）分开展示
- **空白项目起步**：上传代码时创建公开或私有仓库，或关联已有仓库，缺少工作流时可生成 `release.yml` 模板
- **一键上传代码**：自动提交工作区改动并推送到 origin，远端有新提交时可在界面点击「同步远端更新并继续上传」
- **按平台打包**：五个节点展示代码同步、工作流触发、macOS 打包、Windows 打包和发布草稿的状态，失败时可直达 Actions 日志
- **产物拖拽**：直接把 `.dmg` / `.exe` / `.zip` 拖进产物区即可添加（云端打包可留空）
- **可取消长任务**：本地引擎运行时可以取消。云端可以停止刷新，取消任务需前往 GitHub Actions
- **中英双语、跟随系统深浅色**：首次启动按系统语言自动选择，切换即时生效

## 📦 下载安装

前往 [GitHub Releases](https://github.com/guluyummy/jreleaser-studio/releases)，展开所选版本的 **Assets**，按平台下载安装包。

| 平台 | 文件 | 安装方法 |
| --- | --- | --- |
| macOS · Apple Silicon（M 系列） | `.dmg` | 打开镜像，将 JReleaser Studio 拖入「应用程序」 |
| Windows | `.exe` 或 `.msi` | 任选一种安装程序，按提示完成安装 |

macOS 版本使用临时签名，未经 Apple 公证。如果系统阻止首次打开，请先确认安装包来自本仓库，再到「系统设置 → 隐私与安全性」查看是否提供「仍要打开」选项。

使用代码上传、标签推送和版本历史前，请在本机安装 [Git](https://git-scm.com/downloads)。安装版已包含本地发布引擎。

首次上传时，应用会沿用当前仓库和全局 Git 配置。若提交身份不完整，应用会尝试从 GitHub 补齐登录名和已验证的公开主邮箱。主邮箱设为私密时使用 GitHub 隐私地址。若获取失败，请在上传页面填写昵称和邮箱，点击「保存并继续上传」。补充的信息只写入当前仓库，提交记录中会包含提交者身份。离线时可先保存身份，联网后才能完成推送。

## 📝 使用说明（首次发布必看）

### 先准备项目和密钥

1. **选择项目目录** —— 在「项目配置」打开项目根目录，核对项目名、版本号、GitHub 所有者和仓库名。仓库名只填名称，例如 `jreleaser-studio`，不要填完整网址或带空格的应用显示名。
2. **配置 GitHub Token** —— 在「密钥管理」粘贴 [个人访问令牌](https://github.com/settings/tokens)，点击「保存到系统钥匙串」，再点「测试连接」。如果使用经典令牌，私有仓库通常需要 `repo`，提交工作流文件还需 `workflow`。使用细粒度令牌时，选择目标仓库，按需授予内容写入、Actions 读取和工作流写入权限。创建仓库还需要相应的建库权限。
3. **填写项目配置** —— 点击「填入常用默认值」，把作者、版权、许可证、主页和文档链接改成自己的信息。编辑 YAML 后，先点「应用并回填表单」，再点「保存配置到项目目录」。
4. **添加产物（可选）** —— 云端打包可以留空。本地发布时，把已有安装包拖进产物区。应用会为含空格的文件名创建暂存副本，例如 `JReleaser Studio.dmg` 会变成 `JReleaser-Studio.dmg`，原文件保留。请在暂存完成后保存配置。

### 方式一 · 云端自动打包（推荐）

在「发布流水线 → 云端自动打包」核对仓库、分支和目标版本。双端打包时，`0.6.1` 和 `v0.6.1` 都对应标签 `v0.6.1`，请使用项目尚未发布的版本号。

#### 新项目还没有仓库或工作流？

- **没有远程仓库**时，填好 GitHub 所有者和仓库名，保存访问令牌后直接点「上传代码」。核对目标仓库、可见性和上传选项，确认后应用会按需初始化 Git、创建仓库、关联 `origin` 并上传。云端新建仓库默认私有。
- **已有远程仓库但缺少 `origin`** 时，可以直接关联现有仓库。若 `origin` 指向其他仓库，请先核对目标。
- **缺少工作流**时，点击「一键生成 release.yml 模板」。应用不会覆盖已有的 `.github/workflows/release.yml`。检查生成内容并上传代码后，再推送标签。

Tauri 模板按 npm 项目编写，使用 `npm ci` 和 `npm run tauri build`。如果项目使用其他包管理器、构建目录或额外资源，请先调整模板。**通用模板只包含占位步骤**，需要自行补齐构建、产物上传和草稿创建逻辑。已有工作流也应确认支持 `v*` 标签推送，实际构建与发布行为由目标仓库的工作流决定。

#### 选择打包平台

点击主按钮右侧的 ▾ 选择平台，核对流水线卡片后再点主按钮。切换选项不会启动编译。

| 选项 | 触发方式 | 配套 Tauri 工作流生成的安装包 |
| --- | --- | --- |
| 双端打包（默认） | 推送版本标签 | macOS 的 DMG 和 Windows 的 EXE、MSI |
| 仅打包 Windows | 在已推送的当前分支上触发 `workflow_dispatch`，目标为 `windows` | EXE、MSI |
| 仅打包 macOS | 在已推送的当前分支上触发 `workflow_dispatch`，目标为 `macos` | DMG |

单端打包时，应用会把目标版本传给工作流，不会推送版本标签。使用细粒度令牌时，请授予目标仓库 **Actions 读写权限**。GitHub 要求手动触发的工作流存在于默认分支。旧项目请先对照[配套发布工作流](.github/workflows/release.yml)更新默认分支和当前构建分支，保留项目专用的构建命令。请同步迁移 `target`、`version`、`request_id` 输入、`run-name`、平台条件及草稿产物校验，便于应用识别本次运行。

#### 上传、打包、检查草稿

| 阶段 | 你需要做什么 |
| --- | --- |
| 代码同步 | 有本地改动时，点「上传代码」，检查提交信息和排除清单，确认后提交并推送到 `origin` 的同名分支 |
| 触发工作流 | 选择平台并点击主按钮，核对仓库、版本、提交摘要和工作流后确认 |
| macOS / Windows 打包 | 双端任务可并行执行。单端模式下，另一张平台卡片会置灰并显示「已跳过」。点「查看 Actions 日志」可查看排队情况和各步骤输出 |
| 发布草稿 | 构建成功后点「在 GitHub 查看草稿」，核对版本、发布说明和附件，确认无误后在 GitHub 发布 |

构建期间，应用每 10 秒查询一次状态。**「停止刷新」只停止本地轮询**，云端任务会继续执行。需要取消构建时，请到 GitHub Actions 操作。

#### 上传代码时，哪些文件会进入 Git？

从 **v0.6.1** 起，上传确认框会列出本次排除的文件，以及 Git 已忽略的安装包和压缩包。你可以在提交前检查文件数量和相对路径。

| 默认选项 | 效果 |
| --- | --- |
| 勾选「包含未跟踪的新文件」 | 将尚未跟踪、未被忽略且符合过滤条件的新文件一起提交 |
| 勾选「排除安装包和大文件」 | 跳过任意目录下的 `.dmg`、`.exe`、`.msi`、`.zip`，扩展名不区分大小写，同时跳过其他 **≥ 50 MiB** 的文件 |

两项可以独立调整。关闭产物过滤后，Git 的忽略规则仍然生效。已手动暂存的受排除文件会留在原暂存区，正常的文件删除记录仍可提交。

**排除只影响本次自动提交。** 如果安装包已进入历史提交，过滤不会清除历史。若要在本地保留文件并停止跟踪，请先把匹配规则加入项目的 `.gitignore`，再执行 `git rm --cached -- "安装包文件名.dmg"`，检查并提交删除记录。

云端打标签前仍会检查工作区。若排除的文件让 Git 继续显示未提交改动，请用 `git status --short` 核对原因。长期生成的安装包建议放入项目已忽略的输出目录。

### 方式二 · 本地引擎发布

如果你已经有了安装包，可以跳过上面的云端步骤。

1. 在「项目配置」检查产物路径。文件名含空格时，应用会尝试复制到暂存目录，并把副本文件名中的空格替换成 `-`。确认暂存成功后保存配置。
2. 在「发布执行」右侧点击「本地调试（高级）」进入本地引擎发布，点击「检测内置引擎」，核对版本和仓库环境。
3. 点击「模拟预演 (Dry-Run)」，展开「流水线日志」检查配置、产物和诊断提示。
4. 确认目标仓库、版本和附件后，点击「正式发布」并再次确认。该操作会实际执行发布。

> 本地流水线按「校验和 → 签名 → 发布 → 打包 → 公告」展示引擎进度。实际执行的阶段取决于项目配置。签名和公告的高级配置尚未接入图形界面。

### 版本回退与覆盖更新

在「版本历史」中选中提交，先查看文件变更，再点「回退到此版本」。默认的安全回退会把目标文件树保存为一条新提交。工作区有改动时，先授权使用 Git stash 备份，包括未跟踪文件。请记下备份 SHA，方便之后恢复。硬重置会移动当前分支指针，执行前需要二次确认。两种回退都只在本地执行。

覆盖安装时请保留系统应用配置目录。`studio-state.json` 保存最近项目、当前目录、语言和主题，项目发布配置仍保存在各自目录的 `jreleaser.yml` 中。

## 🚀 快速开始（自己构建）

### 环境要求

项目使用 Tauri v2、Rust、React 19、TypeScript 和 Tailwind CSS 4。建议使用 Node.js 24 或 22.18 以上的 22.x 版本，以便直接运行测试。请先安装 [Rust 工具链](https://rustup.rs/) 和 [Tauri 系统依赖](https://v2.tauri.app/start/prerequisites/)。

### 第一次跑起来

```bash
git clone https://github.com/guluyummy/jreleaser-studio.git
cd jreleaser-studio
npm ci
npm run download:jreleaser
npm run tauri dev
```

下载脚本会为当前平台准备独立引擎，放在 `src-tauri/resources/jreleaser/`。默认下载最新版本，需要复现指定版本时可运行 `npm run download:jreleaser -- --version=1.27.0`。

### 运行检查

在项目根目录执行前端测试、生产构建和 Rust 检查。

```bash
node --test
npm run build
cd src-tauri
cargo check
cargo test
```

### 打包

回到项目根目录，按当前操作系统选择打包命令。

```bash
# macOS
npm run tauri build -- --bundles app,dmg

# Windows
npm run tauri build -- --bundles nsis,msi
```

默认输出目录为 `src-tauri/target/release/bundle/`。显式指定 `--target` 时，产物位于 `src-tauri/target/<target>/release/bundle/`。

本仓库的 [发布工作流](.github/workflows/release.yml) 仅由 `v*` 标签推送或手动运行触发。macOS 和 Windows 构建任务各有 30 分钟执行时限，macOS 产物上传前会校验应用签名和磁盘镜像。所选平台全部成功后，工作流将安装包汇入同一份 GitHub Release 草稿。

## ⚙️ 工作原理

```text
React 界面 · 项目切换 / 表单与 YAML / 版本历史 / 双模式流水线
    │
    └── Tauri 命令 → Rust 后端
          ├── 项目配置 → 项目根目录的 jreleaser.yml
          ├── 凭据管理 → 系统钥匙串 / 凭据管理器
          ├── 云端打包 → 标签推送或手动触发 → GitHub Actions → Release 草稿
          └── 本地发布 → 内置 JReleaser → 预演日志或正式发布
```

- **云端路径**：点击「云端双端打包」后，后端检查当前分支、工作区、`origin`、已提交的工作流和同名标签。确认时再次核对提交 SHA，然后推送标签。GitHub 根据该提交中的工作流构建，未保存的表单内容不会随标签上传。
- **本地路径**：后端查找开发目录或应用包内的独立引擎，启动子进程，将日志和退出状态返回界面。常见错误会附带中文诊断和处理建议。

- 界面生成的 `jreleaser.yml` 符合 JReleaser 1.27.0 规范：GitHub 仓库名写入 `release.github.name`，校验和为 `checksum.algorithms: [SHA-256]`，分发固定为 `distributions.app`。GitHub 上传默认写入 `connectTimeout: 60` 和 `readTimeout: 300`，避免大安装包上传超时。
- GitHub Token 只持久化到系统钥匙串或凭据管理器（服务标识 `com.jreleaser.desktop`），不会写入项目 YAML 或 `studio-state.json`。云端打包同样只从钥匙串读 Token 打标签，不写进 `.git/config`。

## 🗂 项目结构

```
src/                            前端（React + TypeScript + Tailwind）
  App.tsx                       四页 + 侧栏 + 项目切换器，流水线含云端/本地双模式
  i18n/                         自研双语词典（zh.ts / en.ts，按系统语言默认）
  components/GitHistory.tsx     版本历史、文件摘要与回退确认
  components/CloudBuild.tsx     仓库准备、上传确认、排除清单与云端构建
  components/PipelineTrack.tsx  云端与本地共用的五节点流水线
  utils/cloudStages.ts          GitHub Actions 任务与节点状态映射
  utils/gitGraph.ts             SVG 分叉图布局
  utils/studioState.ts          设置迁移与顺序写入
  utils/cloudBuild.ts           云端轮询与项目隔离
  components/SettingsModal.tsx  设置弹窗
  utils/errorTranslator.ts      引擎报错的人话翻译
src-tauri/src/                  Rust 后端
  runner.rs                     引擎定位（开发/打包双兼容）、子进程与流水线日志
  config_io.rs                  配置读写 + 项目信息扫描（.git / package.json / Cargo.toml）
  git_history.rs                Git 提交图与文件摘要，回退逻辑见 git_history/rollback.rs
  studio_state.rs               应用设置文件读写
  vault.rs                      系统钥匙串 / 凭据管理器存取 Token
  github.rs                     Token 测活（`GET /user`）
  theme.rs                      跟随系统深浅色
  repo_setup.rs                 仓库准备、产物暂存与 GitHub API
  upload_code.rs                一键上传代码及文件预览
  upload_code/git.rs            文件过滤、暂存、自动提交和推送
  cloud_build.rs                云端平台选择、触发与状态查询
  cloud_build/template.rs       Tauri 和通用工作流模板
  cloud_build/status.rs         查询 GitHub Actions 运行与任务状态
tests/                          前端逻辑和工作流回归测试
scripts/
  download-jreleaser.mjs        跨平台下载引擎（Node 实现）
  process-app-icon.py           液态玻璃图标处理管线
icons-source/vitro/             Vitro 液态玻璃图标源工程（可复现）
.github/workflows/release.yml   推 v* 标签自动双平台云端打包
```

## 🛠 技术栈

- [Tauri v2](https://v2.tauri.app/) + Rust + React 19 + TypeScript + Tailwind CSS 4
- 内置 [JReleaser](https://jreleaser.org/) standalone 引擎（v0.6.1 本地包使用 1.27.0）
- 图标由 [Vitro](https://github.com/jhao941/Vitro) 设计液态玻璃效果后导出

## ❓ 常见问题

**1. 报错 `repository doesn't have a remote named 'origin'`？**

请核对项目目录、GitHub 所有者和仓库名，再点「上传代码」。已有远程仓库时确认关联，尚未建库时确认创建。如果 `origin` 已指向其他仓库，应用会停止上传，请重新核对项目和目标仓库。

**2. 点「云端双端打包」提示「操作未完成，请检查 GitHub 上的标签和工作流状态」？**

常见原因：目标标签已经存在、工作区不干净、当前分支还没推送、远端有新提交，或本地还没提交到 `origin`。先把代码同步再试；标签已存在就递增版本号，不要删标签重打。

**3. 上传代码时提示远端有新提交？**

点击提示下方的「同步远端更新并继续上传」。应用会先备份未提交改动，拉取当前分支的更新，将本地提交接在远端提交之后，再恢复改动并按原选项上传。发生冲突时会停止上传，请按界面提示检查冲突或备份。

**4. 模拟预演通过，但正式发布报 `failed to upload ... Unexpected error`？**

最常见的原因有三个：
- **产物未暂存成功**：检查含空格的文件名是否已生成无空格副本。可点击「重试暂存」，成功后重新保存配置。
- **GitHub 仓库为空**：确认准备操作已在远程默认分支创建初始提交。
- **残留草稿 Release**：到 GitHub Releases 检查同版本草稿和已有附件，确认是否需要补传，避免误删有效产物。
更详细的 HTTP 错误码可在项目目录的 `out/jreleaser/trace.log` 末尾查看。

**5. 校验阶段提示「配置缺少必填项」？**

请确认「项目配置」里的 **项目标识、版权声明、作者、许可证、主页链接、文档链接** 均已填写并点击过保存，且 GitHub 仓库名中不含空格。

**6. 点预演/发布报「未找到内置 JReleaser 可执行文件」？**

开发模式下先运行 `npm run download:jreleaser` 确认 `src-tauri/resources/jreleaser/bin/jreleaser` 存在；打包版内引擎实际落点为 `Contents/Resources/resources/jreleaser/`，后端已兼容单/双层布局查找，重启 App 再试。

**7. Token 检测返回 401？**

请检查个人访问令牌是否过期、被撤销或粘贴不完整，确认没有误填 SSH 密钥。重新保存后点「测试连接」。若返回 403，请核对仓库授权、组织策略和工作流权限。

**8. 上传安装包报 `SocketTimeoutException` / `Read timed out`？**

大安装包在弱网下容易触发。先检查网络和代理设置，确认已有附件的上传状态后再重试。应用默认已把连接超时拉到 60 秒、读取超时拉到 300 秒。

**9. 为什么上传完成后，代码同步仍显示「待上传」？**

过滤掉的文件仍在本地。用 `git status --short` 区分未跟踪文件、已跟踪改动和暂存内容。把长期生成的产物加入项目的 `.gitignore`。如果文件已被跟踪，仅添加忽略规则还不够，请参照上面的上传说明停止跟踪。

**10. 显示「已同步」，为什么仍提示分支未推送？**

工作区干净只说明没有待提交的文件。本地可能还有未推送的提交。先点「上传代码」同步当前分支。若远端已有新提交，点击「同步远端更新并继续上传」。

**11. Windows 已经成功，macOS 还在等待，为什么看不到草稿？**

双端模式需要两端成功后才创建草稿。仅需要 Windows 安装包时，可以在启动构建前选择「仅打包 Windows」。打开 macOS 任务查看是否已分配运行器。如果 GitHub 提示运行器容量不足，任务可能仍在排队，延长编译超时无法增加可用机器。

**12. 标签已经推送，如何重试失败的构建？**

先到目标仓库的 Actions 页面，按标签和提交摘要找到对应运行。若构建失败，可以在 GitHub 上重新运行失败的任务。若已修改源码或工作流，请先上传改动并使用新的版本号。不要直接覆盖已发布的标签。

## 📄 许可证

MIT License。
