use super::UploadResult;
use crate::repo_setup::git::{command, HELPER};
use std::{
    path::Path,
    process::{Output, Stdio},
    time::Duration,
};
use tokio::{process::Command, time::timeout};

/// 远端同步状态：工作区体检之后、提交之前的“先拉后看”结果。
#[derive(Debug, PartialEq)]
pub(super) enum SyncState {
    /// 远端没有这个分支（首次推送场景），可以继续。
    NoRemote,
    /// 本地与远端一致，可以继续。
    InSync,
    /// 远端有本地没有的新提交：拦截，提示用户先同步。
    Behind,
    /// 两边各有对方没有的提交：拦截，提示用户先同步（绝不自动合并/变基）。
    Diverged,
}

const LARGE_FILE: u64 = 50 * 1024 * 1024;

pub(super) struct WorktreeStatus {
    pub clean: bool,
    pub excluded: Vec<String>,
    pub ignored: Vec<String>,
}

fn artifact(path: &str) -> bool {
    let name = path.to_ascii_lowercase();
    [".dmg", ".exe", ".msi", ".zip"]
        .iter()
        .any(|ext| name.ends_with(ext))
}

/// 带超时的 git 调用（60s，与仓库其他模块一致）。
pub(super) async fn run(cmd: &mut Command) -> UploadResult<Output> {
    timeout(Duration::from_secs(60), cmd.output())
        .await
        .map_err(|_| "git_failed")?
        .map_err(|_| "git_failed")
}

pub(super) async fn read(dir: &Path, args: &[&str]) -> UploadResult<String> {
    let out = run(local(dir).args(args)).await?;
    if !out.status.success() {
        return Err("git_failed");
    }
    String::from_utf8(out.stdout).map_err(|_| "git_failed")
}

/// 本地只读/提交命令：沿用项目 git 环境，但禁用 hooks，避免用户钩子
/// 干扰自动提交（退出码非零会被误判为提交失败）。
pub(super) fn local(dir: &Path) -> Command {
    let mut cmd = command(dir, false);
    cmd.env("GIT_NO_REPLACE_OBJECTS", "1")
        .env("GIT_NO_LAZY_FETCH", "1")
        .env("GIT_OPTIONAL_LOCKS", "0")
        .args([
            "-c",
            "core.fsmonitor=false",
            "-c",
            if cfg!(windows) {
                "core.hooksPath=NUL"
            } else {
                "core.hooksPath=/dev/null"
            },
        ]);
    cmd
}

/// 当前分支：分离 HEAD 时返回 `detached`，由调用方提示用户先切换分支。
pub(super) async fn current_branch(dir: &Path) -> UploadResult<String> {
    let branch = read(dir, &["symbolic-ref", "-q", "HEAD"])
        .await
        .map_err(|_| "detached")?;
    branch
        .strip_prefix("refs/heads/")
        .map(|s| s.trim_end_matches(['\r', '\n']).to_owned())
        .filter(|s| !s.is_empty())
        .ok_or("detached")
}

// 禁止重命名折叠，按 NUL 分隔，保留空格、换行和特殊字符。
async fn worktree_status(dir: &Path) -> UploadResult<WorktreeStatus> {
    let out = read(
        dir,
        &[
            "status",
            "--porcelain=v1",
            "-z",
            "--no-renames",
            "--untracked-files=all",
            "--ignore-submodules=none",
        ],
    )
    .await?;
    let mut excluded = Vec::new();
    for entry in out.split_terminator('\0') {
        let path = entry.get(3..).ok_or("git_failed")?;
        // D  是明确的暂存删除，空格 D 是普通工作区删除。MD/AD 仍有暂存对象。
        if entry.starts_with('D') || entry.starts_with(" D") {
            continue;
        }
        let deleted = entry.as_bytes()[1] == b'D';
        let large = if deleted {
            let size = read(dir, &["cat-file", "-s", &format!(":0:{path}")]).await?;
            size.trim().parse::<u64>().map_err(|_| "git_failed")? >= LARGE_FILE
        } else {
            let meta = std::fs::symlink_metadata(dir.join(path)).map_err(|_| "git_failed")?;
            meta.is_file() && meta.len() >= LARGE_FILE
        };
        if artifact(path) || large {
            excluded.push(path.to_owned());
        }
    }
    Ok(WorktreeStatus {
        clean: out.is_empty(),
        excluded,
        ignored: Vec::new(),
    })
}

