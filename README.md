# JReleaser Studio

> 让小白也能无痛上手的图形化发布工具：把开源发布工具 [JReleaser](https://jreleaser.org/) 的命令行流程，封装成点点鼠标就能用的桌面应用。

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

<!-- 提示：GitHub 网页版不支持直接渲染仓库相对路径的 <video> 标签。
     建议在 GitHub 网页编辑本文件时，直接把 assets/preview.mov 拖入编辑框，替换下方链接即可正常播放。 -->
<video src="assets/preview.mov" data-autoplay="true" muted loop playsinline></video>

## ✨ 功能亮点

打开 App 后，推荐走「发布流水线 → 云端自动打包」完成一次正式发布：

1. **选项目** —— 选择本地目录后，自动扫描 `.git/config`、`package.json` / `Cargo.toml` 回填 GitHub 仓库信息
2. **填配置** —— 可视化表单生成 `jreleaser.yml`，和 YAML 文本双向同步，不写 YAML 也能改
3. **上传代码** —— 一键把改动自动提交并推送到 `origin`（远端冲突只拦截不合并）
4. **云端打包** —— 打版本标签触发 GitHub Actions，自动编译 macOS + Windows 安装包并生成草稿 Release

本地调试也可以切到「本地引擎发布」页：先跑 Dry-Run 预演看日志，没问题再正式发布。

细节上还为你准备了这些：

- **多项目切换器**：左上角即可切换、添加、移除本地项目，自动记住上次打开的目录
- **图形化 Git 版本历史**  在分叉树上查看分支、合并、HEAD 和标签，点击提交查看文件变更。默认安全回退会新增一条提交，保留原历史。高危硬重置需要二次确认。工作区有改动时，可勾选自动备份到 Git stash，包含未跟踪文件。回退仅在本地执行。
- **覆盖更新保留配置**  从 v0.3.0 起，项目列表、上次打开的目录、语言和主题保存在系统应用配置目录的 `studio-state.json` 中。首次启动会自动迁移可读取的旧设置。正常覆盖安装时请保留该目录。
- **版本号快捷递增**：版本框旁一键 `+0.0.1`
- **一键填充默认元数据**：版权、许可证等常用字段自动补齐，减少手敲
- **友好的校验提示**：刚打开不满屏红字，点保存或离开输入框后才提醒漏填
- **Token 安全测活**：粘贴 GitHub Token 后立刻验证是否有效、是否具备仓库权限
- **双模式发布流水线**：云端自动打包（上传代码 → 打标签触发双端构建）与本地引擎发布（Dry-Run / 正式发布）分开展示
- **一键上传代码**：自动提交工作区改动并推送到 origin，远端有新提交时拦截提示先同步
- **云端双端打包**：推送 `v` 前缀标签触发 GitHub Actions，构建前校验签名，失败直接拦截
- **产物拖拽**：直接把 `.dmg` / `.exe` / `.zip` 拖进产物区即可添加（云端打包可留空）
- **可取消长任务**：流水线执行中随时取消，不必强制退出
- **中英双语、跟随系统深浅色**：首次启动按系统语言自动选择，切换即时生效

## 📦 下载安装

到 [Releases](https://github.com/guluyummy/jreleaser-studio/releases) 下载最新安装包：

| 平台 | 安装包 |
| --- | --- |
| macOS (Apple Silicon) | `.dmg` |
| Windows | `.msi` / `.exe` |

> macOS 未做 Apple 公证。首次打开可能被 Gatekeeper 拦截：右键 App → 「打开」，或运行
> `xattr -cr "/Applications/JReleaser Studio.app"` 解除隔离。

## 📝 使用说明（首次发布必看）

1. **准备 GitHub 仓库**  在项目根目录打开 Git 仓库，核对已有 `origin` 与目标仓库一致。缺少远端或远端为空时，可在发布流水线中确认准备操作。
2. **配置密钥**：在「密钥管理」粘贴 GitHub Classic Token（`ghp_` 开头，勾选 `repo` 权限，如需推送 Actions 可同时勾选 `workflow`），点击「保存到系统钥匙串」并点「测试连接」确认有效。
3. **填写配置**：在「项目配置」选择项目目录，补齐项目元数据（含主页链接与文档链接）及 GitHub 英文仓库名（不可含空格），点击「保存配置到项目目录」。
4. **添加产物（可选）**：本地发布需要拖入**文件名不含空格**的安装包产物；只走云端打包可以留空。
5. **云端发布（推荐）**：切到「发布流水线 → 云端自动打包」，先点「上传代码」同步到 `origin`，再点「云端双端打包」推送版本标签（如 `v0.5.0`），GitHub Actions 会自动编译 macOS + Windows 安装包并创建草稿 Release。
6. **本地发布（调试用）**：切到「本地引擎发布」页，先跑一次「模拟预演 (Dry-Run)」，全绿通过后再点「正式发布」。

> ⚠️ **防踩坑提示**：产物文件名**不要带空格**（如 `JReleaser Studio_0.3.0_aarch64.dmg`），否则 GitHub API 上传会报错失败；请改用无空格命名（如 `JReleaser-Studio_0.3.0_aarch64.dmg`）。

## 🚀 快速开始（自己构建）

### 环境要求

- Node.js 18+
- Rust（经 [rustup](https://rustup.rs) 安装）
- Tauri v2 系统依赖（见 [Tauri 前置说明](https://v2.tauri.app/start/prerequisites/)）

### 第一次跑起来

```bash
# 1. 安装前端依赖
npm install

# 2. 下载内置 JReleaser 引擎（约 110 MB，解压到 src-tauri/resources/）
npm run download:jreleaser

# 3. 启动开发模式
npm run tauri dev
```

### 打包

本机打包 DMG（或推 `v*` 标签触发 GitHub Actions 云端双平台打包）：

```bash
npm run tauri build -- --bundles dmg
```

产物位于 `src-tauri/target/release/bundle/`。

## ⚙️ 工作原理

```
┌──────────────────────────────┐
│  React 界面（项目切换 / 表单）  │
└──────────────┬───────────────┘
               │ Tauri 命令
┌──────────────▼───────────────┐
│  Rust 后端层                  │
│  · 项目配置位于项目目录内     │
│    固定文件 jreleaser.yml     │
│  · Token：存系统钥匙串，发布时 │
│    经环境变量注入子进程        │
│  · 引擎查找：打包 / 开发双布局 │
└──────────────┬───────────────┘
               │ 子进程调用
┌──────────────▼───────────────┐
│  内置 JReleaser 引擎 1.27.0   │
│  src-tauri/resources/jreleaser│
│  （bin/jreleaser + lib/）     │
└──────────────────────────────┘
```

- 界面生成的 `jreleaser.yml` 符合 JReleaser 1.27.0 规范：GitHub 仓库名写入 `release.github.name`，校验和为 `checksum.algorithms: [SHA-256]`，分发固定为 `distributions.app`。GitHub 上传默认写入 `connectTimeout: 60` 和 `readTimeout: 300`，避免大安装包上传超时。
- GitHub Token 只持久化到系统钥匙串或凭据管理器（服务标识 `com.jreleaser.desktop`），不会写入项目 YAML 或 `studio-state.json`。云端打包同样只从钥匙串读 Token 打标签，不写进 `.git/config`。

## 🗂 项目结构

```
src/                            前端（React + TypeScript + Tailwind）
  App.tsx                       四页 + 侧栏 + 项目切换器，流水线含云端/本地双模式
  i18n/                         自研双语词典（zh.ts / en.ts，按系统语言默认）
  components/GitHistory.tsx 版本历史、文件摘要与回退确认
  components/CloudBuild.tsx 云端打包卡片（上传代码 + 双端打包）
  utils/gitGraph.ts         SVG 分叉图布局
  utils/studioState.ts      设置迁移与顺序写入
  utils/cloudBuild.ts       云端轮询与项目隔离
  components/SettingsModal.tsx  设置弹窗
  utils/errorTranslator.ts      引擎报错的人话翻译
src-tauri/src/                  Rust 后端
  runner.rs                     引擎定位（开发/打包双兼容）、子进程与流水线日志
  config_io.rs                  配置读写 + 项目信息扫描（.git / package.json / Cargo.toml）
  git_history.rs            Git 提交图与文件摘要，回退逻辑见 git_history/rollback.rs
  studio_state.rs           应用设置文件读写
  vault.rs                      系统钥匙串 / 凭据管理器存取 Token
  github.rs                     Token 测活（`GET /user`）
  theme.rs                      跟随系统深浅色
  repo_setup.rs                 仓库准备、产物暂存与 GitHub API
  upload_code.rs              一键上传代码（自动提交并推送）
  cloud_build.rs              云端双端打包触发与状态查询
scripts/
  download-jreleaser.mjs        跨平台下载引擎（Node 实现）
  process-app-icon.py           液态玻璃图标处理管线
icons-source/vitro/             Vitro 液态玻璃图标源工程（可复现）
.github/workflows/release.yml   推 v* 标签自动双平台云端打包
```

## 🛠 技术栈

- [Tauri v2](https://v2.tauri.app/) + Rust + React 19 + TypeScript + Tailwind CSS 4
- 内置 [JReleaser](https://jreleaser.org/) 1.27.0 standalone 引擎
- 图标由 [Vitro](https://github.com/jhao941/Vitro) 设计液态玻璃效果后导出

## ❓ 常见问题

**1. 报错 `repository doesn't have a remote named 'origin'`？**
本地项目目录还没关联 GitHub 远程仓库。在项目目录执行：
```bash
git remote add origin https://github.com/你的用户名/你的仓库名.git
```
关联后即可正常执行预演与发布。

**2. 点「云端双端打包」提示「操作未完成，请检查 GitHub 上的标签和工作流状态」？**
常见原因：目标标签已经存在、工作区不干净、当前分支还没推送、远端有新提交，或本地还没提交到 `origin`。先把代码同步再试；标签已存在就递增版本号，不要删标签重打。

**3. 上传代码时提示远端有新提交？**
应用会拦截并提示先同步，不会自动合并。先在本地拉取处理好，再回到应用重新上传。

**4. 模拟预演通过，但正式发布报 `failed to upload ... Unexpected error`？**
最常见的原因有三个：
- **产物文件名包含空格**：重命名为无空格文件名（如把空格改为 `-`）并重新保存配置。
- **GitHub 仓库为空**：确认准备操作已在远程默认分支创建初始提交。
- **残留草稿 Release**：去 GitHub 仓库的 Releases 页面删除上次失败留下的空草稿后重试。
更详细的 HTTP 错误码可在项目目录的 `out/jreleaser/trace.log` 末尾查看。

**5. 校验阶段提示「配置缺少必填项」？**
请确认「项目配置」里的 **项目标识、版权声明、作者、许可证、主页链接、文档链接** 均已填写并点击过保存，且 GitHub 仓库名中不含空格。

**6. 点预演/发布报「未找到内置 JReleaser 可执行文件」？**
开发模式下先运行 `npm run download:jreleaser` 确认 `src-tauri/resources/jreleaser/bin/jreleaser` 存在；打包版内引擎实际落点为 `Contents/Resources/resources/jreleaser/`，后端已兼容单/双层布局查找，重启 App 再试。

**7. Token 检测返回 401？**
多半是 Token 过期、粘贴时带入了多余空格，或误填了 SSH Key（正确应为 `ghp_` 开头的 Personal Access Token）。在「密钥管理」重新粘贴保存即可。

**8. 上传安装包报 `SocketTimeoutException` / `Read timed out`？**
大安装包在弱网下容易触发。先检查网络、开代理 TUN 模式或稍后重试。应用默认已把连接超时拉到 60 秒、读取超时拉到 300 秒。

## 📄 许可证

MIT License，见 [LICENSE](LICENSE)。
