# JReleaser Studio 产品需求

## 产品目标

面向 macOS 与 Windows 的 JReleaser 桌面发布工具，以 Tauri v2、Rust、React、TypeScript 与 Tailwind CSS 构建。

## MVP 范围

- 选择或拖入产物目录，识别并展示待发布文件。
- 使用表单生成标准 `jreleaser.yml`，覆盖项目、发行版本与 GitHub 发布所需配置。
- GitHub Token 存入系统钥匙串或系统凭据管理器，运行时读取，禁止以明文写入 YAML、日志或仓库。
- 支持 Dry-run 验证与正式发布，明确显示执行状态与错误。
- 可视化流水线日志展示阶段、进度及执行输出，并隐藏敏感内容。

## 本轮交付

本轮交付桌面应用外壳与前端布局，提供中文导航“项目配置”“密钥管理”“发布流水线”，点击后切换对应占位页。页面准确展示功能尚待接入的状态。仅包含 Tauri 必需的 Rust 入口。

本轮不实现产物选择或拖入、配置生成表单、密钥读写、发布引擎、Dry-run、发布操作及真实流水线日志，不提供模拟成功反馈或无功能的操作按钮。

## 后续架构

后续在应用中内置 JReleaser standalone 发行包，由 Rust 子进程执行，接入标准输入输出、生命周期管理与错误处理。macOS 与 Windows 分别验证资源打包、运行依赖、凭据存储及进程行为。

## 本轮验收

- `npm install`、`npx tsc --noEmit`、`npm run build` 可执行并通过。
- 每次 Rust 修改后执行 `cargo check`，缺少工具链时记录实际失败结果。
- 尝试 `npm run tauri dev`，仅在确认真实窗口后认定桌面启动通过。
- 三项中文导航可切换，布局适配窗口缩放，状态文案与实际功能一致。
