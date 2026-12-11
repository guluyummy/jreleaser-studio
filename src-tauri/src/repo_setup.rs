//! 零命令行全自动发布准备（v0.2.0）：
//!
//! - `ensure_github_repo_ready`：从钥匙串读 Token 后依次检测/补齐四步
//!   （建库 → 初始化 Git → 绑定 origin → 初始化远程 main），已满足的步骤跳过；
//! - `check_github_repo_ready`：只读检测，供流水线页顶部环境状态区展示；
//! - `stage_artifact_with_clean_name`：产物文件名含空格时复制到项目暂存目录并改名。
//!
//! 安全约束（与 `github` / `vault` 模块一致）：
//! - Token 只能经 `vault::read_secret()` 读取，永不返回前端、永不写日志/错误消息、
//!   永不写入 `.git/config`/YAML；推送使用一次性带凭据 URL 作 push 目标参数，
//!   推送输出被直接丢弃（绝不回显给前端），并设置 `GIT_TERMINAL_PROMPT=0`；
//! - HTTP 与 `github.rs` 相同：复用系统 `curl` 子进程（无新 crate），
//!   请求失败只回枚举 `status`（ok/no_token/invalid/forbidden/rate_limited/
//!   network/http/git_failed），前端据此本地化；
//! - 远端需要首个提交时仅用 `commit --allow-empty`，绝不暂存工作区文件；
//!   缺 `user.name`/`user.email` 时仅以 `-c` 参数为该次提交兜底（不写配置）。

use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;

use serde::Serialize;
use tauri::{AppHandle, Emitter};
use tokio::process::Command;

/// 进度事件名（前端 `listen('github-repo-setup-progress')`）。
const PROGRESS_EVENT: &str = "github-repo-setup-progress";
/// 远端为空时创建的初始化提交信息（空提交，不包含任何工作区文件）。
const INITIAL_COMMIT_MESSAGE: &str = "chore: initialize repository for release";
/// 本地缺 `user.name`/`user.email` 时仅供那一次空提交的兜底身份（以 `-c` 传入，不落盘配置）。
const FALLBACK_COMMIT_NAME: &str = "JReleaser Studio";
const FALLBACK_COMMIT_EMAIL: &str = "jreleaser-studio@localhost";
/// 产物暂存目录（相对项目目录）：`out/jreleaser-studio-staging/`。
const STAGING_DIR: &str = "jreleaser-studio-staging";

/* ---------------- 返回结构（camelCase 与前端类型对齐） ---------------- */

/// `check_github_repo_ready` 结果：字段不可知（无 Token / 未填 owner、repo / API 不可达）时
/// 对应远端字段为 `null`、`ready=false`，命令本身不报错。
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CheckResult {
    pub status: String,
    pub has_git: bool,
    pub has_origin: bool,
    pub repo_exists: Option<bool>,
    pub remote_has_main: Option<bool>,
    pub ready: bool,
    pub http_code: Option<u16>,
}

/// `ensure_github_repo_ready` 结果：各步是否实际执行（已满足跳过即 `false`）。
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EnsureResult {
    pub status: String,
    pub repo_created: bool,
    pub git_initialized: bool,
    pub origin_added: bool,
    pub initial_commit_pushed: bool,
    pub http_code: Option<u16>,
}

/// `github-repo-setup-progress` 事件载荷：`step` ∈ repo|git|origin|branch，
/// `state` ∈ running|done|skipped|failed。
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProgressEvent {
    pub step: String,
    pub state: String,
}

/// `stage_artifact_with_clean_name` 结果。
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StageResult {
    pub original_path: String,
    pub staged_path: String,
    pub cleaned_file_name: String,
    pub was_renamed: bool,
}

fn check_result(
    status: &str,
    has_git: bool,
    has_origin: bool,
    repo_exists: Option<bool>,
    remote_has_main: Option<bool>,
    http_code: Option<u16>,
) -> CheckResult {
    let ready = has_git && has_origin && repo_exists == Some(true) && remote_has_main == Some(true);
    CheckResult {
        status: status.to_string(),
        has_git,
        has_origin,
        repo_exists,
        remote_has_main,
        ready,
        http_code,
    }
}

fn ensure_result(
    status: &str,
    repo_created: bool,
    git_initialized: bool,
    origin_added: bool,
    initial_commit_pushed: bool,
    http_code: Option<u16>,
) -> EnsureResult {
    EnsureResult {
        status: status.to_string(),
        repo_created,
        git_initialized,
        origin_added,
        initial_commit_pushed,
        http_code,
    }
}

fn emit_progress<R: tauri::Runtime>(app: &AppHandle<R>, step: &str, state: &str) {
    let _ = app.emit(
        PROGRESS_EVENT,
        ProgressEvent {
            step: step.to_string(),
            state: state.to_string(),
        },
    );
}

/* ---------------- 纯函数（可测） ---------------- */