pub(super) async fn upload_preview(
    dir: &Path,
    include_ignored: bool,
) -> UploadResult<WorktreeStatus> {
    if !include_ignored {
        return worktree_status(dir).await;
    }
    let (status_res, ignored_res) = tokio::join!(
        worktree_status(dir),
        read(
            dir,
            &[
                "ls-files",
                "-z",
                "--others",
                "--ignored",
                "--exclude-standard",
                "--",
                ":(icase)*.dmg",
                ":(icase)*.exe",
                ":(icase)*.msi",
                ":(icase)*.zip",
            ],
        )
    );
    let mut status = status_res?;
    let ignored = ignored_res?;
    status.ignored = ignored.split_terminator('\0').map(str::to_owned).collect();
    Ok(status)
}

// 使用匿名文件传递 NUL 分隔的路径，避免命令行长度限制。
fn input(bytes: &[u8]) -> UploadResult<Stdio> {
    use std::io::{Seek, Write};
    let mut file = tempfile::tempfile().map_err(|_| "git_failed")?;
    file.write_all(bytes)
        .and_then(|_| file.rewind())
        .map_err(|_| "git_failed")?;
    Ok(file.into())
}

fn allowed_paths(excluded: &[String]) -> Vec<u8> {
    let mut paths = String::from(".\0");
    for path in excluded {
        paths.push_str(&format!(":(top,exclude,literal){path}\0"));
    }
    paths.into_bytes()
}

// 真实暂存区可能已经含有安装包。用 HEAD 和允许的暂存差异构建独立提交索引，
// 被排除的暂存内容仍留在原索引。复查 Git 对象大小，覆盖扫描后文件变大的情况。
async fn filtered_index(
    dir: &Path,
    staged: &Path,
    index: &Path,
    excluded: &[String],
    expected: &super::Revision,
) -> UploadResult<()> {
    let out = run(local(dir).env("GIT_INDEX_FILE", staged).args([
        "diff",
        "--cached",
        "--raw",
        "--no-abbrev",
        "--no-renames",
        "-z",
    ]))
    .await?;
    if !out.status.success() {
        return Err("git_failed");
    }
    let raw = String::from_utf8(out.stdout).map_err(|_| "git_failed")?;
    let excluded_set: std::collections::HashSet<&str> =
        excluded.iter().map(String::as_str).collect();
    let mut fields = raw.split_terminator('\0');
    let mut updates = String::new();
    let mut blobs = String::new();
    while let Some(header) = fields.next() {
        let path = fields.next().ok_or("git_failed")?;
        let parts: Vec<_> = header.split_ascii_whitespace().collect();
        let [_, mode, _, oid, change] = parts.as_slice() else {
            return Err("git_failed");
        };
        if *change != "D" {
            if artifact(path) || excluded_set.contains(path) {
                continue;
            }
            if *mode != "160000" {
                blobs.push_str(oid);
                blobs.push('\n');
            }
        }
        updates.push_str(&format!("{mode} {oid}\t{path}\0"));
    }
    if !blobs.is_empty() {
        let sizes = run(local(dir)
            .args(["cat-file", "--batch-check=%(objectsize)"])
            .stdin(input(blobs.as_bytes())?))
        .await?;
        let text = String::from_utf8(sizes.stdout).map_err(|_| "git_failed")?;
        if !sizes.status.success()
            || text.lines().count() != blobs.lines().count()
            || text
                .lines()
                .any(|s| s.parse::<u64>().map_or(true, |n| n >= LARGE_FILE))
        {
            return Err("repo_changed");
        }
    }
    let base = expected.head.as_deref().unwrap_or("--empty");
    if !run(local(dir)
        .env("GIT_INDEX_FILE", index)
        .args(["read-tree", base]))
    .await?
    .status
    .success()
        || !run(local(dir)
            .env("GIT_INDEX_FILE", index)
            .args(["update-index", "-z", "--index-info"])
            .stdin(input(updates.as_bytes())?))
        .await?
        .status
        .success()
    {
        return Err("git_failed");
    }
    // 按路径同步提交树，包含 add 后恰好恢复为 HEAD 的源码。排除项保留真实暂存版本。
    let tree = run(local(dir).env("GIT_INDEX_FILE", index).arg("write-tree")).await?;
    if !tree.status.success() {
        return Err("git_failed");
    }
    let tree = String::from_utf8(tree.stdout).map_err(|_| "git_failed")?;
    // 带路径的 reset 只更新索引，即使空仓库没有匹配路径也能成功。
    let mut reset = local(dir);
    reset
        .args([
            "reset",
            "-q",
            "--pathspec-from-file=-",
            "--pathspec-file-nul",
            tree.trim(),
        ])
        .stdin(input(&allowed_paths(excluded))?);
    expected.verify(dir).await?;
    if !run(&mut reset).await?.status.success() {
        return Err("git_failed");
    }
    Ok(())
}

