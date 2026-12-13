# 项目规则

- 技术栈锁定为 Tauri v2、Rust、React、TypeScript 与 Tailwind CSS，可使用 Vite 作为构建工具；不得引入无关框架或替换既定技术栈。
- 每次只修改当前任务涉及的文件，不重构无关代码，不顺带扩大任务范围。
- Token、密钥等凭据禁止明文写入 YAML、仓库、日志或前端持久化存储，必须使用操作系统钥匙串或系统凭据管理器保存，运行时按需读取。
- 每次修改 Rust 代码后必须执行 `cargo check` 并通过；若本机缺少 Rust/cargo 环境或验证无法完成，必须如实报告无法验证，不得声称已经通过。
- 基础功能包括文件对话框（`@tauri-apps/plugin-dialog` + `tauri-plugin-dialog` v2，capabilities 仅 `core:default` 与 `dialog:allow-open/save/message`，不开放通用 fs）；`jreleaser.yml` 读写走后端 `read_project_config/write_project_config`（固定文件名、目录钳制，见 `src-tauri/src/config_io.rs`）；项目页真实表单 + js-yaml 实时生成/回填 YAML（含 checksum 顶层区块、分发 key 固定 app、release.github 用真实字段 name 而非 repo，产物区可选留空）；流水线页双模式 Tab：云端自动打包（①上传代码 → ②打标签触发双端构建，状态与本地引擎隔离）+ 本地引擎发布（5 节点 + Dry-Run/正式发布按钮（正式发布需二次确认）+ 可折叠日志 + `src/utils/errorTranslator.ts` 中文诊断）；新建仓库可见性下拉仅在目标仓库不存在时显示；四页经 App 层共享 projectDir。支持拖入产物，签名与公告高级配置仍未接入。云端打包：`.github/workflows/release.yml` 跨平台自动打包（macOS + Windows → 同一 Draft release），上传前做签名完整性校验；一键上传代码走 `upload_code.rs`（自动提交默认含未跟踪文件，远端冲突只拦截）；内置引擎下载优先 `node scripts/download-jreleaser.mjs`（CI 与 Windows 首选，本地 Unix 的 `.sh` 保留备用）。
- 页面文案必须与实际功能状态一致；未接入的功能应明确标记为待接入或规划中，不得提供模拟成功反馈或无功能的操作按钮。
- 按当前任务要求执行必要的构建与检查验证；验证后清理本任务产生的构建产物与临时文件。二进制资源通常不提交 git（如已加入 .gitignore 忽略），下载脚本负责可复现拉取。

## v0.3.0 版本历史与回退

- `src/components/GitHistory.tsx` 调用 `src-tauri/src/git_history.rs` 的 `get_git_graph`、`get_commit_files` 和 `rollback_to_commit`。图谱按拓扑顺序返回，默认界面读取 100 条。保持 `src/utils/gitGraph.ts` 与 CSS 行高一致（68px）。合并提交按第一父提交展示变更。切换项目时按会话重挂载并丢弃过期响应。
- `git_history/rollback.rs` 只操作所选仓库根目录。默认安全回退以原 HEAD 为父、目标文件树为内容创建新提交。仅在用户二次确认后执行高危硬重置。禁止自动推送。执行前复核分支、HEAD 和工作区，拦截未完成的 Git 操作及忽略文件覆盖风险。
- 有改动时必须先取得备份授权，执行 `git stash push -u` 后再检查工作区。备份后即使回退失败也要展示 stash SHA。回退后重新读取磁盘配置，保留未保存的表单并继续执行磁盘变更检查。回退测试只使用临时 Git 仓库。

## v0.3.0 应用设置与迁移

- `src/main.tsx` 在 React 挂载前初始化 `src/utils/studioState.ts`。仅当 `read_studio_state` 确认文件不存在时，从旧 localStorage 迁移 recentProjects、currentProjectDir、locale、appearance，分别写入 recentProjects、activeProjectDir、language、theme。保留旧记录，恢复项目时不重写列表。
- `src-tauri/src/studio_state.rs` 固定读写 `app_config_dir()/studio-state.json`。前端顺序写入，后端互斥、同目录临时文件同步后原子替换。首次初始化禁止覆盖已有文件。读取失败、格式损坏或出现未知字段时禁止用默认值覆盖。扩展字段时需同时更新前后端结构并测试旧文件迁移。
- 固定 `tauri.conf.json` 的 identifier 和 `vault.rs` 的 SERVICE 为 `com.jreleaser.desktop`。凭据只进系统凭据库。覆盖安装保留应用配置目录。
- 验证时在 src-tauri 下执行 `cargo check` 和 `cargo test`，在根目录执行 `node --test`（Node 22.18+ 或 24）和 `npm run build`。