/// owner/repo 单段校验：trim 后非空，不含空白/控制字符，不含 `/` 或 `\`，
/// 且不是 `.` / `..`（防止路径段歧义）。命令入口均先 trim 再调用。
fn is_valid_owner_or_repo(value: &str) -> bool {
    let v = value.trim();
    !v.is_empty()
        && v != "."
        && v != ".."
        && v.chars()
            .all(|c| !c.is_whitespace() && !c.is_control() && c != '/' && c != '\\')
}

fn validate_owner_repo(owner: &str, repo: &str) -> bool {
    is_valid_owner_or_repo(owner) && is_valid_owner_or_repo(repo)
}

/// 百分号编码：仅保留无保留字符（字母、数字、`-._~`），其余字节 `%XX`。
/// 用于把用户填的 owner/repo 放进 URL 路径段、把 Token 放进一次性推送 URL 的凭据位。
fn percent_encode(value: &str) -> String {
    let mut out = String::new();
    for byte in value.bytes() {
        match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'.' | b'_' | b'~' => {
                out.push(byte as char)
            }
            _ => out.push_str(&format!("%{byte:02X}")),
        }
    }
    out
}

fn repo_api_url(owner: &str, repo: &str) -> String {
    format!(
        "https://api.github.com/repos/{}/{}",
        percent_encode(owner.trim()),
        percent_encode(repo.trim())
    )
}

fn branch_api_url(owner: &str, repo: &str) -> String {
    format!(
        "https://api.github.com/repos/{}/{}/branches/main",
        percent_encode(owner.trim()),
        percent_encode(repo.trim())
    )
}

/// 建库端点选择：owner 与登录用户一致（大小写不敏感）走 `/user/repos`，
/// 否则走 `/orgs/{owner}/repos`（组织名下建库）。
fn create_repo_endpoint(owner: &str, login: &str) -> String {
    let owner = owner.trim();
    if owner.eq_ignore_ascii_case(login.trim()) {
        "https://api.github.com/user/repos".to_string()
    } else {
        format!(
            "https://api.github.com/orgs/{}/repos",
            percent_encode(owner)
        )
    }
}

/// 写入 `.git/config` 的 origin 地址（不含凭据）。owner/repo 已在入口校验
/// （无空白/斜杠），此处原样拼接，与前端展示与扫描解析口径一致。
fn remote_https_url(owner: &str, repo: &str) -> String {
    format!("https://github.com/{}/{}.git", owner.trim(), repo.trim())
}

/// 一次性带凭据推送 URL：仅作为本次 `git push` 的目标参数使用，
/// 不写入任何文件；Token 经百分号编码放进密码位（防 `@`/`:` 破坏 URL 结构）。
fn credential_push_url(owner: &str, repo: &str, token: &str) -> String {
    format!(
        "https://x-access-token:{}@github.com/{}/{}.git",
        percent_encode(token.trim()),
        percent_encode(owner.trim()),
        percent_encode(repo.trim())
    )
}

/// 文件名（仅 basename）空格清洗：每个空格字符替换为 `-`（不合并、不裁剪）。
fn clean_file_name(name: &str) -> String {
    name.replace(' ', "-")
}

/// 清洗并报告是否改名：`(清洗后文件名, was_renamed)`。
fn clean_basename(name: &str) -> (String, bool) {
    let cleaned = clean_file_name(name);
    let was_renamed = cleaned != name;
    (cleaned, was_renamed)
}

/// 暂存路径计算：`<projectDir>/out/jreleaser-studio-staging/<cleaned_name>`。
fn staging_path(project_dir: &Path, cleaned_name: &str) -> PathBuf {
    project_dir.join("out").join(STAGING_DIR).join(cleaned_name)
}

/// Token 形貌校验（与 `github.rs` 测活一致）：trim 后非空、无空白/控制字符，
/// 否则绝不拼进请求头（防头注入），直接判无效。
fn token_is_plausible(token: &str) -> bool {
    let token = token.trim();
    !token.is_empty() && !token.chars().any(|c| c.is_whitespace() || c.is_control())
}

/// 从 `.git/config` 文本判断是否存在 `[remote "origin"]` 区段（仅作 `git remote`
/// 子进程不可用时的只读回退；区段存在即视为已有 origin）。
fn config_contains_origin(content: &str) -> bool {
    for line in content.lines() {
        let trimmed = line.trim();
        if trimmed.starts_with('[') {
            let section = trimmed.trim_start_matches('[').trim_end_matches(']');
            if section == "remote \"origin\"" || section == "remote.origin" {
                return true;
            }
        }
    }
    false
}

/// HTTP 错误码 → `status` 映射（与 `verify_github_token` 同风格）：
/// 401 → invalid；403 且有限流迹象 → rate_limited，其余 403 → forbidden；其余 → http。
fn map_http_error_status(code: u16, headers: &[(String, String)], body: &str) -> &'static str {
    if code == 401 {
        "invalid"
    } else if code == 403 {
        let rate_limited = headers.iter().any(|(name, value)| {
            (name == "x-ratelimit-remaining" && value == "0") || name == "retry-after"
        }) || body.to_ascii_lowercase().contains("rate limit");
        if rate_limited {
            "rate_limited"
        } else {
            "forbidden"
        }
    } else {
        "http"
    }
}

