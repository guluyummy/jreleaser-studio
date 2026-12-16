//! 仓库准备与产物暂存。仅对确认的空库，从隔离的临时仓库推送空根提交。
//! Token 仅从钥匙串读取，不进入 URL、参数、配置或日志。

pub(crate) mod git;
use git::Origin;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;
use tokio::io::AsyncWriteExt;

use serde::Serialize;
use tauri::{AppHandle, Emitter};
use tokio::process::Command;

/// 进度事件名（前端 `listen('github-repo-setup-progress')`）。
const PROGRESS_EVENT: &str = "github-repo-setup-progress";
/// 远端为空时创建的初始化提交信息（空提交，不包含任何工作区文件）。
const INITIAL_COMMIT_MESSAGE: &str = "chore: initialize repository for release";
/// 临时仓库专用的提交身份。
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
    pub default_branch: Option<String>,
    pub empty: Option<bool>,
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

/// 仅允许 GitHub 名称字符，避免 URL 路径歧义。
fn is_valid_owner_or_repo(value: &str) -> bool {
    let v = value.trim();
    !matches!(v, "" | "." | "..")
        && v.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"-._".contains(&b))
}

pub(crate) fn validate_owner_repo(owner: &str, repo: &str) -> bool {
    is_valid_owner_or_repo(owner) && is_valid_owner_or_repo(repo)
}