/// 当前 HEAD 的提交 SHA；尚无任何提交的空仓库返回 `None`。
pub(super) async fn head_sha(dir: &Path) -> UploadResult<Option<String>> {
    let out = run(local(dir).args(["rev-parse", "--verify", "--quiet", "HEAD^{commit}"])).await?;
    if !out.status.success() {
        let branch = current_branch(dir).await?;
        let check = run(local(dir).args([
            "show-ref",
            "--verify",
            "--quiet",
            &format!("refs/heads/{branch}"),
        ]))
        .await?;
        return if out.status.code() == Some(1) && check.status.code() == Some(1) {
            Ok(None)
        } else {
            Err("git_failed")
        };
    }
    let sha = String::from_utf8(out.stdout).map_err(|_| "git_failed")?;
    let sha = sha.trim_end_matches(['\r', '\n']).to_owned();
    if sha.is_empty() {
        return Err("git_failed");
    }
    Ok(Some(sha))
}

/// 把改动自动提交。
///
/// - `include_untracked=true`（默认）：`git add -A`，未跟踪文件也一并提交；
/// - `false`：`git add -u`，只收录已跟踪文件的改动/删除，未跟踪文件不动。
/// - 被忽略文件（`.gitignore` 命中）：两种模式都不会收录。
/// - 工作区干净时不创建空提交，返回 `Ok(false)`（幂等，可重复点）。
/// - 提交身份缺失时返回 `identity`，提示用户先配置用户名/邮箱。
pub(super) async fn commit_all(
    dir: &Path,
    expected: &super::Revision,
    message: &str,
    include_untracked: bool,
    exclude_artifacts: bool,
) -> UploadResult<bool> {
    let status = worktree_status(dir).await?;
    if status.clean {
        return Ok(false);
    }
    let stage = if include_untracked { "-A" } else { "-u" };
    let mut add = local(dir);
    add.args(["add", stage]);
    let temp = tempfile::tempdir().map_err(|_| "git_failed")?;
    let staged_index = temp.path().join("staged");
    if exclude_artifacts {
        let path = read(dir, &["rev-parse", "--git-path", "index"]).await?;
        let real = dir.join(path.trim_end_matches(['\r', '\n']));
        if real.try_exists().map_err(|_| "git_failed")? {
            std::fs::copy(real, &staged_index).map_err(|_| "git_failed")?;
        }
        add.env("GIT_INDEX_FILE", &staged_index);
    }
    if exclude_artifacts && !status.excluded.is_empty() {
        add.args(["--pathspec-from-file=-", "--pathspec-file-nul"])
            .stdin(input(&allowed_paths(&status.excluded))?);
    }
    expected.verify(dir).await?;
    let staged = run(&mut add).await?;
    if !staged.status.success() {
        return Err("git_failed");
    }
    // 暂存后仍无内容（例如只剩被忽略文件）：不提交。
    let mut diff = local(dir);
    let mut commit = local(dir);
    if exclude_artifacts {
        let index = temp.path().join("index");
        filtered_index(dir, &staged_index, &index, &status.excluded, expected).await?;
        diff.env("GIT_INDEX_FILE", &index);
        commit.env("GIT_INDEX_FILE", &index);
    }
    let pending = run(diff.args(["diff", "--cached", "--quiet"])).await?;
    match pending.status.code() {
        Some(0) => return Ok(false),
        Some(1) => (),
        _ => return Err("git_failed"),
    }
    let message = {
        let message = message.trim();
        if message.is_empty() {
            default_message()
        } else {
            message.to_owned()
        }
    };
    expected.verify(dir).await?;
    let committed = run(commit
        .env("GIT_EDITOR", "true")
        .args(["commit", "-m", &message]))
    .await?;
    if committed.status.success() {
        return Ok(true);
    }
    let stderr = String::from_utf8_lossy(&committed.stderr).to_ascii_lowercase();
    if stderr.contains("user.name")
        || stderr.contains("user.email")
        || stderr.contains("author identity unknown")
        || stderr.contains("unable to auto-detect email address")
    {
        return Err("identity");
    }
    Err("commit_failed")
}