/// 解析 `curl -i` 输出：HTTP 状态行 + 响应头（名小写化）+ 体；多个响应头块取最后一块。
/// 与 `github.rs` 中的同名解析保持同一逻辑（本模块自包含，不改动测活模块）。
fn parse_http_output(text: &str) -> (Option<u16>, Vec<(String, String)>, String) {
    let normalized = text.replace("\r\n", "\n");
    let block_start = match normalized.rfind("\nHTTP/") {
        Some(idx) => idx + 1,
        None if normalized.starts_with("HTTP/") => 0,
        None => return (None, Vec::new(), String::new()),
    };
    let slice = &normalized[block_start..];
    let mut lines = slice.lines();
    let status_line = lines.next().unwrap_or("");
    let code = status_line
        .split_whitespace()
        .nth(1)
        .and_then(|s| s.parse::<u16>().ok());

    let mut headers: Vec<(String, String)> = Vec::new();
    let mut body_lines: Vec<&str> = Vec::new();
    let mut in_body = false;
    for line in lines {
        if !in_body {
            if line.is_empty() {
                in_body = true;
            } else if let Some((name, value)) = line.split_once(':') {
                headers.push((name.trim().to_ascii_lowercase(), value.trim().to_string()));
            }
        } else {
            body_lines.push(line);
        }
    }
    (code, headers, body_lines.join("\n"))
}

/* ---------------- HTTP（系统 curl 子进程，与 github.rs 同模式） ---------------- */

fn curl_program() -> &'static str {
    #[cfg(windows)]
    {
        "curl.exe"
    }
    #[cfg(not(windows))]
    {
        "curl"
    }
}

struct HttpResponse {
    code: u16,
    headers: Vec<(String, String)>,
    body: String,
}

/// 内部 API 失败（只带枚举状态与 HTTP 码，绝不带响应体/凭据细节）。
struct ApiError {
    status: String,
    http_code: Option<u16>,
}

impl ApiError {
    fn network() -> Self {
        Self {
            status: "network".to_string(),
            http_code: None,
        }
    }

    fn from_response(resp: &HttpResponse) -> Self {
        Self {
            status: map_http_error_status(resp.code, &resp.headers, &resp.body).to_string(),
            http_code: Some(resp.code),
        }
    }
}

/// 用系统 curl 发一次 GitHub API 请求。返回 `Err(())` 表示网络层失败
/// （子进程启动失败/超时/非零退出/无 HTTP 状态码），由调用方映射为 `network`。
async fn github_api(
    token: &str,
    method: &str,
    url: &str,
    json_body: Option<&str>,
) -> Result<HttpResponse, ()> {
    let mut cmd = Command::new(curl_program());
    cmd.arg("-sS")
        .arg("--max-time")
        .arg("15")
        .arg("-i")
        .arg("-X")
        .arg(method)
        .arg(url)
        .arg("-H")
        .arg(format!("Authorization: Bearer {token}"))
        .arg("-H")
        .arg("Accept: application/vnd.github+json")
        .arg("-H")
        .arg("User-Agent: JReleaser-Studio");
    if let Some(body) = json_body {
        cmd.arg("-H")
            .arg("Content-Type: application/json")
            .arg("--data")
            .arg(body);
    }
    cmd.stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);

    let output = match tokio::time::timeout(Duration::from_secs(20), cmd.output()).await {
        Ok(Ok(output)) => output,
        _ => return Err(()),
    };
    if !output.status.success() {
        return Err(());
    }
    let text = String::from_utf8_lossy(&output.stdout).into_owned();
    let (code, headers, body) = parse_http_output(&text);
    let Some(code) = code else {
        return Err(());
    };
    Ok(HttpResponse {
        code,
        headers,
        body,
    })
}

/// `GET /user` 取登录名（建库端点选择需要）。失败只回枚举状态。
async fn fetch_login(token: &str) -> Result<String, ApiError> {
    let resp = github_api(token, "GET", "https://api.github.com/user", None)
        .await
        .map_err(|_| ApiError::network())?;
    if !(200..300).contains(&resp.code) {
        return Err(ApiError::from_response(&resp));
    }
    let login = serde_json::from_str::<serde_json::Value>(&resp.body)
        .ok()
        .and_then(|v| {
            v.get("login")
                .and_then(|login| login.as_str())
                .map(|s| s.to_string())
        });
    login.ok_or_else(|| ApiError {
        status: "http".to_string(),
        http_code: Some(resp.code),
    })
}

/* ---------------- Git 子进程（输出只取成功/失败与少量只读字段） ---------------- */

async fn run_git(
    dir: &Path,
    args: &[&str],
    timeout_secs: u64,
    extra_env: &[(&str, &str)],
) -> Option<std::process::Output> {
    let mut cmd = Command::new("git");
    cmd.arg("-C")
        .arg(dir)
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    for (key, value) in extra_env {
        cmd.env(key, value);
    }
    match tokio::time::timeout(Duration::from_secs(timeout_secs), cmd.output()).await {
        Ok(Ok(output)) => Some(output),
        _ => None,
    }
}

