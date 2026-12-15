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
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum WorkflowKind {
    Tauri,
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

impl Default for WorkflowKind {
    fn default() -> Self {
        WorkflowKind::Generic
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
/// （`v*` 标签 + `workflow_dispatch`，双平台 matrix，构建后上传 artifact，
/// 再汇到同一个 Release 草稿）。签名/公证等可选能力只写注释，不虚构
/// 必须配置的 secrets。
const TAURI_TEMPLATE: &str = r#"# Tauri 云端打包工作流（由 JReleaser Studio 生成）
# 触发：推送 v* 标签（如 v0.1.0）自动打包；也可在 Actions 页面手动触发。
# 流程：macOS / Windows 双平台矩阵并行构建 Tauri 安装包，各自上传为
# artifact；全部成功后汇到同一个 GitHub Release 草稿，人工复核后再发布。
#
# 可选配置（按需启用，本工作流默认不依赖任何额外 secrets）：
# - 代码签名 / 公证：如需对 macOS 应用签名或做 Apple 公证，请在仓库
#   Settings → Secrets 中自行配置对应凭据（例如 APPLE_* 系列），
#   并在构建步骤中通过 env 注入；切勿把密钥明文写进本文件。
# - Windows 签名：如需给安装包签名，同样通过 secrets 注入证书，勿写进仓库。
name: Release

on:
  push:
    tags:
      - "v*"
  workflow_dispatch:

permissions:
  contents: read

concurrency:
  group: release-${{ github.ref }}
  cancel-in-progress: false

jobs:
  build:
    name: Build (${{ matrix.platform }})
    strategy:
      fail-fast: false
      matrix:
        include:
          - platform: macos-latest
            args: --bundles app,dmg
          - platform: windows-latest
            args: --bundles nsis,msi
    runs-on: ${{ matrix.platform }}
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 20
          cache: npm
      - uses: dtolnay/rust-toolchain@stable
        with:
          targets: ${{ matrix.platform == 'macos-latest' && 'aarch64-apple-darwin' || '' }}
      - uses: Swatinem/rust-cache@v2
        with:
          workspaces: src-tauri
      - run: npm ci
      # TODO: 如项目没有 package.json / tauri CLI 脚本，请按实际命令调整。
      - name: Build Tauri bundles (macOS / Windows)
        run: npm run tauri build -- ${{ matrix.args }}
      - name: Collect installers
        shell: bash
        run: |
          set -euo pipefail
          bundle=src-tauri/target/release/bundle
          mkdir -p release-bundles
          if [[ $RUNNER_OS == macOS ]]; then
            cp "$bundle"/dmg/*.dmg release-bundles/
          else
            cp "$bundle"/nsis/*.exe "$bundle"/msi/*.msi release-bundles/
          fi
      - uses: actions/upload-artifact@v4
        with:
          name: installers-${{ matrix.platform }}
          path: release-bundles/*
          overwrite: true
          if-no-files-found: error
          retention-days: 7

  release:
    name: Draft release
    needs: build
    runs-on: ubuntu-latest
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
          GH_TOKEN: ${{ github.token }}
          GH_REPO: ${{ github.repository }}
        run: |
          set -euo pipefail
          tag=$GITHUB_REF_NAME
          if [[ $GITHUB_EVENT_NAME == workflow_dispatch ]]; then
            tag="v0.1.0-dev.${GITHUB_SHA:0:7}"
          fi
          shopt -s nullglob
          assets=()
          for ext in dmg exe msi; do
            files=(installers/*."$ext")
            (( ${#files[@]} )) || { echo "::error::Missing .$ext installer"; exit 1; }
            assets+=("${files[@]}")
          done
          if draft=$(gh release view "$tag" --json isDraft --jq .isDraft); then
            [[ $draft == true ]] || { echo '::error::Release already published'; exit 1; }
            gh release upload "$tag" "${assets[@]}" --clobber
          else
            flags=(--draft)
            if [[ $tag == *-* ]]; then flags+=(--prerelease); fi
            gh release create "$tag" --target "$GITHUB_SHA" "${flags[@]}" \
              --title "Release $tag" --notes "自动打包草稿，请人工复核后再发布。" "${assets[@]}"
          fi
"#;

/// 通用版模板：只做标签触发与占位说明，不假装能完成构建。
/// 若需发布 Release，请把 permissions 改为 `contents: write`
/// （或只在发布 job 上给 `contents: write`，见上）。
const GENERIC_TEMPLATE: &str = r#"# 通用云端打包工作流模板（由 JReleaser Studio 生成，未检测到 Tauri 项目）
# 触发：推送 v* 标签（如 v0.1.0）自动运行；也可在 Actions 页面手动触发。
# 这里只有占位步骤，不能直接完成构建或发布，请按项目实际打包方式补齐。
name: Release

on:
  push:
    tags:
      - "v*"
  workflow_dispatch:

# 默认只读：占位构建不需要写仓库。
# 若要创建 GitHub Release，请改为 `contents: write`，
# 或像本项目 release.yml 那样只在发布 job 上授予 write。
permissions:
  contents: read

concurrency:
  group: release-${{ github.ref }}
  cancel-in-progress: false

jobs:
  build:
    name: Build
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      # TODO: 替换为真实构建命令（如 npm run build / cargo build 等）。
      - name: Build (placeholder)
        run: |
          echo "::warning::TODO 替换为真实构建命令"
          echo "tag: $GITHUB_REF_NAME"
      # TODO: 构建完成后用 actions/upload-artifact 上传产物，
      # 并（可选）用 softprops/action-gh-release 或 gh CLI 创建 Release 草稿。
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

    if let Err(_) = file
        .write_all(content.as_bytes())
        .and_then(|_| file.sync_all())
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
