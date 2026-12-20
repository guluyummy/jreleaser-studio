<p align="center">
  <img src="src-tauri/icons/icon.png" width="96" height="96" alt="JReleaser Studio">
</p>

# JReleaser Studio

在 Mac 上开发，也能为 Windows 用户打包。JReleaser Studio 将**代码上传、GitHub Actions 双端/单端构建、[JReleaser](https://jreleaser.org/) 本地发布与 Git 版本回退**集成在同一个桌面应用里——既能从源码全自动生成 GitHub Release 草稿，也能把现成安装包交给内置引擎直接发布。

[![下载发行版](https://img.shields.io/github/v/release/guluyummy/jreleaser-studio?label=Release)](https://github.com/guluyummy/jreleaser-studio/releases) [![Quality](https://github.com/guluyummy/jreleaser-studio/actions/workflows/quality.yml/badge.svg)](https://github.com/guluyummy/jreleaser-studio/actions/workflows/quality.yml) [![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](#-许可证)

| 你手上有什么？ | 从哪里开始 | 完成后会得到什么？ |
| --- | --- | --- |
| 一份项目源码 | [方式一 · 云端自动打包](#方式一--云端自动打包推荐) | 配套工作流为所选平台编译安装包，生成待审核的 Release 草稿 |
| 已经打好的 `.dmg`、`.exe` 或 `.zip` | [方式二 · 本地引擎发布](#方式二--本地引擎发布) | 先查看预演日志与中文诊断，确认后由本机执行正式发布 |
| 刚下载本项目的源码，想调试或打包 | [快速开始（自己构建）](#-快速开始自己构建) | 可调试的桌面应用或本机安装包 |

---

## 🆕 近期新增与增强功能（v0.7.0 – v0.8.0）

- **按平台单端 / 双端云端打包**：在「云端双端打包」右侧下拉菜单 **▾** 可选择「双端打包（macOS + Windows）」「仅打包 Windows」或「仅打包 macOS」。单端模式通过 `workflow_dispatch` 传入 `target`、`version`、`request_id` 与 `expected_sha`，未选平台直接跳过，无需等待另一端运行器；切换平台保留已检查的仓库状态，不重复请求 GitHub API。
- **版本一致性防线与防混包草稿校验**：新增 `scripts/check-version.mjs` 与打包产物元数据校验（macOS `Info.plist` / Windows `.exe` `ProductVersion`），防止标签、清单与应用内版本错位；分两次补齐平台包时，工作流校验草稿 `targetCommitish == GITHUB_SHA`，拒绝不同提交混入同一草稿。
- **空目录一键起步与提交身份引导**：支持在上传前直接新建 GitHub 仓库（可选公开/私有）或关联已有远端；缺少本地 Git 身份时自动读取 GitHub 账号名与已验证邮箱（或 `noreply` 地址），也可在界面内填写并写入当前仓库；遇到远端领先或分叉时可一键备份本地改动、同步后沿用原选项继续上传。
- **上传前文件过滤与双清单预览**：默认排除各目录下的 `.dmg`、`.exe`、`.msi`、`.zip` 及 **≥ 50 MiB** 大文件，在确认框中同时展示「本次排除」和「`.gitignore` 已忽略的安装包」清单，防止误把大体积构建产物推入 Git 历史。
- **项目切换与草稿编辑保护**：切换项目前若存在未保存的表单改动、产物变更或未应用的 YAML 草稿，会弹出「保存并切换 / 放弃改动 / 取消」提示，读取失败时保留原会话；完整保留 `-SNAPSHOT` 版本后缀语义。
- **性能大幅优化与双端 CI 门禁**：并发执行本地 Git 检查并跳过后台状态轮询中的全盘忽略目录扫描（后台自检提速 ~20x），提交文件详情缓存复用，日志流采用 `requestAnimationFrame` 合帧渲染；新增 [质量检查工作流](.github/workflows/quality.yml)，在 PR / `main` 推送时自动验证 macOS 与 Windows 双端编译、测试、`rustfmt` 与严格 `clippy`。

---

## ✨ 核心功能一览

### 项目与版本管理
- **多项目工作区切换**：从左上角切换器添加、切换或移除最近项目，下次启动自动恢复上次打开的项目目录。
- **项目信息自动扫描**：打开根目录后自动读取 `jreleaser.yml`，并从 `.git/config`、`package.json`、`Cargo.toml` 补全仓库地址、项目名与版本号。
- **图形化 Git 版本历史与安全回退**：按拓扑序展示 100 条提交分支图、分支/标签与 `HEAD` 标记；点击提交查看变更文件；支持「安全回退」（基于原 `HEAD` 创建新恢复提交）与二次确认「硬重置」，工作区有改动时自动执行 `git stash -u` 备份并展示 stash SHA。
- **独立持久化偏好**：`studio-state.json` 独立于安装包保存最近项目、当前目录、中英文语言与深浅色主题，覆盖升级不丢失配置。

### 配置与凭据安全
- **表单 ↔ YAML 双向编辑**：支持可视化表单填写与 YAML 源码预览/编辑；YAML 解析失败时保留现有表单；表单修改时延迟序列化 YAML，编辑顺滑无卡顿。
- **常用元数据快捷填充**：版本号旁支持一键 `+0.0.1` 递增；作者、版权与许可证支持一键填入默认值，失焦或保存时提示必填缺失项。
- **系统级凭据存储**：GitHub Token 仅写入 macOS 钥匙串 / Windows 凭据管理器（服务标识 `com.jreleaser.desktop`），永不落盘 YAML 或前端存储；支持「测试连接」验证登录账号与 `repo` 权限。

### 云端与本地双模式发布
- **云端自动打包**：支持一键生成 Tauri / 通用项目的 `.github/workflows/release.yml` 模板；五节点流水线实时显示「代码同步 → 标签/分支触发 → macOS 打包 → Windows 打包 → 发布草稿」进度；10 秒单飞轮询，首查超时两分钟后友好提示并保留手动刷新。
- **本地引擎发布**：支持将产物拖入或通过文件选择器添加至配置页（文件名含空格时自动流式复制到 `out/jreleaser-studio-staging/` 清洗空格）；内置 JReleaser standalone 引擎支持 Dry-Run 模拟预演、正式发布二次确认、中途取消进程、折叠日志与中英双语报错诊断卡片。

---

## 📦 下载安装

前往 [GitHub Releases](https://github.com/guluyummy/jreleaser-studio/releases) 选择版本并展开 **Assets**：

| 系统 | 下载文件 | 安装方式 |
| --- | --- | --- |
| macOS · Apple Silicon（M 系列） | `.dmg` | 打开磁盘镜像，将 JReleaser Studio 拖入「应用程序」 |
| Windows | `.exe` 或 `.msi` | 任选一种安装程序，按向导完成安装 |

> **macOS 首次打开提示**：当前安装包使用本地临时（ad-hoc）签名，未经 Apple 公证。若系统拦截首次启动，请核实下载来源后前往「系统设置 → 隐私与安全性」点击「仍要打开」。
>
> **前置依赖**：安装包已内置 JReleaser 本地引擎。使用代码上传、版本历史或标签推送时需本机已安装 [Git](https://git-scm.com/downloads)；云端打包所需的编译环境由 GitHub Actions 工作流自动准备。

---

## 📝 使用说明

### 准备工作：项目与密钥
1. 在「项目配置」选择项目源码根目录；如 GitHub 所有者为 `guluyummy`、仓库名为 `jreleaser-studio`，填写短名称即可。
2. 在「密钥管理」粘贴 [GitHub 个人访问令牌](https://github.com/settings/tokens)，点击「保存到系统钥匙串」并执行「测试连接」。
3. 补全项目名、版本号与元数据（可点「填入常用默认值」），点击「保存配置到项目目录」写入 `jreleaser.yml`。云端打包无需添加本地产物；本地引擎发布需先拖入或选择产物文件。

> **发版前核对版本**：表单里的 `+0.0.1` 仅更新 `jreleaser.yml`。Tauri 等多清单项目请同步核对 `package.json`、`src-tauri/tauri.conf.json`、`Cargo.toml` 等文件中的版本号。

**令牌权限参考**（细粒度 Token 需授予目标仓库访问权限）：

| 操作 | 所需权限 |
| --- | --- |
| 上传代码、推送标签、本地引擎发布 | `Contents` 读写 |
| 查看云端运行与任务进度 | `Actions` 读取 |
| 触发单端打包（`workflow_dispatch`） | `Actions` 读写 |
| 上传或更新 `.github/workflows/` 文件 | `Workflows` 写入 + `Contents` 写入 |
| 一键新建 GitHub 仓库 | 账号/组织允许建库并授予相应仓库管理权限 |

---

### 方式一 · 云端自动打包（推荐）

进入「发布流水线」默认处于云端模式，按 **上传代码 → 选择平台 → 确认打包 → 检查草稿** 四步完成：

1. **上传代码**：核对目标仓库、分支与版本后点「上传代码」。
   - 若远端仓库不存在或未关联 `origin`，可直接在界面内选择公开/私有并「新建并预览」或「关联并预览」。
   - 若工作流尚未创建，点击「一键生成 release.yml 模板」，生成后再点一次「上传代码」推送工作流文件。
   - 在上传确认框中核对排除清单（默认跳过安装包与 ≥ 50 MiB 文件）和选项后点击「提交并推送」。
2. **选择打包平台**：点击主按钮右侧 **▾** 选择「双端打包」「仅打包 Windows」或「仅打包 macOS」。
   - **双端打包**：创建并推送 `v<version>` 标签触发双平台并行构建。
   - **单端打包**：从已推送的当前分支派发 `workflow_dispatch`，无需推送标签，未选中的平台直接跳过。
3. **确认打包并追踪进度**：确认提交摘要、目标分支/标签与工作流文件后启动；应用每 10 秒轮询运行状态，可随时点击「查看 Actions 日志」或「停止刷新」。
4. **检查并发布草稿**：构建完成后点击「在 GitHub 查看草稿」，下载附件验证安装后再正式 Publish。

---

### 方式二 · 本地引擎发布

适合已在本地构建好安装包、仅需由 JReleaser 校验和上传发布：

1. 在「项目配置」把 `.dmg`、`.exe`、`.msi`、`.zip` 等产物拖入产物区并保存配置。
2. 进入「发布流水线」，点击右上角「本地调试（高级）」切换到本地引擎视图。
3. 点击「检测内置引擎」确认版本可用后，先执行「模拟预演 (Dry-Run)」，展开「流水线日志」检查各阶段输出与底部诊断卡片。
4. 确认无误后点击「正式发布」并完成二次确认；运行过程中可随时点击取消。

---

## 🚀 快速开始（自己构建）

### 环境要求
- Git
- Node.js 22.18+ 或 24.x（推荐 24.x）与 npm
- [Rust 工具链](https://rustup.rs/)（含 `rustfmt`、`clippy`）
- [Tauri v2 系统依赖](https://v2.tauri.app/start/prerequisites/)

### 本地运行与调试

```bash
git clone https://github.com/guluyummy/jreleaser-studio.git
cd jreleaser-studio
npm ci
npm run download:jreleaser
npm run tauri dev
```

> `npm run download:jreleaser` 会按当前平台下载 JReleaser standalone 引擎至 `src-tauri/resources/jreleaser/`。如需固定版本可传 `-- --version=1.27.0`。

### 质量检查与测试

```bash
node scripts/check-version.mjs
node --test
npm run build
cargo fmt --manifest-path src-tauri/Cargo.toml --all -- --check
cargo check --manifest-path src-tauri/Cargo.toml --locked
cargo test --manifest-path src-tauri/Cargo.toml --locked
cargo clippy --manifest-path src-tauri/Cargo.toml --locked --all-targets -- -D warnings
```

### 打包安装包

```bash
# macOS (Apple Silicon)
npm run tauri build -- --bundles app,dmg

# Windows
npm run tauri build -- --bundles nsis,msi
```

输出目录默认位于 `src-tauri/target/release/bundle/`（指定 `--target` 时位于 `src-tauri/target/<target>/release/bundle/`）。

---

## 🗂 项目结构

```text
src/
  App.tsx                         应用入口、导航与会话容器
  context/ProjectContext.ts       共享项目状态与操作上下文
  hooks/useProjectSession.ts      项目切换保护、配置读写、草稿与产物状态
  pages/project/                  可视化表单、YAML 编辑器与产物拖放
  pages/pipeline/                 本地发布入口、仓库检查、引擎执行与日志
  pages/KeysPage.tsx              GitHub Token 钥匙串管理与测活
  components/ProjectSwitcher.tsx  最近项目切换器
  components/CloudBuild.tsx       云端平台选择、状态追踪与草稿入口
  components/cloud/               云端预检、上传与打包确认弹窗
  components/PipelineTrack.tsx    五节点进度轨道
  components/GitHistory.tsx       Git 分支图历史与本地回退入口
  components/history/             记忆化提交行、文件变更详情与回退弹窗
  components/SettingsModal.tsx    语言与主题设置弹窗
  utils/                          纯函数核心（配置往返、云端会话、图谱布局、错误翻译等）
  i18n/                           中英文词典
src-tauri/src/
  runner.rs                       内置 JReleaser 进程调度、取消与流式日志
  config_io.rs                    jreleaser.yml 异步安全读写与项目元数据扫描
  git_history.rs / rollback.rs    并发 Git 图谱读取、变更详情与安全/硬回退
  studio_state.rs                 应用级持久化状态（studio-state.json）
  vault.rs / github.rs            系统凭据库读写与 Token 测活
  repo_setup/                     仓库检测、空白建库、产物空格清洗暂存与 GitHub API
  upload_code/                    文件过滤、身份补全、远端同步与推送
  cloud_build/                    双端标签触发、单端派发校验、Actions 状态匹配与工作流模板
scripts/
  check-version.mjs               前后端清单、锁文件与发布标签版本一致性校验
  download-jreleaser.mjs          跨平台 JReleaser 引擎拉取脚本
tests/                            109 项 Node 单元测试
.github/workflows/
  quality.yml                     macOS + Windows 双平台 PR/Push 自动化检查
  release.yml                     双端/单端自动构建、产物签名/版本校验与草稿发布
```

---

## 🛠 技术栈

| 模块 | 技术选型 |
| --- | --- |
| 桌面壳与后端 | [Tauri v2](https://v2.tauri.app/)、Rust、Tokio |
| 前端界面 | React 19、TypeScript（strict）、Tailwind CSS 4、Vite 6 |
| 版本与云端构建 | Git、GitHub Actions、GitHub Releases |
| 本地发布引擎 | [JReleaser](https://jreleaser.org/) standalone |
| 图标 | [Vitro](https://github.com/jhao941/Vitro) 液态玻璃图标源工程 |

---

## ❓ 常见问题

**1. 提示 `repository doesn't have a remote named 'origin'`，怎么办？**
核对项目目录、GitHub 所有者和仓库名后点击「上传代码」：已有远程仓库选「关联并预览」，尚未建库选「新建并预览」。若 `origin` 已指向其他仓库，应用会拦截以防误推。

**2. 上传代码时提示远端有新提交，如何保留本地改动？**
点击「同步远端更新并继续上传」。应用会先备份未提交改动，拉取当前分支并将本地提交变基到远端之后，再恢复改动并按原选项重新上传。发生冲突时会安全停止。

**3. 为什么上传确认框里排除了我的 `.dmg` / `.exe` / `.zip` 或大文件？**
为避免误把大体积安装包提交到 Git 仓库，默认会排除 `.dmg`、`.exe`、`.msi`、`.zip` 及 ≥ 50 MiB 文件。如确需上传，可在确认框取消勾选对应过滤项；已被 Git 跟踪的安装包需先从索引移除再加入 `.gitignore`。

**4. 旧项目能双端打包，为什么单端打包提示工作流不支持？**
单端打包依赖工作流中的 `workflow_dispatch` 输入（`target`、`version`、`request_id`、`expected_sha`）、`sha_mismatch` 守卫及独立的平台 `if` 条件。请对照本仓库 [.github/workflows/release.yml](.github/workflows/release.yml) 更新默认分支和当前分支的工作流文件。

**5. 预演或发布时报「未找到内置 JReleaser 可执行文件」？**
正式安装包已内置引擎；本地源码开发请先运行 `npm run download:jreleaser` 拉取引擎到 `src-tauri/resources/jreleaser/`。

**6. Token 测试返回 401，或测试通过但操作返回 403？**
401 说明 Token 已失效或粘贴不完整；403 请检查细粒度 Token 是否已授权目标仓库及对应权限（单端打包需 `Actions` 读写权限）。

**7. 上传安装包时报 `SocketTimeoutException` 或 `Read timed out`？**
请检查网络与代理设置（建议开启 TUN 模式），并查看 Release 草稿中是否已上传部分附件。生成配置默认使用 `connectTimeout: 60`、`readTimeout: 300`（秒）。

---

## 📄 许可证

MIT License。