fn has_git_repo(dir: &Path) -> bool {
    dir.join(".git").exists()
}

/// 是否已有名为 `origin` 的远程（优先 `git remote`；子进程不可用时回退只读解析
/// `.git/config` 区段，读失败视为无 origin）。
async fn git_has_origin(dir: &Path) -> bool {
    match run_git(dir, &["remote"], 15, &[]).await {
        Some(output) if output.status.success() => {
            let text = String::from_utf8_lossy(&output.stdout);
            text.lines().any(|line| line.trim() == "origin")
        }
        _ => std::fs::read_to_string(dir.join(".git").join("config"))
            .map(|content| config_contains_origin(&content))
            .unwrap_or(false),
    }
}

/// 本地仓库是否已有 HEAD（存在至少一次提交）。
async fn git_has_head(dir: &Path) -> bool {
    match run_git(dir, &["rev-parse", "--verify", "-q", "HEAD"], 15, &[]).await {
        Some(output) => output.status.success(),
        None => false,
    }
}

/// 只读查询 `user.name` / `user.email` 是否已配置（值不外泄，仅判存在）。
async fn git_user_config_present(dir: &Path) -> (bool, bool) {
    async fn present(dir: &Path, key: &str) -> bool {
        match run_git(dir, &["config", "--get", key], 15, &[]).await {
            Some(output) => {
                output.status.success()
                    && !String::from_utf8_lossy(&output.stdout).trim().is_empty()
            }
            None => false,
        }
    }
    (
        present(dir, "user.name").await,
        present(dir, "user.email").await,
    )
}

/// `git init -b main`，失败回退 `git init` + `git symbolic-ref HEAD refs/heads/main`。
async fn git_init_main(dir: &Path) -> bool {
    if let Some(output) = run_git(dir, &["init", "-b", "main"], 30, &[]).await {
        if output.status.success() {
            return true;
        }
    }
    let init_output = run_git(dir, &["init"], 30, &[]).await;
    match init_output {
        Some(output) if output.status.success() => {}
        _ => return false,
    }
    match run_git(dir, &["symbolic-ref", "HEAD", "refs/heads/main"], 15, &[]).await {
        Some(output) => output.status.success(),
        None => false,
    }
}

async fn git_remote_add_origin(dir: &Path, url: &str) -> bool {
    match run_git(dir, &["remote", "add", "origin", url], 15, &[]).await {
        Some(output) => output.status.success(),
        None => false,
    }
}

/// 空提交（远端为空且本地无 HEAD 时才调用）：缺身份时仅以 `-c` 为本次提交兜底，
/// `-c` 不写入 `.git/config`。不暂存任何工作区文件。
async fn git_commit_allow_empty(dir: &Path, fallback_identity: Option<(&str, &str)>) -> bool {
    let mut owned: Vec<String> = Vec::new();
    if let Some((name, email)) = fallback_identity {
        owned.push(format!("user.name={name}"));
        owned.push(format!("user.email={email}"));
    }
    let mut args: Vec<&str> = Vec::new();
    for item in &owned {
        args.push("-c");
        args.push(item.as_str());
    }
    args.extend(["commit", "--allow-empty", "-m", INITIAL_COMMIT_MESSAGE]);
    match run_git(dir, &args, 30, &[]).await {
        Some(output) => output.status.success(),
        None => false,
    }
}

/// 非交互推送 `HEAD:main` 到一次性带凭据 URL。
/// 安全要点：输出（stdout/stderr）只判成功与否、直接丢弃，绝不返回或写日志
/// （git 失败信息里可能回显凭据 URL）；`GIT_TERMINAL_PROMPT=0` 禁止交互提示。
async fn git_push_with_credential_url(dir: &Path, credential_url: &str) -> bool {
    match run_git(
        dir,
        &["push", credential_url, "HEAD:main"],
        60,
        &[("GIT_TERMINAL_PROMPT", "0")],
    )
    .await
    {
        Some(output) => output.status.success(),
        None => false,
    }
}

/* ---------------- 命令：只读检测 ---------------- */

