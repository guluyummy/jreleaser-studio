# 项目规则

- 技术栈锁定为 Tauri v2、Rust、React、TypeScript 与 Tailwind CSS，可使用 Vite 作为构建工具；不得引入无关框架或替换既定技术栈。
- 每次只修改当前任务涉及的文件，不重构无关代码，不顺带扩大任务范围。
- Token、密钥等凭据禁止明文写入 YAML、仓库、日志或前端持久化存储，必须使用操作系统钥匙串或系统凭据管理器保存，运行时按需读取。
- 每次修改 Rust 代码后必须执行 `cargo check` 并通过；若本机缺少 Rust/cargo 环境或验证无法完成，必须如实报告无法验证，不得声称已经通过。
- 当前范围（第 2 步）：内置 JReleaser standalone 运行时（`scripts/download-jreleaser.sh` 下载展平至 `src-tauri/resources/jreleaser/`，Tauri bundled resources 打包，二进制本身不提交仓库）；基于 keyring 的系统钥匙串凭证读写（`save_secret/get_secret/delete_secret`，前端仅见脱敏值）；Rust 子进程 runner（`check_engine/run_release`，逐行日志经 `jreleaser-log` 事件推送）；前端密钥页最小表单与流水线页引擎检测。产物选择/拖入、配置生成复杂表单、正式发布操作按钮仍未接入，不得提前声称完成。
- 页面文案必须与实际功能状态一致；未接入的功能应明确标记为待接入或规划中，不得提供模拟成功反馈或无功能的操作按钮。
- 按当前任务要求执行必要的构建与检查验证；验证后清理本任务产生的构建产物与临时文件。二进制资源通常不提交 git（如已加入 .gitignore 忽略），下载脚本负责可复现拉取。
