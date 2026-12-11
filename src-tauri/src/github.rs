//! GitHub Token 一键测活：`GET https://api.github.com/user`。
//!
//! 落点说明：独立 `github` 模块（不写入 `vault.rs`，避免钥匙串模块混入 HTTP 逻辑），
//! 仅通过 `vault::read_secret()` 复用钥匙串读取，Token 与完整响应细节永不返回前端、
//! 永不进日志/错误消息。用系统 `curl` 子进程发请求（macOS 自带、Windows 10+ 自带
//! `curl.exe`），避免引入 reqwest 原生 TLS 栈；`Cargo.toml` 本就顶置了 `serde_json`，
//! 在此仅解析响应 JSON 的 `login`。
//!
//! 错误契约（`status` 枚举，前端据此本地化，英文 UI 不会出现后端中文文案）：
//! - `ok`：回 `login` 与 `repoScope`（`yes` / `no` / `unknown`）
//! - `invalid`（401）/ `forbidden`（其余 403）/ `rate_limited`（403 且限流迹象）
//! - `network`：curl 启动失败、curl 非零退出、无 HTTP 状态码、超时等网络层失败
//! - `no_token`：钥匙串内无 Token
//! - `http`：其他非 2xx（附 `httpCode`）
//! 钥匙串本身读取失败经 `Err(String)` 上抛，前端只显示通用失败文案。

use std::process::Stdio;
use std::time::Duration;

use serde::Serialize;
use tokio::process::Command;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VerifyResult {
    pub status: String,
    pub login: Option<String>,
    pub repo_scope: Option<String>,
    pub http_code: Option<u16>,
}

impl VerifyResult {
    fn fail(status: &str, http_code: Option<u16>) -> Self {
        Self {
            status: status.to_string(),
            login: None,
            repo_scope: None,
            http_code,
        }
    }
}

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

/// 解析 `curl -i` 输出：HTTP 状态行 + 响应头（名小写化）+ 体。
/// 若含重定向等多个响应头块（以 `HTTP/` 开头），取最后一块为最终响应。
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
                headers.push((
                    name.trim().to_ascii_lowercase(),
                    value.trim().to_string(),
                ));
            }
        } else {
            body_lines.push(line);
        }
    }
    (code, headers, body_lines.join("\n"))
}

/// 测试钥匙串内已保存的 GitHub Token 是否有效，并回传登录名与 repo 权限三态。
/// async + tokio 子进程：不阻塞主线程；外层 20 秒超时须大于 curl `--max-time 15`。
#[tauri::command]
pub async fn verify_github_token() -> Result<VerifyResult, String> {
    let token = match crate::vault::read_secret()? {
        Some(token) => token,
        None => return Ok(VerifyResult::fail("no_token", None)),
    };
    let token = token.trim();
    // 含空白/控制字符的“Token”直接判无效，绝不拼进请求头（防头注入）。
    if token.is_empty() || token.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return Ok(VerifyResult::fail("invalid", None));
    }

    let mut cmd = Command::new(curl_program());
    cmd.arg("-sS")
        .arg("--max-time")
        .arg("15")
        .arg("-i")
        .arg("https://api.github.com/user")
        .arg("-H")
        .arg(format!("Authorization: Bearer {token}"))
        .arg("-H")
        .arg("Accept: application/vnd.github+json")
        .arg("-H")
        .arg("User-Agent: JReleaser-Studio")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);

    let output = match tokio::time::timeout(Duration::from_secs(20), cmd.output()).await {
        Ok(Ok(output)) => output,
        // 超时或子进程启动失败（含 curl 不在 PATH）统一归网络失败；不回传 stderr 内容。
        _ => return Ok(VerifyResult::fail("network", None)),
    };
    // curl 非零退出 = 网络/传输层失败，与 HTTP 码区分（curl 无 -f 时 HTTP 错误码退出 0）。
    if !output.status.success() {
        return Ok(VerifyResult::fail("network", None));
    }

    let text = String::from_utf8_lossy(&output.stdout).into_owned();
    let (http_code, headers, body) = parse_http_output(&text);
    let Some(code) = http_code else {
        return Ok(VerifyResult::fail("network", None));
    };

    if !(200..300).contains(&code) {
        let status = if code == 401 {
            "invalid"
        } else if code == 403 {
            // 限流迹象：剩余配额为 0、Retry-After 头、或体中含 rate limit 字样（仅内部判定，不外泄）。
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
        };
        return Ok(VerifyResult::fail(status, Some(code)));
    }

    let login = serde_json::from_str::<serde_json::Value>(&body)
        .ok()
        .and_then(|v| {
            v.get("login")
                .and_then(|login| login.as_str())
                .map(|s| s.to_string())
        });
    let Some(login) = login else {
        return Ok(VerifyResult::fail("http", Some(code)));
    };

    // X-OAuth-Scopes 头名大小写不敏感（解析时已小写化）；缺失 = 无法确认（细粒度 Token 常见）。
    let repo_scope = match headers.iter().find(|(name, _)| name == "x-oauth-scopes") {
        None => "unknown",
        Some((_, value)) => {
            if value
                .split(',')
                .any(|scope| scope.trim().eq_ignore_ascii_case("repo"))
            {
                "yes"
            } else {
                "no"
            }
        }
    };

    Ok(VerifyResult {
        status: "ok".to_string(),
        login: Some(login),
        repo_scope: Some(repo_scope.to_string()),
        http_code: Some(code),
    })
}