/// 只读检测本地 Git / origin 与远端仓库、远程 main 是否就绪。永不返回 `Err`：
/// 无 Token、owner/repo 缺失或非法、API 不可达时对应远端字段为 `null` 且
/// `ready=false`（owner/repo 为空或非法时只做本地检测，不发远端请求）。
#[tauri::command]
pub async fn check_github_repo_ready(
    project_dir: String,
    owner: String,
    repo: String,
) -> Result<CheckResult, String> {
    let dir_trimmed = project_dir.trim();
    let owner_trimmed = owner.trim();
    let repo_trimmed = repo.trim();
    let dir_path = PathBuf::from(dir_trimmed);

    let has_git = !dir_trimmed.is_empty() && has_git_repo(&dir_path);
    let has_origin = if has_git {
        git_has_origin(&dir_path).await
    } else {
        false
    };

    // Token 只从钥匙串读；读取失败在只读检测里归为不可达类状态，不向前端报错。
    let token_owned = match crate::vault::read_secret() {
        Ok(Some(token)) => token,
        Ok(None) => {
            return Ok(check_result(
                "no_token", has_git, has_origin, None, None, None,
            ))
        }
        Err(_) => {
            return Ok(check_result(
                "network", has_git, has_origin, None, None, None,
            ))
        }
    };
    let token = token_owned.trim().to_string();
    if !token_is_plausible(&token) {
        return Ok(check_result(
            "invalid", has_git, has_origin, None, None, None,
        ));
    }

    // owner/repo 缺失或非法：只做本地检测，远端字段保持未知（状态记为 ok，
    // 表示本地检测与 Token 读取已完成、无远端结论）。
    if !validate_owner_repo(owner_trimmed, repo_trimmed) {
        return Ok(check_result("ok", has_git, has_origin, None, None, None));
    }

    let repo_resp = match github_api(
        &token,
        "GET",
        &repo_api_url(owner_trimmed, repo_trimmed),
        None,
    )
    .await
    {
        Ok(resp) => resp,
        Err(()) => {
            return Ok(check_result(
                "network", has_git, has_origin, None, None, None,
            ))
        }
    };

    if repo_resp.code == 404 {
        // 仓库不存在：本地检测正常完成，远端确定没有 main 可用。
        return Ok(check_result(
            "ok",
            has_git,
            has_origin,
            Some(false),
            Some(false),
            None,
        ));
    }
    if !(200..300).contains(&repo_resp.code) {
        let err = ApiError::from_response(&repo_resp);
        return Ok(check_result(
            &err.status,
            has_git,
            has_origin,
            None,
            None,
            err.http_code,
        ));
    }

    // 仓库存在：再查远程 main 分支（404 = 远程为空）。
    let branch_resp = match github_api(
        &token,
        "GET",
        &branch_api_url(owner_trimmed, repo_trimmed),
        None,
    )
    .await
    {
        Ok(resp) => resp,
        Err(()) => {
            return Ok(check_result(
                "network",
                has_git,
                has_origin,
                Some(true),
                None,
                None,
            ))
        }
    };
    if branch_resp.code == 200 {
        Ok(check_result(
            "ok",
            has_git,
            has_origin,
            Some(true),
            Some(true),
            None,
        ))
    } else if branch_resp.code == 404 {
        Ok(check_result(
            "ok",
            has_git,
            has_origin,
            Some(true),
            Some(false),
            None,
        ))
    } else {
        let err = ApiError::from_response(&branch_resp);
        Ok(check_result(
            &err.status,
            has_git,
            has_origin,
            Some(true),
            None,
            err.http_code,
        ))
    }
}

/* ---------------- 命令：一键准备 ---------------- */