/// 百分号编码：仅保留无保留字符（字母、数字、`-._~`），其余字节 `%XX`。
pub(crate) fn percent_encode(value: &str) -> String {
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

pub(crate) fn repo_api_url(owner: &str, repo: &str) -> String {
    format!(
        "https://api.github.com/repos/{}/{}",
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
pub(crate) fn remote_https_url(owner: &str, repo: &str) -> String {
    format!("https://github.com/{}/{}.git", owner.trim(), repo.trim())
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
pub(crate) fn token_is_plausible(token: &str) -> bool {
    let token = token.trim();
    !token.is_empty() && !token.chars().any(|c| c.is_whitespace() || c.is_control())
}

/// HTTP 错误码 → `status` 映射（与 `verify_github_token` 同风格）：
/// 401 → invalid；403 且有限流迹象 → rate_limited，其余 403 → forbidden；其余 → http。
pub(crate) fn map_http_error_status(
    code: u16,
    headers: &[(String, String)],
    body: &str,
) -> &'static str {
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

pub(crate) struct HttpResponse {
    pub(crate) code: u16,
    pub(crate) headers: Vec<(String, String)>,
    pub(crate) body: String,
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
pub(crate) async fn github_api(
    token: &str,
    method: &str,
    url: &str,
    json_body: Option<&str>,
) -> Result<HttpResponse, ()> {
    let mut cmd = Command::new(curl_program());
    cmd.arg("-q") // 禁用用户 curlrc（含跟踪、重定向等选项）
        .arg("-sS")
        .arg("--max-time")
        .arg("15")
        .arg("-i")
        .arg("-X")
        .arg(method)
        .arg(url)
        .arg("-H")
        .arg("@-")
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
    cmd.stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    let request = async {
        let mut child = cmd.spawn().map_err(|_| ())?;
        let mut stdin = child.stdin.take().ok_or(())?;
        stdin
            .write_all(format!("Authorization: Bearer {token}\n").as_bytes())
            .await
            .map_err(|_| ())?;
        drop(stdin);
        child.wait_with_output().await.map_err(|_| ())
    };
    let output = tokio::time::timeout(Duration::from_secs(20), request)
        .await
        .map_err(|_| ())??;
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

mod setup;
use setup::Target;

#[tauri::command]
pub async fn check_github_repo_ready(
    project_dir: String,
    owner: String,
    repo: String,
) -> Result<CheckResult, String> {
    let target = Target::new(Path::new(project_dir.trim()), owner.trim(), repo.trim());
    Ok(target.check(crate::vault::read_secret).await)
}

#[tauri::command]
pub async fn ensure_github_repo_ready(
    app: AppHandle,
    project_dir: String,
    owner: String,
    repo: String,
    is_public: Option<bool>,
) -> Result<EnsureResult, String> {
    let target = Target::new(Path::new(project_dir.trim()), owner.trim(), repo.trim());
    target
        .ensure(
            is_public.unwrap_or(true),
            crate::vault::read_secret,
            |step, state| emit_progress(&app, step, state),
        )
        .await
}

/// 云端一键新建空白仓库：缺 origin 或远程仓库不存在时，只创建空白远程仓库
/// （`auto_init=false`）并关联 origin、必要时本地 `git init`，绝不推空根提交、
/// 绝不推用户本地提交（否则后续上传代码会误判远端领先并拦截）。
#[tauri::command]
pub async fn create_blank_github_repo(
    project_dir: String,
    owner: String,
    repo: String,
    is_public: Option<bool>,
) -> Result<EnsureResult, String> {
    let target = Target::new(Path::new(project_dir.trim()), owner.trim(), repo.trim());
    target
        .create_blank_repo(is_public.unwrap_or(true), crate::vault::read_secret)
        .await
}

/* ---------------- 命令：产物文件名空格清洗暂存 ---------------- */

/// 产物文件名（仅 basename）含空格时，流式复制到
/// `<projectDir>/out/jreleaser-studio-staging/` 并把空格替换为 `-`；
/// 无空格原样返回。以独占方式创建目标，避免并发导入覆盖已有文件。
#[tauri::command]
pub async fn stage_artifact_with_clean_name(
    project_dir: String,
    source_path: String,
) -> Result<StageResult, String> {
    tokio::task::spawn_blocking(move || stage_artifact_blocking(project_dir, source_path))
        .await
        .map_err(|_| "staging_failed".to_string())?
}

fn stage_artifact_blocking(
    project_dir: String,
    source_path: String,
) -> Result<StageResult, String> {
    use std::fs;
    use std::io::{ErrorKind, Read, Write};
    let dir_path = Path::new(&project_dir);
    if !dir_path.is_dir() {
        return Err("invalid_project".into());
    }
    let source = Path::new(&source_path);
    if !source.is_file() {
        return Err("source_missing".into());
    }
    let original_name = source
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or("unsafe_path")?;
    let (cleaned_name, was_renamed) = clean_basename(original_name);
    if !was_renamed {
        return Ok(StageResult {
            original_path: source_path.clone(),
            staged_path: source_path,
            cleaned_file_name: cleaned_name,
            was_renamed: false,
        });
    }
    let root = fs::canonicalize(dir_path).map_err(|_| "invalid_project")?;
    let mut folder = dir_path.to_path_buf();
    for part in ["out", STAGING_DIR] {
        folder.push(part);
        if let Err(e) = fs::create_dir(&folder) {
            if e.kind() != ErrorKind::AlreadyExists {
                return Err("staging_failed".into());
            }
        }
        let real = fs::canonicalize(&folder).map_err(|_| "staging_failed")?;
        if !real.starts_with(&root) || real == root {
            return Err("unsafe_path".into());
        }
    }
    let mut input = fs::File::open(source).map_err(|_| "staging_failed")?;
    let split = if cleaned_name.to_ascii_lowercase().ends_with(".tar.gz") {
        cleaned_name.len() - 7
    } else {
        cleaned_name.rfind('.').unwrap_or(cleaned_name.len())
    };
    let (stem, extension) = cleaned_name.split_at(split);
    let mut index = 1u64;
    loop {
        let name = if index == 1 {
            cleaned_name.clone()
        } else {
            format!("{stem}-{index}{extension}")
        };
        let staged = staging_path(dir_path, &name);
        let mut output = match fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&staged)
        {
            Ok(file) => file,
            Err(e) if e.kind() == ErrorKind::AlreadyExists => {
                index += 1;
                continue;
            }
            Err(_) => return Err("staging_failed".into()),
        };
        // 1 MiB 流式缓冲复制：单次 spawn_blocking 内完成，避免 tokio::io::copy 默认 8 KiB
        // 分块导致大体积安装包（数十至数百 MB）产生上万次线程池调度。
        let mut buf = vec![0u8; 1024 * 1024];
        let copy_res = (|| -> std::io::Result<()> {
            loop {
                let n = input.read(&mut buf)?;
                if n == 0 {
                    break;
                }
                output.write_all(&buf[..n])?;
            }
            output.flush()
        })();
        if copy_res.is_err() {
            drop(output);
            let _ = fs::remove_file(&staged);
            return Err("staging_failed".into());
        }
        return Ok(StageResult {
            original_path: source_path,
            staged_path: staged.to_string_lossy().into_owned(),
            cleaned_file_name: name,
            was_renamed: true,
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::{Path, PathBuf};

    #[tokio::test]
    async fn concurrent_staging_preserves_originals_and_existing_target() {
        use std::fs;
        let root = git::TempRepo::create().unwrap();
        let dir = root.0.to_str().unwrap().to_owned();
        let existing = staging_path(&root.0, "My-App.tar.gz");
        fs::create_dir_all(existing.parent().unwrap()).unwrap();
        fs::write(&existing, b"previous").unwrap();
        let source = |arch: &str| {
            let folder = root.0.join(arch);
            fs::create_dir(&folder).unwrap();
            let file = folder.join("My App.tar.gz");
            fs::write(&file, arch).unwrap();
            file.to_str().unwrap().to_owned()
        };
        let a = source("arm64");
        let b = source("x64");
        let (first, second) = tokio::join!(
            stage_artifact_with_clean_name(dir.clone(), a.clone()),
            stage_artifact_with_clean_name(dir, b.clone())
        );
        let results = [first.unwrap(), second.unwrap()];
        assert_ne!(results[0].staged_path, results[1].staged_path);
        for (result, path, contents) in [(&results[0], a, "arm64"), (&results[1], b, "x64")] {
            assert_eq!(result.original_path, path);
            assert_eq!(fs::read_to_string(path).unwrap(), contents);
            assert_eq!(fs::read_to_string(&result.staged_path).unwrap(), contents);
            assert!(matches!(
                result.cleaned_file_name.as_str(),
                "My-App-2.tar.gz" | "My-App-3.tar.gz"
            ));
        }
        assert_eq!(fs::read(existing).unwrap(), b"previous");
    }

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
