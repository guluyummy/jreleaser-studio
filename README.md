<p align="center">
  <img src="src-tauri/icons/icon.png" width="96" height="96" alt="JReleaser Studio 应用图标">
</p>

# JReleaser Studio

JReleaser Studio 是一款面向 macOS 和 Windows 的 GitHub 发布工具。你可以从本地项目推送版本标签，让 GitHub Actions 构建两端的安装包，也可以把已经打好的安装包交给内置的 [JReleaser](https://jreleaser.org/) 引擎发布。

[下载安装包](https://github.com/guluyummy/jreleaser-studio/releases) · [首次发布](#首次发布) · [常见问题](#常见问题) · [从源码运行](#从源码运行)

## 选哪种发布方式？

打开「发布流水线」，根据手头已有的内容选择一个模式。

| 你手上有什么 | 选择 | 执行结果 |
| --- | --- | --- |
| 项目源码，希望同时构建 macOS 和 Windows 安装包 | **云端自动打包** | 推送版本标签，触发仓库中的 GitHub Actions 工作流。使用配套的 Tauri 模板时，两端产物会汇入同一份 Release 草稿 |
| 已经构建好的安装包，希望先检查配置再发布 | **本地引擎发布** | 内置 JReleaser 读取项目根目录的 `jreleaser.yml`，可先运行 Dry-Run，确认后再正式发布 |

例如，你在 Mac 上开发了一款 Tauri 应用，想给 Windows 用户提供安装包。只要仓库配置好了对应的工作流，就可以从 Mac 推送标签，交给 GitHub 的 Windows 运行器编译。

## 下载安装

前往 [GitHub Releases](https://github.com/guluyummy/jreleaser-studio/releases)，展开所选版本的 **Assets**，按平台下载安装包。

| 平台 | 文件 | 安装方法 |
| --- | --- | --- |
| macOS · Apple Silicon（M 系列） | `.dmg` | 打开镜像，将 JReleaser Studio 拖入「应用程序」 |
| Windows | `.exe` 或 `.msi` | 任选一种安装程序，按提示完成安装 |

macOS 版本使用临时签名，未经 Apple 公证。如果系统阻止首次打开，请先确认安装包来自本仓库，再到「系统设置 → 隐私与安全性」查看是否提供「仍要打开」选项。

使用代码上传、标签推送和版本历史前，请在本机安装 [Git](https://git-scm.com/downloads)，并配置提交者姓名和邮箱。安装版已包含本地发布引擎。

## 首次发布

### 1. 选项目，核对发布目标

在「项目配置」选择项目根目录。应用会尝试从 Git 配置、`package.json` 或 `Cargo.toml` 读取项目信息。请核对 **GitHub 所有者、仓库名和目标版本**，尤其是从别人的仓库复制或派生的项目。

- 版本可以填写 `0.6.1` 或 `v0.6.1`，云端生成的标签都是 `v0.6.1`。请换成你自己项目尚未使用的版本号。
- 云端构建可以留空产物区。本地发布时，把已有安装包拖进产物区，补齐作者、许可证、主页等项目元数据。
- 点击「保存配置到项目目录」写入 `jreleaser.yml`。也可以编辑 YAML 预览，点击「应用并回填表单」后再保存。

### 2. 配置 GitHub 访问权限

在「密钥管理」中粘贴 [GitHub 个人访问令牌](https://github.com/settings/tokens)，点击「保存到系统钥匙串」，再点「测试连接」。凭据保存在系统钥匙串或凭据管理器中，不写入项目 YAML、Git 远程地址或应用设置文件。

请按实际操作授权。上传代码和推送标签需要目标仓库的写入权限，查看构建进度需要读取 Actions。若要提交 `.github/workflows/` 下的文件，还需要修改工作流的权限。使用经典令牌时，注意检查 `workflow` 权限。连接测试通过后，具体操作仍受仓库权限和分支保护规则约束。

### 3. 走云端自动打包

进入「发布流水线 → 云端自动打包」，核对环境状态中显示的仓库、分支和目标版本。五个节点展示同一次发布的进度。

**代码同步 → 标签触发 → macOS 打包 → Windows 打包 → 发布草稿**

| 阶段 | 你需要做什么 |
| --- | --- |
| 代码同步 | 有本地改动时，点「上传代码」，检查提交信息和排除清单，确认后提交并推送到 `origin` 的同名分支 |
| 标签触发 | 点「云端双端打包」，核对仓库、标签、提交摘要和工作流，再确认推送标签 |
| macOS / Windows 打包 | 两个构建任务可并行执行。点「查看 Actions 日志」可查看排队情况和各步骤输出 |
| 发布草稿 | 构建成功后点「在 GitHub 查看草稿」，核对版本、发布说明和附件，确认无误后在 GitHub 发布 |

构建期间，应用每 10 秒查询一次状态。**「停止刷新」只停止本地轮询**，云端任务会继续执行。需要取消构建时，请到 GitHub Actions 操作。

#### 新项目还没有仓库或工作流？

- **没有远程仓库**时，在环境状态区选择公开或私有，再点「一键新建空白仓库」。应用会按需初始化本地 Git 并关联 `origin`。建库完成后，仍需点击「上传代码」推送首次提交。
- **已有远程仓库但缺少 `origin`** 时，可以直接关联现有仓库。若 `origin` 指向其他仓库，请先核对目标。
- **缺少工作流**时，点击「一键生成 release.yml 模板」。应用不会覆盖已有的 `.github/workflows/release.yml`。检查生成内容并上传代码后，再推送标签。

Tauri 模板按 npm 项目编写，使用 `npm ci` 和 `npm run tauri build`。如果项目使用其他包管理器、构建目录或额外资源，请先调整模板。**通用模板只包含占位步骤**，需要自行补齐构建、产物上传和草稿创建逻辑。已有工作流也应确认支持 `v*` 标签推送，实际构建与发布行为由目标仓库的工作流决定。

### 4. 已有安装包时，走本地引擎发布

如果你已经有了安装包，可以跳过上面的云端步骤。

1. 在「项目配置」检查产物路径。文件名含空格时，应用会尝试复制到暂存目录，并把副本文件名中的空格替换成 `-`。确认暂存成功后保存配置。
2. 进入「发布流水线 → 本地引擎发布」，点击「检测内置引擎」，核对版本和仓库环境。
3. 点击「模拟预演 (Dry-Run)」，展开「流水线日志」检查配置、产物和诊断提示。
4. 确认目标仓库、版本和附件后，点击「正式发布」并再次确认。该操作会实际执行发布。

## 上传代码时，哪些文件会进入 Git？

从 **v0.6.1** 起，上传确认框会列出本次排除的文件，以及 Git 已忽略的安装包和压缩包。你可以在提交前检查文件数量和相对路径。

| 默认选项 | 效果 |
| --- | --- |
| 勾选「包含未跟踪的新文件」 | 将尚未跟踪、未被忽略且符合过滤条件的新文件一起提交 |
| 勾选「排除安装包和大文件」 | 跳过任意目录下的 `.dmg`、`.exe`、`.msi`、`.zip`，扩展名不区分大小写，同时跳过其他 **≥ 50 MiB** 的文件 |

两项可以独立调整。关闭产物过滤后，Git 的忽略规则仍然生效。已手动暂存的受排除文件会留在原暂存区，正常的文件删除记录仍可提交。

**排除只影响本次自动提交。** 如果安装包已进入历史提交，过滤不会清除历史。若要在本地保留文件并停止跟踪，请先把匹配规则加入项目的 `.gitignore`，再执行 `git rm --cached -- "安装包文件名.dmg"`，检查并提交删除记录。

云端打标签前仍会检查工作区。若排除的文件让 Git 继续显示未提交改动，请用 `git status --short` 核对原因。长期生成的安装包建议放入项目已忽略的输出目录。

## 项目管理与版本历史

- **多项目切换**：左上角可以添加、切换或移除最近项目。应用会记住上次打开的目录，支持中英文和跟随系统的深浅色主题。
- **版本历史**：在提交图中查看分支、合并、标签和文件变更。默认安全回退会创建一条新提交，保留原历史。硬重置需要二次确认。
- **回退前备份**：工作区有改动时，可以授权应用用 Git stash 备份，包括未跟踪文件。回退只在本地执行，不会自动推送。
- **覆盖安装**：最近项目、当前目录、语言和主题保存在系统应用配置目录的 `studio-state.json`。更新时请保留该目录。

## 常见问题

### 显示「已同步」，为什么推送标签时仍提示分支未同步？

工作区干净只说明没有待提交的文件。本地可能还有未推送的提交。先点「上传代码」同步当前分支。若远端已有新提交，应用会停止上传，请先在本地完成同步并解决冲突。

### 标签已存在，但没有看到草稿，怎么办？

先到目标仓库的 Actions 页面，按标签和提交摘要找到对应运行。若构建失败，可以在 GitHub 上重新运行失败的任务。若已修改源码或工作流，请先上传改动并使用新的版本号。不要直接覆盖已发布的标签。

### Windows 成功了，macOS 还在等待，为什么没有草稿？

配套工作流需要两端成功后才创建草稿。打开 macOS 任务查看是否已分配运行器。如果 GitHub 提示运行器容量不足，任务可能仍在排队，延长编译超时无法增加可用机器。

### 预演通过，正式发布却上传失败，先查哪里？

先核对令牌写入权限、产物暂存结果和同版本 Release 的状态，再查看流水线日志。若出现 `SocketTimeoutException` 或 `Read timed out`，检查网络和项目配置中的 `connectTimeout`、`readTimeout`。生成配置的默认值分别为 60 秒和 300 秒。

## 从源码运行

项目使用 Tauri v2、Rust、React 19、TypeScript 和 Tailwind CSS 4。建议使用 Node.js 24 或 22.18 以上的 22.x 版本，以便直接运行测试。请先安装 [Rust 工具链](https://rustup.rs/) 和 [Tauri 系统依赖](https://v2.tauri.app/start/prerequisites/)。

```bash
git clone https://github.com/guluyummy/jreleaser-studio.git
cd jreleaser-studio
npm ci
npm run download:jreleaser
npm run tauri dev
```

下载脚本会为当前平台准备独立引擎，放在 `src-tauri/resources/jreleaser/`。默认下载最新版本，需要复现指定版本时可运行 `npm run download:jreleaser -- --version=1.27.0`。

### 测试与构建

在项目根目录执行前端测试、生产构建和 Rust 检查。

```bash
node --test
npm run build
cd src-tauri
cargo check
cargo test
```

回到项目根目录，按当前操作系统选择打包命令。

```bash
# macOS
npm run tauri build -- --bundles app,dmg

# Windows
npm run tauri build -- --bundles nsis,msi
```

默认输出目录为 `src-tauri/target/release/bundle/`。显式指定 `--target` 时，产物位于 `src-tauri/target/<target>/release/bundle/`。

本仓库的 [发布工作流](.github/workflows/release.yml) 仅由 `v*` 标签推送或手动运行触发。macOS 和 Windows 构建任务各有 30 分钟执行时限，macOS 产物上传前会校验应用签名和磁盘镜像。两个任务全部成功后，工作流将安装包汇入同一份 GitHub Release 草稿。

### 源码导航

| 位置 | 用途 |
| --- | --- |
| [App.tsx](src/App.tsx) | 项目配置、项目切换和本地发布界面 |
| [CloudBuild.tsx](src/components/CloudBuild.tsx) · [PipelineTrack.tsx](src/components/PipelineTrack.tsx) | 云端操作和两种模式共用的五节点组件 |
| [cloudBuild.ts](src/utils/cloudBuild.ts) · [cloudStages.ts](src/utils/cloudStages.ts) | 上传确认、构建轮询和任务状态映射 |
| [upload_code](src-tauri/src/upload_code) · [cloud_build](src-tauri/src/cloud_build) | Git 提交过滤、标签推送、工作流模板和 Actions 查询 |
| [runner.rs](src-tauri/src/runner.rs) · [vault.rs](src-tauri/src/vault.rs) | 本地引擎执行与系统凭据存取 |
| [git_history](src-tauri/src/git_history) | Git 历史查询与本地回退 |

## 许可证

MIT License