/// 一键自动准备 GitHub 仓库环境：依次检测/补齐建库、本地 Git、origin、远程 main。
/// 已满足的步骤跳过；任一步失败即按枚举 `status` 返回（不抛错给前端拼文案）。
/// 钥匙串读取本身失败沿用 `verify_github_token` 的做法经 `Err` 上抛（前端通用兜底）。
#[tauri::command]
pub async fn ensure_github_repo_ready(
    app: AppHandle,
    project_dir: String,
    owner: String,
    repo: String,
    is_public: Option<bool>,
) -> Result<EnsureResult, String> {
    let is_public = is_public.unwrap_or(true);
    let dir_trimmed = project_dir.trim().to_string();
    let owner_trimmed = owner.trim().to_string();
    let repo_trimmed = repo.trim().to_string();

    let mut repo_created = false;
    let mut git_initialized = false;
    let mut origin_added = false;
    let mut initial_commit_pushed = false;

    if !validate_owner_repo(&owner_trimmed, &repo_trimmed) {
        emit_progress(&app, "repo", "failed");
        return Ok(ensure_result("invalid", false, false, false, false, None));
    }
    let dir_path = PathBuf::from(&dir_trimmed);
    if dir_trimmed.is_empty() || !dir_path.is_dir() {
        emit_progress(&app, "git", "failed");
        return Ok(ensure_result(
            "git_failed",
            false,
            false,
            false,
            false,
            None,
        ));
    }

    let token_owned = match crate::vault::read_secret()? {
        Some(token) => token,
        None => {
            emit_progress(&app, "repo", "failed");
            return Ok(ensure_result("no_token", false, false, false, false, None));
        }
    };
    let token = token_owned.trim().to_string();
    if !token_is_plausible(&token) {
        emit_progress(&app, "repo", "failed");
        return Ok(ensure_result("invalid", false, false, false, false, None));
    }

    // a) 建库：仓库已存在则跳过；不存在则按登录名与 owner 关系选择建库端点。
    emit_progress(&app, "repo", "running");
    let repo_resp = match github_api(
        &token,
        "GET",
        &repo_api_url(&owner_trimmed, &repo_trimmed),
        None,
    )
    .await
    {
        Ok(resp) => resp,
        Err(()) => {
            emit_progress(&app, "repo", "failed");
            return Ok(ensure_result(
                "network",
                repo_created,
                git_initialized,
                origin_added,
                initial_commit_pushed,
                None,
            ));
        }
    };
    if repo_resp.code == 404 {
        let login = match fetch_login(&token).await {
            Ok(login) => login,
            Err(err) => {
                emit_progress(&app, "repo", "failed");
                return Ok(ensure_result(
                    &err.status,
                    repo_created,
                    git_initialized,
                    origin_added,
                    initial_commit_pushed,
                    err.http_code,
                ));
            }
        };
        let endpoint = create_repo_endpoint(&owner_trimmed, &login);
        let body = serde_json::json!({
            "name": repo_trimmed.clone(),
            "private": !is_public,
            "auto_init": false,
        })
        .to_string();
        match github_api(&token, "POST", &endpoint, Some(&body)).await {
            Ok(resp) if (200..300).contains(&resp.code) => {
                repo_created = true;
                emit_progress(&app, "repo", "done");
            }
            Ok(resp) => {
                emit_progress(&app, "repo", "failed");
                let err = ApiError::from_response(&resp);
                return Ok(ensure_result(
                    &err.status,
                    repo_created,
                    git_initialized,
                    origin_added,
                    initial_commit_pushed,
                    err.http_code,
                ));
            }
            Err(()) => {
                emit_progress(&app, "repo", "failed");
                return Ok(ensure_result(
                    "network",
                    repo_created,
                    git_initialized,
                    origin_added,
                    initial_commit_pushed,
                    None,
                ));
            }
        }
    } else if (200..300).contains(&repo_resp.code) {
        emit_progress(&app, "repo", "skipped");
    } else {
        emit_progress(&app, "repo", "failed");
        let err = ApiError::from_response(&repo_resp);
        return Ok(ensure_result(
            &err.status,
            repo_created,
            git_initialized,
            origin_added,
            initial_commit_pushed,
            err.http_code,
        ));
    }

    // b) 本地 Git：无 `.git` 才初始化（默认分支 main）。
    emit_progress(&app, "git", "running");
    if has_git_repo(&dir_path) {
        emit_progress(&app, "git", "skipped");
    } else if git_init_main(&dir_path).await {
        git_initialized = true;
        emit_progress(&app, "git", "done");
    } else {
        emit_progress(&app, "git", "failed");
        return Ok(ensure_result(
            "git_failed",
            repo_created,
            git_initialized,
            origin_added,
            initial_commit_pushed,
            None,
        ));
    }

    // c) origin：已有 origin 不改；缺失才添加（地址不含凭据）。
    emit_progress(&app, "origin", "running");
    if git_has_origin(&dir_path).await {
        emit_progress(&app, "origin", "skipped");
    } else if git_remote_add_origin(&dir_path, &remote_https_url(&owner_trimmed, &repo_trimmed))
        .await
    {
        origin_added = true;
        emit_progress(&app, "origin", "done");
    } else {
        emit_progress(&app, "origin", "failed");
        return Ok(ensure_result(
            "git_failed",
            repo_created,
            git_initialized,
            origin_added,
            initial_commit_pushed,
            None,
        ));
    }

    // d) 远程 main：存在则跳过；不存在（远程为空）才补首个提交并推送。
    emit_progress(&app, "branch", "running");
    let branch_resp = match github_api(
        &token,
        "GET",
        &branch_api_url(&owner_trimmed, &repo_trimmed),
        None,
    )
    .await
    {
        Ok(resp) => resp,
        Err(()) => {
            emit_progress(&app, "branch", "failed");
            return Ok(ensure_result(
                "network",
                repo_created,
                git_initialized,
                origin_added,
                initial_commit_pushed,
                None,
            ));
        }
    };
    if branch_resp.code == 200 {
        emit_progress(&app, "branch", "skipped");
        return Ok(ensure_result(
            "ok",
            repo_created,
            git_initialized,
            origin_added,
            initial_commit_pushed,
            None,
        ));
    }
    if branch_resp.code != 404 {
        emit_progress(&app, "branch", "failed");
        let err = ApiError::from_response(&branch_resp);
        return Ok(ensure_result(
            &err.status,
            repo_created,
            git_initialized,
            origin_added,
            initial_commit_pushed,
            err.http_code,
        ));
    }

    // 远端为空：本地无 HEAD 才创建空提交（不暂存任何文件）。
    if !git_has_head(&dir_path).await {
        let (has_name, has_email) = git_user_config_present(&dir_path).await;
        let fallback = if has_name && has_email {
            None
        } else {
            Some((FALLBACK_COMMIT_NAME, FALLBACK_COMMIT_EMAIL))
        };
        if !git_commit_allow_empty(&dir_path, fallback).await {
            emit_progress(&app, "branch", "failed");
            return Ok(ensure_result(
                "git_failed",
                repo_created,
                git_initialized,
                origin_added,
                initial_commit_pushed,
                None,
            ));
        }
    }
    let credential_url = credential_push_url(&owner_trimmed, &repo_trimmed, &token);
    if git_push_with_credential_url(&dir_path, &credential_url).await {
        initial_commit_pushed = true;
        emit_progress(&app, "branch", "done");
        Ok(ensure_result(
            "ok",
            repo_created,
            git_initialized,
            origin_added,
            initial_commit_pushed,
            None,
        ))
    } else {
        emit_progress(&app, "branch", "failed");
        Ok(ensure_result(
            "git_failed",
            repo_created,
            git_initialized,
            origin_added,
            initial_commit_pushed,
            None,
        ))
    }
}

