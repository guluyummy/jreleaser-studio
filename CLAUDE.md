# 项目规则

- 技术栈锁定为 Tauri v2、Rust、React、TypeScript 与 Tailwind CSS，可使用 Vite 作为构建工具；不得引入无关框架或替换既定技术栈。
- 每次只修改当前任务涉及的文件，不重构无关代码，不顺带扩大任务范围。
- Token、密钥等凭据禁止明文写入 YAML、仓库、日志或前端持久化存储，必须使用操作系统钥匙串或系统凭据管理器保存，运行时按需读取。
- 每次修改 Rust 代码后必须执行 `cargo check` 并通过；若本机缺少 Rust/cargo 环境或验证无法完成，必须如实报告无法验证，不得声称已经通过。
- 当前范围（第 3 步）：在第 2 步基础上接入——文件对话框（`@tauri-apps/plugin-dialog` + `tauri-plugin-dialog` v2，capabilities 仅 `core:default` 与 `dialog:allow-open/save/message`，不开放通用 fs）；`jreleaser.yml` 读写走后端 `read_project_config/write_project_config`（固定文件名、目录钳制，见 `src-tauri/src/config_io.rs`）；项目页真实表单 + js-yaml 实时生成/回填 YAML（含 checksum 顶层区块、分发 key 固定 app、release.github 用真实字段 name 而非 repo）；流水线页 5 节点 + Dry-Run/正式发布按钮（正式发布需二次确认）+ 可折叠日志 + `src/utils/errorTranslator.ts` 中文诊断；三页经 App 层共享 projectDir。拖入产物、签名/公告高级配置仍未做。云端打包（第 5 步）：`.github/workflows/release.yml` 跨平台自动打包（macOS + Windows → 同一 Draft release）；内置引擎下载优先 `node scripts/download-jreleaser.mjs`（CI 与 Windows 首选，本地 Unix 的 `.sh` 保留备用）。
- 页面文案必须与实际功能状态一致；未接入的功能应明确标记为待接入或规划中，不得提供模拟成功反馈或无功能的操作按钮。
- 按当前任务要求执行必要的构建与检查验证；验证后清理本任务产生的构建产物与临时文件。二进制资源通常不提交 git（如已加入 .gitignore 忽略），下载脚本负责可复现拉取。
