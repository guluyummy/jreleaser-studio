//! 上传代码：把项目目录的改动自动提交并推送到 origin。
//!
//! - 默认包含未跟踪文件，过滤安装包和至少 50 MiB 的文件。
//! - 仅补齐缺失的 Git 身份，用户确认同步后才允许变基。
//! - 不强推，远端再次前进时保留本地提交并重新提示。
//! - Token 只从钥匙串读取，注入子进程环境变量，不进 URL、参数、配置或日志。
//! - 空提交策略：工作区干净时不创建空提交（直接进入体检/推送，幂等可重复点）。

use std::path::Path;

type UploadResult<T> = Result<T, &'static str>;

#[derive(Debug, serde::Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct UploadCodeResult {
    pub status: String,
    pub branch: String,
    pub committed: bool,
    pub commit: Option<String>,
    pub pushed: bool,
    pub remote: String,
    pub excluded_files: Vec<String>,
    pub ignored_artifacts: Vec<String>,
}

mod git;
mod identity;
mod sync;

#[derive(Default)]
struct UploadOptions<'a> {
    identity_name: Option<&'a str>,
    identity_email: Option<&'a str>,
    sync_remote: bool,
}

#[cfg(test)]
mod tests;

async fn execute(
    project_dir: &str,
    owner: &str,
    repo: &str,
    message: Option<&str>,
    include_untracked: bool,
    exclude_artifacts: bool,
    options: UploadOptions<'_>,
    read_secret: impl FnOnce() -> Result<Option<String>, String>,
) -> UploadResult<UploadCodeResult> {
    use crate::repo_setup::{
        git::Origin, remote_https_url, token_is_plausible, validate_owner_repo,
    };

    let (owner, repo) = (owner.trim(), repo.trim());
    if !validate_owner_repo(owner, repo) || project_dir.trim().is_empty() {
        return Err("invalid_input");
    }
    let message = message.unwrap_or("").trim().to_owned();
    if message.chars().count() > 200 {
        return Err("invalid_input");
    }
    let dir = Path::new(project_dir)
        .canonicalize()
        .map_err(|_| "invalid_project")?;
    if !dir.join(".git").exists() {
        return Err("invalid_project");
    }

    let token = read_secret()
        .map_err(|_| "token_missing")?
        .ok_or("token_missing")?;
    if !token_is_plausible(&token) {
        return Err("token_missing");
    }
    let token = token.trim().to_owned();
    let remote = remote_https_url(owner, repo);

    // 1) 本地体检：origin 必须对应目标仓库，分支必须未分离（并行执行，保持错误优先级）。
    let (origin_res, branch_res) = tokio::join!(
        crate::repo_setup::git::origin(&dir, owner, repo),
        git::current_branch(&dir),
    );
    match origin_res.map_err(|_| "git_failed")? {
        Origin::Absent => return Err("origin_missing"),
        Origin::Mismatch => return Err("origin_mismatch"),
        Origin::Matches => (),
    }
    upload_to(
        &dir,
        branch_res?,
        remote,
        &token,
        &message,
        include_untracked,
        exclude_artifacts,
        options,
    )
    .await
}