/* ---------------- 命令：产物文件名空格清洗暂存 ---------------- */

/// 产物文件名（仅 basename）含空格时，流式复制到
/// `<projectDir>/out/jreleaser-studio-staging/` 并把空格替换为 `-`；
/// 无空格原样返回不复制；源文件不存在报错。目标已存在直接覆盖。
#[tauri::command]
pub async fn stage_artifact_with_clean_name(
    project_dir: String,
    source_path: String,
) -> Result<StageResult, String> {
    if project_dir.trim().is_empty() {
        return Err("项目目录不能为空".to_string());
    }
    if source_path.trim().is_empty() {
        return Err("产物路径不能为空".to_string());
    }
    let dir_path = Path::new(&project_dir);
    if !dir_path.is_dir() {
        return Err(format!("项目目录不存在或不是目录: {project_dir}"));
    }
    let source = Path::new(&source_path);
    if !source.is_file() {
        return Err(format!("源文件不存在: {source_path}"));
    }
    let Some(file_name) = source.file_name() else {
        return Err(format!("产物路径没有文件名: {source_path}"));
    };
    let original_name = file_name.to_string_lossy().into_owned();
    let (cleaned_name, was_renamed) = clean_basename(&original_name);
    if !was_renamed {
        return Ok(StageResult {
            original_path: source_path.clone(),
            staged_path: source_path,
            cleaned_file_name: original_name,
            was_renamed: false,
        });
    }
    let staged = staging_path(dir_path, &cleaned_name);
    if let Some(parent) = staged.parent() {
        tokio::fs::create_dir_all(parent)
            .await
            .map_err(|e| format!("创建暂存目录失败: {e}"))?;
    }
    // tokio 流式复制：目标已存在时截断覆盖。
    tokio::fs::copy(source, &staged)
        .await
        .map_err(|e| format!("复制产物到暂存目录失败: {e}"))?;
    Ok(StageResult {
        original_path: source_path,
        staged_path: staged.to_string_lossy().into_owned(),
        cleaned_file_name: cleaned_name,
        was_renamed: true,
    })
}

#[cfg(test)]
mod tests {
    use super::{
        branch_api_url, check_result, clean_basename, clean_file_name, config_contains_origin,
        create_repo_endpoint, credential_push_url, ensure_result, map_http_error_status,
        percent_encode, remote_https_url, repo_api_url, staging_path, validate_owner_repo,
    };
    use std::path::{Path, PathBuf};

    #[test]
    fn owner_repo_validation() {
        assert!(validate_owner_repo("myowner", "myrepo"));
        assert!(validate_owner_repo(" myowner ", "myrepo")); // 外层空白由 trim 吸收
        assert!(!validate_owner_repo("", "myrepo"));
        assert!(!validate_owner_repo("myowner", " "));
        assert!(!validate_owner_repo("my owner", "myrepo")); // 内部空白
        assert!(!validate_owner_repo("myowner", "my repo"));
        assert!(!validate_owner_repo("my/owner", "myrepo")); // 斜杠
        assert!(!validate_owner_repo("myowner", "my\\repo")); // 反斜杠同样拒绝
        assert!(!validate_owner_repo(".", "myrepo"));
        assert!(!validate_owner_repo("myowner", ".."));
        // 末尾制表符会被 trim 吸收（与空白内部字符不同），校验器本身忽略外层空白
        assert!(validate_owner_repo("myowner\t", "myrepo"));
    }

    #[test]
    fn file_name_space_cleaning() {
        assert_eq!(clean_file_name("my app.zip"), "my-app.zip");
        assert_eq!(
            clean_basename("my app.zip"),
            ("my-app.zip".to_string(), true)
        );
        assert_eq!(clean_basename("app.zip"), ("app.zip".to_string(), false));
        // 连续空格逐个替换，不合并
        assert_eq!(
            clean_basename("a  b.tar.gz"),
            ("a--b.tar.gz".to_string(), true)
        );
        // 首尾空格同样替换
        assert_eq!(clean_basename(" app.zip"), ("-app.zip".to_string(), true));
        // 仅文件名清洗：含空格的目录段不影响 basename 函数本身
        assert_eq!(
            clean_basename("App 1.0 dmg.dmg"),
            ("App-1.0-dmg.dmg".to_string(), true)
        );
    }

    #[test]
    fn staging_path_layout() {
        let staged = staging_path(Path::new("/proj"), "my-app.zip");
        assert_eq!(
            staged.file_name().and_then(|n| n.to_str()),
            Some("my-app.zip")
        );
        assert_eq!(
            staged
                .parent()
                .and_then(|p| p.file_name())
                .and_then(|n| n.to_str()),
            Some("jreleaser-studio-staging")
        );
        assert_eq!(
            staged
                .parent()
                .and_then(|p| p.parent())
                .and_then(|p| p.file_name())
                .and_then(|n| n.to_str()),
            Some("out")
        );
        assert!(staged.starts_with(Path::new("/proj")));
        #[cfg(not(windows))]
        assert_eq!(
            staged,
            PathBuf::from("/proj/out/jreleaser-studio-staging/my-app.zip")
        );
    }