fn default_message() -> String {
    "chore: upload working tree via JReleaser Studio".to_string()
}

/// 提交前的远端体检：远端有本地没有的新提交（Behind/Diverged）就拦截，
/// 返回 `behind` / `diverged`，提示用户先 pull/同步后再点上传。
///
/// 实现：带凭据的 `git fetch origin <branch>` 只更新 `FETCH_HEAD`，
/// 不碰工作区/本地分支/refs；再用 `merge-base --is-ancestor` 比较：
///
/// - 取不到远端分支 → `NoRemote`（首次推送）；
/// - 本地包含远端 → `InSync`；远端包含本地（本地落后）→ `Behind`；
///   互不包含 → `Diverged`；本地无提交 → 远端有内容即 `Behind`。
pub(super) async fn fetch_sync_state(
    dir: &Path,
    branch: &str,
    remote: &str,
    token: &str,
) -> UploadResult<SyncState> {
    let (head_res, fetched_res) = tokio::join!(head_sha(dir), fetch(dir, branch, remote, token));
    let head = head_res?;
    let fetched = fetched_res?;
    let Some(remote_sha) = fetched else {
        return Ok(SyncState::NoRemote);
    };
    let Some(local_sha) = head else {
        // 本地尚无提交：远端已有内容 → 用户需要先同步（clone/pull），绝不覆盖。
        return Ok(SyncState::Behind);
    };
    if local_sha == remote_sha {
        return Ok(SyncState::InSync);
    }
    let (remote_anc, local_anc) = tokio::join!(
        is_ancestor(dir, &remote_sha, &local_sha),
        is_ancestor(dir, &local_sha, &remote_sha),
    );
    if remote_anc? {
        return Ok(SyncState::InSync);
    }
    if local_anc? {
        return Ok(SyncState::Behind);
    }
    Ok(SyncState::Diverged)
}

/// 即使没有创建新提交，也只能推送已核验的对象。
pub(super) async fn push(
    dir: &Path,
    expected: &super::Revision,
    remote: &str,
    token: &str,
) -> UploadResult<()> {
    let head = expected.head.as_deref().ok_or("empty")?;
    let state = fetch_sync_state(dir, &expected.branch, remote, token).await;
    expected.verify(dir).await?;
    match state? {
        SyncState::InSync | SyncState::NoRemote => (),
        SyncState::Behind => return Err("behind"),
        SyncState::Diverged => return Err("diverged"),
    }
    push_branch(dir, head, &expected.branch, remote, token).await
}

