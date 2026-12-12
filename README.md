# JReleaser Studio

> 让小白也能无痛上手的图形化发布工具：把开源发布工具 [JReleaser](https://jreleaser.org/) 的命令行流程，封装成点点鼠标就能用的桌面应用。

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

<video src="assets/preview.mov" data-autoplay="true" muted loop playsinline></video>

## ✨ 功能亮点

打开 App 后，只要三步就能完成一次正式发布：

1. **选项目** —— 选择本地目录后，自动扫描 `.git/config`、`package.json` / `Cargo.toml` 回填 GitHub 仓库信息
2. **填配置** —— 可视化表单生成 `jreleaser.yml`，和 YAML 文本双向同步，不写 YAML 也能改
3. **点发布** —— 先跑 Dry-Run 预演看日志，没问题再正式发布，发布成功一键直达 GitHub Release

细节上还为你准备了这些：

- **多项目切换器**：左上角即可切换、添加、移除本地项目，自动记住上次打开的目录
- **图形化 Git 版本历史**  在分叉树上查看分支、合并、HEAD 和标签，点击提交查看文件变更。默认安全回退会新增一条提交，保留原历史。高危硬重置需要二次确认。工作区有改动时，可勾选自动备份到 Git stash，包含未跟踪文件。回退仅在本地执行。
- **覆盖更新保留配置**  从 v0.3.0 起，项目列表、上次打开的目录、语言和主题保存在系统应用配置目录的 `studio-state.json` 中。首次启动会自动迁移可读取的旧设置。正常覆盖安装时请保留该目录。
- **版本号快捷递增**：版本框旁一键 `+0.0.1`
- **一键填充默认元数据**：版权、许可证等常用字段自动补齐，减少手敲
- **友好的校验提示**：刚打开不满屏红字，点保存或离开输入框后才提醒漏填
- **Token 安全测活**：粘贴 GitHub Token 后立刻验证是否有效、是否具备仓库权限
- **产物拖拽**：直接把 `.dmg` / `.exe` / `.zip` 拖进产物区即可添加
- **可取消长任务**：流水线执行中随时取消，不必强制退出
- **中英双语、跟随系统深浅色**：首次启动按系统语言自动选择，切换即时生效

## 📦 下载安装

到 [Releases](https://github.com/guluyummy/jreleaser-studio/releases) 下载最新安装包：

| 平台 | 安装包 |
| --- | --- |
| macOS (Apple Silicon) | `.dmg` |
| Windows | `.msi` / `.exe` |

> macOS 未做 Apple 公证。首次打开可能被 Gatekeeper 拦截：右键 App → 「打开」，或运行
> `xattr -dr com.apple.quarantine "JReleaser Studio.app"` 解除隔离。

## 🚀 快速开始（自己构建）

### 环境要求

- Node.js 18+
- Rust（经 rustup 安装：https://rustup.rs）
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

产物在 `src-tauri/target/release/bundle/`。

## ⚙️ 工作原理

```
┌──────────────────────────────┐
│  React 界面（项目切换 / 表单）   │
└──────────────┬───────────────┘
               │ Tauri 命令
┌──────────────▼───────────────┐
│  Rust 后端层                    │
│  · 项目配置位于项目目录内       │
│    固定文件 jreleaser.yml       │
│  · Token：存系统钥匙串，发布时  │
│    经环境变量注入子进程          │
│  · 引擎查找：打包 / 开发双布局   │
└──────────────┬───────────────┘
               │ 子进程调用
┌──────────────▼───────────────┐
│  内置 JReleaser 引擎 1.27.0    │
│  src-tauri/resources/jreleaser │
│  （bin/jreleaser + lib/）      │
└──────────────────────────────┘
```

- 界面生成的 `jreleaser.yml` 符合 JReleaser 1.27.0 的真实字段：GitHub 仓库名写入 `release.github.name`，校验和为 `checksum.algorithms: [SHA-256]`，分发固定为 `distributions.app`。
- **Token 永不进前端、日志和 YAML**：完整 Token 只存 macOS 钥匙串（服务 `com.jreleaser.desktop`），仅在调用引擎时通过环境变量注入。

## 🗂 项目结构

```
src/                        前端（React + TypeScript + Tailwind）
  App.tsx                   四页 + 侧栏 + 项目切换器
  i18n/                     自研双语词典（zh.ts / en.ts，按系统语言默认）
  components/GitHistory.tsx 版本历史、文件摘要与回退确认
  utils/gitGraph.ts         SVG 分叉图布局
  utils/studioState.ts      设置迁移与顺序写入
  components/SettingsModal.tsx  设置弹窗
  utils/errorTranslator.ts  引擎报错的人话翻译
src-tauri/src/              Rust 后端
  runner.rs                 引擎定位（开发/打包双兼容）、子进程与流水线日志
  config_io.rs              配置读写 + 项目信息扫描（.git / package.json / Cargo.toml）
  git_history.rs            Git 提交图与文件摘要，回退逻辑见 git_history/rollback.rs
  studio_state.rs           应用设置文件读写
  vault.rs                  系统钥匙串存取 Token
  github.rs                 Token 测活（_GET /user_）
  theme.rs                  跟随系统深浅色
scripts/
  download-jreleaser.mjs    跨平台下载引擎（Node 实现）
  process-app-icon.py       液态玻璃图标处理管线
icons-source/vitro/         Vitro 液态玻璃图标源工程（可复现）
.github/workflows/release.yml  推 v* 标签自动双平台云端打包
```

## 🛠 技术栈

- [Tauri v2](https://v2.tauri.app/) + Rust + React 19 + TypeScript + Tailwind CSS 4
- 内置 [JReleaser](https://jreleaser.org/) 1.27.0 standalone 引擎
- 图标由 [Vitro](https://github.com/jhao941/Vitro) 设计液态玻璃效果后导出

## 📝 使用说明

1. 在「密钥管理」粘贴 GitHub Token（需要 `repo` 权限），点「检测」确认有效——Token 只存本机钥匙串
2. 在「项目配置」选择项目目录、填写元数据与 GitHub 仓库，点「保存配置」
3. 拖入产物文件（安装包），在「发布流水线」先点「预演 (Dry-Run)」看日志，再正式发布
4. 如需自动打双平台安装包，把代码推到带 `v` 前缀的标签（如 `v0.3.0`），GitHub Actions 会云端打包并创建草稿 Release

> 小提示：产物文件名不要带空格（如 `JReleaser Studio_...dmg`），否则 GitHub 上传链接会被空格弄坏导致发布失败，请用 `JReleaser-Studio_...dmg` 这类无空格命名。

## ❓ 常见问题

**点预演/发布报「未找到内置 JReleaser 可执行文件」？**
先运行 `npm run download:jreleaser` 确认 `src-tauri/resources/jreleaser/bin/jreleaser` 存在；打包版内引擎实际落点为 `Contents/Resources/resources/jreleaser/`，后端已兼容双布局查找，重启 App 再试。

**Token 检测返回 401？**
多半是 Token 过期或粘贴了空格，在「密钥管理」重新粘贴生成的新 Token 即可，检测不会回显完整 Token。

## 📄 许可证

MIT License，见 [LICENSE](LICENSE)。
