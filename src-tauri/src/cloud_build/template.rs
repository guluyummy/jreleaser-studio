// 云端打包工作流模板生成（见模块体）：为项目生成
// `.github/workflows/release.yml`，禁止覆盖，中间目录防 symlink 逃逸；
// 错误短码：`invalid_input`、`invalid_project`、`unsafe_path`、
// `workflow_exists`、`template_failed`。
//
// 注意：这里刻意不用 `//!`，以便本文件既可作为 `mod template` 模块、
// 也可被 `cloud_build/tests.rs` 用 `include!` 临时引入测试。
// 目标路径严格为 `<root>/.github/workflows/release.yml`，沿途
// `.github` / `workflows` 若已存在，必须是真实目录（非 symlink）且
// canonicalize 后仍在项目根内；`create_new(true)` 原子新建防竞态。
// 智能模板：`<root>/src-tauri/tauri.conf.json` 存在则 Tauri 版；
// 否则若 canonical root 的某个父级包含该文件，允许在那个父级生成
// （空白子目录场景），但不得跨越 Git 仓库边界。

use std::fs::{self, OpenOptions};
use std::io::{self, Write};
use std::path::{Path, PathBuf};

/// 模板种类，序列化为短码 `"tauri"` / `"generic"`。
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum WorkflowKind {
    Tauri,
    #[default]
    Generic,
}

/// 与 `&str` 比较时按短码比对，方便调用方随手写 `kind == "tauri"`。
impl PartialEq<&str> for WorkflowKind {
    fn eq(&self, other: &&str) -> bool {
        self.as_str() == *other
    }
}

impl WorkflowKind {
    /// 短码字符串：`"tauri"` 或 `"generic"`，与序列化结果一致。
    pub fn as_str(&self) -> &'static str {
        match self {
            WorkflowKind::Tauri => "tauri",
            WorkflowKind::Generic => "generic",
        }
    }
}

/// 生成结果。字段用 camelCase 序列化（`workflowPath` / `kind`）。
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkflowTemplate {
    /// 生成文件的路径（基于 canonical 项目根的绝对路径）。
    pub workflow_path: String,
    /// 模板种类：`"tauri"` 或 `"generic"`。
    pub kind: WorkflowKind,
}

/// 固定相对路径段：`.github/workflows/release.yml`。
const WORKFLOW_RELATIVE: [&str; 3] = [".github", "workflows", "release.yml"];

/// Tauri 版模板：贴合本项目 `.github/workflows/release.yml` 的核心做法
/// （`v*` 标签 + `workflow_dispatch`，独立平台任务，构建后上传 artifact，
/// 再汇到同一个 Release 草稿）。签名/公证等可选能力只写注释，不虚构
/// 必须配置的 secrets。
const TAURI_TEMPLATE: &str = r#"# Tauri 云端打包工作流（由 JReleaser Studio 生成）
# 触发：推送 v* 标签（如 v0.1.0）自动打包；也可在 Actions 页面手动触发。
# 流程：macOS / Windows 按所选平台并行构建 Tauri 安装包，各自上传为
# artifact；所选任务全部成功后汇到同一个 GitHub Release 草稿，人工复核后再发布。
#
# 可选配置（按需启用，本工作流默认不依赖任何额外 secrets）：
# - 代码签名 / 公证：如需对 macOS 应用签名或做 Apple 公证，请在仓库
#   Settings → Secrets 中自行配置对应凭据（例如 APPLE_* 系列），
#   并在构建步骤中通过 env 注入；切勿把密钥明文写进本文件。
# - Windows 签名：如需给安装包签名，同样通过 secrets 注入证书，勿写进仓库。
name: Release
run-name: ${{ inputs.request_id && format('JRS {0} {1}', inputs.target, inputs.request_id) || format('Release {0}', inputs.version || github.ref_name) }}

on:
  push:
    tags:
      - "v*"
  workflow_dispatch:
    inputs:
      target:
        description: 构建平台
        type: choice
        options: [all, windows, macos]
        default: all
        required: true
      version:
        description: 发布标签（含 v 前缀，留空使用开发版本）
        type: string
        required: false
      expected_sha:
        description: 预期的完整提交 SHA（留空使用当前提交）
        type: string
        required: false
      request_id:
        description: 用于关联本次构建的唯一请求 ID
        type: string
        required: false

permissions:
  contents: read

concurrency:
  group: release-${{ inputs.version || (github.event_name == 'push' && github.ref_name) || format('v0.1.0-dev.{0}', github.sha) }}
  cancel-in-progress: false