    #[test]
    fn create_endpoint_selection() {
        // owner 与登录用户一致（大小写不敏感）→ 用户建库端点
        assert_eq!(
            create_repo_endpoint("myowner", "myowner"),
            "https://api.github.com/user/repos"
        );
        assert_eq!(
            create_repo_endpoint("MyOwner", "myowner"),
            "https://api.github.com/user/repos"
        );
        // owner 是组织（与登录用户不一致）→ 组织建库端点
        assert_eq!(
            create_repo_endpoint("myorg", "myowner"),
            "https://api.github.com/orgs/myorg/repos"
        );
    }

    #[test]
    fn api_and_remote_urls() {
        assert_eq!(
            repo_api_url("myowner", "myrepo"),
            "https://api.github.com/repos/myowner/myrepo"
        );
        assert_eq!(
            branch_api_url("myowner", "myrepo"),
            "https://api.github.com/repos/myowner/myrepo/branches/main"
        );
        assert_eq!(
            remote_https_url("myowner", "myrepo"),
            "https://github.com/myowner/myrepo.git"
        );
        // 路径段特殊字符被编码
        assert_eq!(
            repo_api_url("my owner", "myrepo"),
            "https://api.github.com/repos/my%20owner/myrepo"
        );
    }

    #[test]
    fn credential_push_url_encodes_token() {
        assert_eq!(
            credential_push_url("myowner", "myrepo", "ghp_abc123"),
            "https://x-access-token:ghp_abc123@github.com/myowner/myrepo.git"
        );
        // Token 里的 @ / : 必须编码，避免破坏 URL 凭据段结构（整串只剩一个 @ 分隔主机）
        let url = credential_push_url("myowner", "myrepo", "a@b:c");
        assert_eq!(url.matches('@').count(), 1, "{url}");
        assert!(url.contains("%40"), "{url}");
        assert!(url.contains("%3A"), "{url}");
    }

    #[test]
    fn percent_encoding_unreserved_only() {
        assert_eq!(percent_encode("owner-1_2.x~y"), "owner-1_2.x~y");
        assert_eq!(percent_encode("a b"), "a%20b");
        assert_eq!(percent_encode("a/b"), "a%2Fb");
    }

    #[test]
    fn http_error_status_mapping() {
        let no_headers: Vec<(String, String)> = Vec::new();
        assert_eq!(map_http_error_status(401, &no_headers, ""), "invalid");
        assert_eq!(map_http_error_status(403, &no_headers, "{}"), "forbidden");
        // 限流迹象：配额耗尽 / Retry-After / 体含 rate limit
        let quota = vec![("x-ratelimit-remaining".to_string(), "0".to_string())];
        assert_eq!(map_http_error_status(403, &quota, ""), "rate_limited");
        let retry = vec![("retry-after".to_string(), "60".to_string())];
        assert_eq!(map_http_error_status(403, &retry, ""), "rate_limited");
        assert_eq!(
            map_http_error_status(
                403,
                &no_headers,
                "{\"message\":\"API rate limit exceeded\"}"
            ),
            "rate_limited"
        );
        assert_eq!(map_http_error_status(500, &no_headers, ""), "http");
        assert_eq!(map_http_error_status(422, &no_headers, ""), "http");
    }

    #[test]
    fn config_origin_detection() {
        assert!(config_contains_origin(
            "[remote \"origin\"]\n\turl = https://github.com/o/r.git\n"
        ));
        assert!(!config_contains_origin(
            "[remote \"upstream\"]\n\turl = https://github.com/up/stream.git\n"
        ));
        assert!(!config_contains_origin(
            "[core]\n\trepositoryformatversion = 0\n"
        ));
        assert!(!config_contains_origin(""));
    }

    #[test]
    fn check_ready_logic() {
        // 全就绪才 ready；任一字段缺失/未知都不是 ready
        assert!(check_result("ok", true, true, Some(true), Some(true), None).ready);
        assert!(!check_result("ok", false, true, Some(true), Some(true), None).ready);
        assert!(!check_result("ok", true, false, Some(true), Some(true), None).ready);
        assert!(!check_result("ok", true, true, Some(false), Some(false), None).ready);
        assert!(!check_result("ok", true, true, Some(true), Some(false), None).ready);
        assert!(!check_result("no_token", true, true, None, None, None).ready);
        assert!(!check_result("network", true, true, None, None, None).ready);
    }

    #[test]
    fn ensure_result_shape() {
        let r = ensure_result("ok", true, true, true, true, None);
        assert_eq!(r.status, "ok");
        assert!(r.repo_created && r.git_initialized && r.origin_added && r.initial_commit_pushed);
        assert_eq!(r.http_code, None);
        let r2 = ensure_result("http", false, false, false, false, Some(500));
        assert_eq!(r2.status, "http");
        assert_eq!(r2.http_code, Some(500));
    }
}