pub(super) fn authed(dir: &Path, token: &str) -> Command {
    let mut cmd = command(dir, false);
    cmd.env("GIT_NO_REPLACE_OBJECTS", "1")
        .env("GIT_NO_LAZY_FETCH", "1")
        .env("GIT_OPTIONAL_LOCKS", "0")
        .env("JRS_PUSH_TOKEN", token)
        .env("LC_ALL", "C")
        .args([
            "-c",
            "core.fsmonitor=false",
            "-c",
            if cfg!(windows) {
                "core.hooksPath=NUL"
            } else {
                "core.hooksPath=/dev/null"
            },
            "-c",
            "credential.helper=",
            "-c",
            HELPER,
        ])
        .stderr(Stdio::piped());
    cmd
}

/// 只取目标分支到 FETCH_HEAD，不更新本地 refs/工作区。
/// 返回远端分支 SHA；远端没有该分支返回 `Ok(None)`。
pub(super) async fn fetch(
    dir: &Path,
    branch: &str,
    remote: &str,
    token: &str,
) -> UploadResult<Option<String>> {
    if branch.is_empty()
        || branch.starts_with('-')
        || branch.contains(|c: char| {
            c.is_control()
                || c.is_whitespace()
                || matches!(c, ':' | '~' | '^' | '?' | '*' | '[' | '\\')
        })
    {
        return Err("git_failed");
    }
    let spec = format!("refs/heads/{branch}");
    // 只写入 FETCH_HEAD，不更新任何本地 refs/工作区：fetch 到当前检出分支
    // 的同名 ref 会被 Git 拒绝（refusing to fetch into checked-out branch）。
    let out = run(authed(dir, token).args([
        "fetch",
        "--no-tags",
        "--no-recurse-submodules",
        "--",
        remote,
        &spec,
    ]))
    .await?;
    if !out.status.success() {
        // 远端没有该分支（首次推送）时 fetch 退出非零：先排除凭据/网络问题，
        // 其余一律按“远端无此分支”走 NoRemote（push 新分支会自行创建）。
        // 注意：file:// 等本地远端不会输出 couldn't find 文案，这里不做
        // 文案强匹配，避免把“远端缺分支”误报成 fetch_failed。
        if matches!(fetch_error(&out), "auth" | "network") {
            return Err(fetch_error(&out));
        }
        return Ok(None);
    }
    // fetch 成功即代表远端分支存在（refspec 明确指向它）；读其最新 SHA。
    let sha = read(dir, &["rev-parse", "--verify", "FETCH_HEAD"]).await?;
    let sha = sha.trim_end_matches(['\r', '\n']).to_owned();
    if sha.is_empty() {
        return Err("git_failed");
    }
    Ok(Some(sha))
}

fn fetch_error(out: &Output) -> &'static str {
    let text = String::from_utf8_lossy(&out.stderr).to_ascii_lowercase();
    if [
        "authentication failed",
        "could not read username",
        "repository not found",
        "returned error: 401",
        "returned error: 403",
        "permission to ",
    ]
    .iter()
    .any(|s| text.contains(s))
    {
        return "auth";
    }
    if text.contains("could not resolve host")
        || text.contains("network is unreachable")
        || text.contains("connection refused")
        || text.contains("timed out")
    {
        return "network";
    }
    "fetch_failed"
}

pub(super) async fn is_ancestor(
    dir: &Path,
    ancestor: &str,
    descendant: &str,
) -> UploadResult<bool> {
    let out = run(local(dir).args(["merge-base", "--is-ancestor", ancestor, descendant])).await?;
    match out.status.code() {
        Some(0) => Ok(true),
        Some(1) => Ok(false),
        _ => Err("git_failed"),
    }
}