jobs:
  sha_mismatch:
    if: inputs.expected_sha && inputs.expected_sha != github.sha
    runs-on: ubuntu-latest
    steps:
      - run: |
          echo '::error::The selected ref no longer matches expected_sha. Refresh and retry.'
          exit 1

  macos:
    if: (github.event_name == 'push' || inputs.target == 'all' || inputs.target == 'macos') && (!inputs.expected_sha || inputs.expected_sha == github.sha)
    runs-on: macos-latest
    timeout-minutes: 30
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 20
          cache: npm
      - uses: dtolnay/rust-toolchain@stable
      - uses: Swatinem/rust-cache@v2
        with:
          workspaces: src-tauri
      - run: npm ci
      # TODO: 如项目没有 package.json / tauri CLI 脚本，请按实际命令调整。
      - name: Build Tauri bundles
        run: npm run tauri build -- --bundles app,dmg

      - name: Collect installers
        shell: bash
        run: |
          set -euo pipefail
          bundle=src-tauri/target/release/bundle
          mkdir -p release-bundles
          cp "$bundle"/dmg/*.dmg release-bundles/
      - uses: actions/upload-artifact@v4
        with:
          name: installers-macos
          path: release-bundles/*
          overwrite: true
          if-no-files-found: error
          retention-days: 7

  windows:
    if: (github.event_name == 'push' || inputs.target == 'all' || inputs.target == 'windows') && (!inputs.expected_sha || inputs.expected_sha == github.sha)
    runs-on: windows-latest
    timeout-minutes: 30
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 20
          cache: npm
      - uses: dtolnay/rust-toolchain@stable
      - uses: Swatinem/rust-cache@v2
        with:
          workspaces: src-tauri
      - run: npm ci
      # TODO: 如项目没有 package.json / tauri CLI 脚本，请按实际命令调整。
      - name: Build Tauri bundles
        run: npm run tauri build -- --bundles nsis,msi

      - name: Collect installers
        shell: bash
        run: |
          set -euo pipefail
          bundle=src-tauri/target/release/bundle
          mkdir -p release-bundles
          cp "$bundle"/nsis/*.exe "$bundle"/msi/*.msi release-bundles/
      - uses: actions/upload-artifact@v4
        with:
          name: installers-windows
          path: release-bundles/*
          overwrite: true
          if-no-files-found: error
          retention-days: 7

  release:
    needs: [macos, windows]
    if: >-
      !cancelled() &&
      ((inputs.target == 'windows' && needs.macos.result == 'skipped') || needs.macos.result == 'success') &&
      ((inputs.target == 'macos' && needs.windows.result == 'skipped') || needs.windows.result == 'success')
    runs-on: ubuntu-latest
    timeout-minutes: 30
    permissions:
      contents: write
    steps:
      - uses: actions/download-artifact@v4
        with:
          pattern: installers-*
          merge-multiple: true
          path: installers
      - name: Create draft release
        env:
          VERSION: ${{ inputs.version }}
          TARGET: ${{ inputs.target || 'all' }}
          GH_TOKEN: ${{ github.token }}
          GH_REPO: ${{ github.repository }}
        run: |
          set -euo pipefail
          tag=$GITHUB_REF_NAME
          if [[ $GITHUB_EVENT_NAME == workflow_dispatch ]]; then
            tag="${VERSION:-v0.1.0-dev.$GITHUB_SHA}"
            if [[ ! $tag =~ ^v[A-Za-z0-9][A-Za-z0-9._+-]{0,199}$ || $tag == *..* || $tag == *. || $tag == *.lock ]]; then
              echo '::error::Invalid version tag'
              exit 1
            fi
          fi
          extensions=()
          if [[ $TARGET != windows ]]; then extensions+=(dmg); fi
          if [[ $TARGET != macos ]]; then extensions+=(exe msi); fi
          shopt -s nullglob
          assets=()
          for ext in "${extensions[@]}"; do
            files=(installers/*."$ext")
            (( ${#files[@]} )) || { echo "::error::Missing .$ext installer"; exit 1; }
            assets+=("${files[@]}")
          done
          if metadata=$(gh release view "$tag" --json isDraft,targetCommitish --jq '[.isDraft, .targetCommitish] | @tsv' 2>&1); then
            IFS=$'	' read -r draft commit <<< "$metadata"
            [[ $draft == true ]] || { echo '::error::Release already published'; exit 1; }
            if [[ ! $commit =~ ^[0-9a-fA-F]{40}$ || $commit != "$GITHUB_SHA" ]]; then
              echo '::error::Draft source SHA is unknown or differs from this build'
              exit 1
            fi
            gh release upload "$tag" "${assets[@]}" --clobber
          elif [[ $metadata == 'release not found' ]]; then
            flags=(--draft)
            if [[ $tag == *-* ]]; then flags+=(--prerelease); fi
            gh release create "$tag" --target "$GITHUB_SHA" "${flags[@]}" \
              --title "Release $tag" --notes "自动打包草稿，请人工复核后再发布。" "${assets[@]}"
          else
            echo '::error::Cannot verify existing release'
            exit 1
          fi
"#;

/// 通用版模板：按平台运行只读占位步骤，不假装能完成构建。
/// 若需发布 Release，请把 permissions 改为 `contents: write`
/// （或只在发布 job 上给 `contents: write`，见上）。
const GENERIC_TEMPLATE: &str = r#"# 通用云端打包工作流模板（由 JReleaser Studio 生成，未检测到 Tauri 项目）
# 触发：推送 v* 标签（如 v0.1.0）自动运行；也可在 Actions 页面手动触发。
# 这里只有占位步骤，不能直接完成构建或发布，请按项目实际打包方式补齐。
name: Release
run-name: ${{ inputs.request_id && format('JRS {0} {1}', inputs.target, inputs.request_id) || format('Release {0}', inputs.version || github.ref_name) }}

on:
  push:
    tags:
      - "v*"
  workflow_dispatch:
    inputs:
      target:
        description: 构建平台
        type: choice
        options: [all, windows, macos]
        default: all
        required: true
      version:
        description: 发布标签（含 v 前缀，留空使用开发版本）
        type: string
        required: false
      expected_sha:
        description: 预期的完整提交 SHA（留空使用当前提交）
        type: string
        required: false
      request_id:
        description: 用于关联本次构建的唯一请求 ID
        type: string
        required: false

permissions:
  contents: read

concurrency:
  group: release-${{ inputs.version || (github.event_name == 'push' && github.ref_name) || format('v0.1.0-dev.{0}', github.sha) }}
  cancel-in-progress: false

jobs:
  sha_mismatch:
    if: inputs.expected_sha && inputs.expected_sha != github.sha
    runs-on: ubuntu-latest
    steps:
      - run: |
          echo '::error::The selected ref no longer matches expected_sha. Refresh and retry.'
          exit 1

  macos:
    if: (github.event_name == 'push' || inputs.target == 'all' || inputs.target == 'macos') && (!inputs.expected_sha || inputs.expected_sha == github.sha)
    runs-on: macos-latest
    timeout-minutes: 30
    steps:
      - uses: actions/checkout@v4
      - name: Build (placeholder)
        run: echo "::warning::TODO 替换为真实构建命令"

  windows:
    if: (github.event_name == 'push' || inputs.target == 'all' || inputs.target == 'windows') && (!inputs.expected_sha || inputs.expected_sha == github.sha)
    runs-on: windows-latest
    timeout-minutes: 30
    steps:
      - uses: actions/checkout@v4
      - name: Build (placeholder)
        run: echo "::warning::TODO 替换为真实构建命令"
"#;

/// 生成 `<真实项目根>/.github/workflows/release.yml` 模板文件。
///
/// - `project_dir` trim 后非空，否则 `invalid_input`；
///   `canonicalize` 失败（不存在 / 非目录等）返回 `invalid_project`。
/// - 真实项目根：root 本身含 `src-tauri/tauri.conf.json` 时用 root；
///   否则沿父级链查找第一个含该文件的父级并用它（Typical 场景：用户
///   在空白子目录里点生成）；父级候选必须包含（在词法上是）canonical
///   root 的祖先，且 root 必须位于该候选内。找不到时用 root 走通用版。
/// - 已存在（任何形式）返回 `workflow_exists`，绝不覆盖。
pub fn generate_workflow_template(project_dir: &str) -> Result<WorkflowTemplate, &'static str> {
    generate_at(project_dir)
}

/// `generate_cloud_workflow_template` 的别名，方便命令层按用户要求的
/// 函数名直接引用。
#[allow(dead_code)]
pub fn generate_cloud_workflow_template(
    project_dir: &str,
) -> Result<WorkflowTemplate, &'static str> {
    generate_workflow_template(project_dir)
}

fn generate_at(project_dir: &str) -> Result<WorkflowTemplate, &'static str> {
    let trimmed = project_dir.trim();
    if trimmed.is_empty() {
        return Err("invalid_input");
    }
    let root = Path::new(trimmed)
        .canonicalize()
        .map_err(|_| "invalid_project")?;
    if !root.is_dir() {
        return Err("invalid_project");
    }

    let (target_root, kind) = resolve_target_root(&root);
    let target_file = target_root
        .join(WORKFLOW_RELATIVE[0])
        .join(WORKFLOW_RELATIVE[1])
        .join(WORKFLOW_RELATIVE[2]);

    // 提前拦下“已存在（含 symlink / 目录 / FIFO 等任何形式）”，
    // 避免对目录等路径做无谓的 mkdir；最终仍以 create_new 为准防竞态。
    // 纯探活错误（父链被普通文件堵住等）不在此误报，留到下面的逐级
    // 目录校验里按 `template_failed` 处理。
    if symlink_metadata_exists(&target_file) {
        return Err("workflow_exists");
    }

    // 沿途目录：已存在则验真目录、非 symlink 且 canonical 仍在 target_root 内；
    // 不存在则逐级新建；普通文件等中间路径错误归 template_failed。
    let mut current = target_root.clone();
    for segment in &WORKFLOW_RELATIVE[..2] {
        current.push(segment);
        match fs::symlink_metadata(&current) {
            Ok(metadata) => {
                if metadata.file_type().is_symlink() || !metadata.is_dir() {
                    // symlink 逃逸 / 中间路径被普通文件占据。
                    return Err(if metadata.file_type().is_symlink() {
                        "unsafe_path"
                    } else {
                        "template_failed"
                    });
                }
                let canonical = current.canonicalize().map_err(|_| "template_failed")?;
                if !canonical.starts_with(&target_root) || !canonical.is_dir() {
                    return Err("unsafe_path");
                }
                current = canonical;
            }
            Err(e) if e.kind() == io::ErrorKind::NotFound => {
                // 逐级新建；若并发已创建同名路径，create_dir 失败后复核：
                // 是 symlink → unsafe_path；是真实目录 → 继续；其余 → template_failed。
                if let Err(created) = fs::create_dir(&current) {
                    if created.kind() == io::ErrorKind::AlreadyExists {
                        let metadata =
                            fs::symlink_metadata(&current).map_err(|_| "template_failed")?;
                        if metadata.file_type().is_symlink() {
                            return Err("unsafe_path");
                        }
                        if !metadata.is_dir() {
                            return Err("template_failed");
                        }
                        let canonical = current.canonicalize().map_err(|_| "template_failed")?;
                        if !canonical.starts_with(&target_root) {
                            return Err("unsafe_path");
                        }
                        current = canonical;
                    } else {
                        return Err("template_failed");
                    }
                }
            }
            Err(_) => return Err("template_failed"),
        }
    }

    let content = if kind == WorkflowKind::Tauri {
        TAURI_TEMPLATE
    } else {
        GENERIC_TEMPLATE
    };

    let mut file = match OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&target_file)
    {
        Ok(file) => file,
        Err(e) if e.kind() == io::ErrorKind::AlreadyExists => return Err("workflow_exists"),
        Err(_) => return Err("template_failed"),
    };

    if file
        .write_all(content.as_bytes())
        .and_then(|_| file.sync_all())
        .is_err()
    {
        let _ = fs::remove_file(&target_file);
        return Err("template_failed");
    }
    drop(file);

    Ok(WorkflowTemplate {
        workflow_path: target_file.to_string_lossy().into_owned(),
        kind,
    })
}

/// 允许从子目录识别 Tauri 根，但不跨越仓库或 worktree 的 .git 边界。
fn resolve_target_root(root: &Path) -> (PathBuf, WorkflowKind) {
    for candidate in root.ancestors() {
        if candidate.join("src-tauri/tauri.conf.json").is_file() {
            return (candidate.to_path_buf(), WorkflowKind::Tauri);
        }
        match fs::symlink_metadata(candidate.join(".git")) {
            Err(e) if e.kind() == io::ErrorKind::NotFound => continue,
            _ => break,
        }
    }
    (root.to_path_buf(), WorkflowKind::Generic)
}

/// `symlink_metadata` 探活：存在（含悬空 symlink）返回 true；
/// NotFound 返回 false。其他错误（如父链被普通文件堵住）也返回 false，
/// 不在此误报 `workflow_exists`——交给逐级目录校验给出
/// `template_failed`，最终写入仍以 `create_new` 防竞态。
fn symlink_metadata_exists(path: &Path) -> bool {
    fs::symlink_metadata(path).is_ok()
}