async fn upload_to(
    dir: &Path,
    branch: String,
    remote: String,
    token: &str,
    message: &str,
    include_untracked: bool,
    exclude_artifacts: bool,
    options: UploadOptions<'_>,
) -> UploadResult<UploadCodeResult> {
    use git::SyncState;
    // 合并、变基或备份恢复留下冲突时，不能通过 add -A 把冲突标记提交出去。
    if !git::read(dir, &["ls-files", "-u", "-z"]).await?.is_empty() {
        return Err("sync_conflict");
    }
    // 在网络预检之前处理身份，离线时也能通过表单完成本地配置。
    identity::ensure(dir, token, options.identity_name, options.identity_email).await?;
    let state = git::fetch_sync_state(dir, &branch, &remote, token).await?;
    match state {
        SyncState::InSync | SyncState::NoRemote => (),
        SyncState::Behind | SyncState::Diverged if options.sync_remote => {
            sync::pull(dir, &branch, &remote, token).await?;
        }
        SyncState::Behind => return Err("behind"),
        SyncState::Diverged => return Err("diverged"),
    }
    if git::current_branch(dir).await? != branch {
        return Err("detached");
    }
    // 4) 自动提交改动（默认 add -A 包含未跟踪文件；被忽略文件不受影响）。
    //    干净时不建空提交。
    let committed = git::commit_all(dir, message, include_untracked, exclude_artifacts)
        .await
        .map_err(|e| {
            if e == "identity" {
                "identity_required"
            } else {
                e
            }
        })?;
    let head = git::head_sha(dir).await?.ok_or("empty")?;
    // 5) 推送：推送前复检远端（拦截提交动作之后远端又前进的情况），
    //    远端拒绝同样只报错不留副作用，本地提交保留，用户处理后可重试。
    git::push(dir, &branch, &remote, token, committed, Some(&head)).await?;
    Ok(UploadCodeResult {
        status: "ok".to_string(),
        branch,
        committed,
        commit: Some(head),
        pushed: true,
        remote,
        excluded_files: Vec::new(),
        ignored_artifacts: Vec::new(),
    })
}

/// 只读预览：分支、工作区干净与否、当前 HEAD，不做任何改动、不读 Token。
#[tauri::command]
pub async fn check_upload_code(
    project_dir: String,
    owner: String,
    repo: String,
    include_ignored: Option<bool>,
) -> Result<UploadCodeResult, String> {
    use crate::repo_setup::{git::Origin, validate_owner_repo};
    let (owner, repo) = (owner.trim().to_string(), repo.trim().to_string());
    if !validate_owner_repo(&owner, &repo) || project_dir.trim().is_empty() {
        return Err("invalid_input".to_string());
    }
    let dir = Path::new(&project_dir)
        .canonicalize()
        .map_err(|_| "invalid_project".to_string())?;
    if !dir.join(".git").exists() {
        return Err("invalid_project".to_string());
    }
    let want_ignored = include_ignored.unwrap_or(true);
    let (origin_res, branch_res, status_res, head_res) = tokio::join!(
        crate::repo_setup::git::origin(&dir, &owner, &repo),
        git::current_branch(&dir),
        git::upload_preview(&dir, want_ignored),
        git::head_sha(&dir),
    );
    match origin_res.map_err(|_| "git_failed".to_string())? {
        Origin::Absent => return Err("origin_missing".to_string()),
        Origin::Mismatch => return Err("origin_mismatch".to_string()),
        Origin::Matches => (),
    }
    let branch = branch_res.map_err(String::from)?;
    let status = status_res.map_err(String::from)?;
    let head = head_res.map_err(String::from)?;
    Ok(UploadCodeResult {
        status: if status.clean {
            "clean".to_string()
        } else {
            "dirty".to_string()
        },
        branch,
        excluded_files: status.excluded,
        ignored_artifacts: status.ignored,
        committed: false,
        commit: head,
        pushed: false,
        remote: crate::repo_setup::remote_https_url(&owner, &repo),
    })
}

#[tauri::command]
pub async fn upload_code(
    project_dir: String,
    owner: String,
    repo: String,
    message: Option<String>,
    include_untracked: Option<bool>,
    exclude_artifacts: Option<bool>,
    identity_name: Option<String>,
    identity_email: Option<String>,
    sync_remote: Option<bool>,
) -> Result<UploadCodeResult, String> {
    // 防止重复点击或多个窗口交错操作索引与同步备份。
    static UPLOAD: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
    let _guard = UPLOAD.try_lock().map_err(|_| "git_failed".to_string())?;
    execute(
        &project_dir,
        &owner,
        &repo,
        message.as_deref(),
        include_untracked.unwrap_or(true),
        exclude_artifacts.unwrap_or(true),
        UploadOptions {
            identity_name: identity_name.as_deref(),
            identity_email: identity_email.as_deref(),
            sync_remote: sync_remote.unwrap_or(false),
        },
        crate::vault::read_secret,
    )
    .await
    .map_err(String::from)
}