/// 推送当前分支到 origin 同名分支。远端拒绝（非快进/保护规则/权限）
/// 映射为 `diverged` / `push_rejected` / `auth`，一律保留本地提交；
/// 明确“传输层失败且远端状态未知”时返回 `push_unknown`，提醒用户先去
/// GitHub 核对再重试，避免重复推送。
async fn push_branch(
    dir: &Path,
    head: &str,
    branch: &str,
    remote: &str,
    token: &str,
) -> UploadResult<()> {
    let spec = format!("{head}:refs/heads/{branch}");
    let out = run(authed(dir, token).args([
        "push",
        "--porcelain",
        "--no-follow-tags",
        "--no-verify",
        "--",
        remote,
        &spec,
    ]))
    .await
    .map_err(|_| "push_unknown")?;
    classify_push(&out, &spec)
}

fn non_fast_forward(text: &str) -> bool {
    text.contains("non-fast-forward")
        || text.contains("nonfastforward")
        || (text.contains("cannot lock ref") && text.contains("but expected"))
}

fn classify_push(out: &Output, spec: &str) -> UploadResult<()> {
    let stderr = String::from_utf8_lossy(&out.stderr).to_ascii_lowercase();
    // porcelain 第二列是短名（`main:main`），不是完整 ref：同时接受两种写法。
    let short = spec
        .split_once(':')
        .map(|(a, b)| {
            (
                a.rsplit('/').next().unwrap_or(a),
                b.rsplit('/').next().unwrap_or(b),
            )
        })
        .map(|(a, b)| format!("{a}:{b}"));
    let stdout = String::from_utf8_lossy(&out.stdout);
    for line in stdout.lines() {
        let mut fields = line.split('\t');
        let flag = fields.next();
        let dst = fields.next();
        if dst != Some(spec) && short.as_deref() != dst {
            continue;
        }
        let summary: String = fields.collect::<Vec<_>>().join("\t").to_ascii_lowercase();
        return match flag {
            // `=` = already up to date（成功）；` `/`*`/`+` = 成功推送/新建/强制更新。
            Some("*") | Some("+") | Some(" ") | Some("=") if out.status.success() => Ok(()),
            Some("!")
                if summary.contains("already up to date") || summary.contains("[up to date]") =>
            {
                Ok(())
            }
            Some("!")
                if summary.contains("fetch first")
                    || non_fast_forward(&summary)
                    || non_fast_forward(&stderr)
                    || summary.contains("failed to push some refs") =>
            {
                Err("diverged")
            }
            Some("!")
                if summary.contains("[rejected]") || summary.contains("[remote rejected]") =>
            {
                Err("push_rejected")
            }
            _ => Err("push_unknown"),
        };
    }
    if auth_error(out) {
        return Err("auth");
    }
    if out.status.success() {
        return Err("push_unknown");
    }
    if non_fast_forward(&stderr) {
        return Err("diverged");
    }
    Err("push_failed")
}

#[test]
fn push_race_is_diverged_but_branch_protection_is_rejected() {
    let spec = "refs/heads/main:refs/heads/main";
    let mut out = std::process::Command::new("git")
        .args(["check-ref-format", "invalid"])
        .output()
        .unwrap();
    out.stdout = format!("!\t{spec}\t[remote rejected] (nonfastforward)\n").into_bytes();
    assert_eq!(classify_push(&out, spec), Err("diverged"));
    out.stdout = format!("!\t{spec}\t[remote rejected] (failed to update ref)\n").into_bytes();
    out.stderr = b"cannot lock ref 'refs/heads/main': is at abc but expected def".to_vec();
    assert_eq!(classify_push(&out, spec), Err("diverged"));
    out.stderr = b"protected branch update failed".to_vec();
    assert_eq!(classify_push(&out, spec), Err("push_rejected"));
}

fn auth_error(out: &Output) -> bool {
    let text = String::from_utf8_lossy(&out.stderr).to_ascii_lowercase();
    [
        "authentication failed",
        "could not read username",
        "repository not found",
        "returned error: 401",
        "returned error: 403",
        "permission to ",
    ]
    .iter()
    .any(|s| text.contains(s))
}
