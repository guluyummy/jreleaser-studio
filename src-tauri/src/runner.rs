//! 内置 JReleaser standalone 子进程执行器。
//!
//! - 资源解析：优先 Tauri `resource_dir`（打包后），其次回退开发态工作区
//!   `src-tauri/resources/jreleaser/bin/jreleaser`（Windows 兼容 `.exe` / `.bat`）。
//! - GitHub Token 仅经环境变量 `JRELEASER_GITHUB_TOKEN` 注入子进程，绝不打印到日志。
//! - 输出逐行以 `jreleaser-log` 事件实时推送到前端。

use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;

#[cfg(windows)]
use std::os::windows::process::CommandExt;

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::Command;
use tokio::time::timeout;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// 单条流水线日志事件（前端通过 `jreleaser-log` 事件接收）。
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LogEvent {
    /// `stdout` | `stderr`
    pub stream: String,
    pub line: String,
    /// 识别到的阶段：checksum/sign/release/package/announce，无匹配为 `null`。
    pub stage: Option<String>,
    /// 事件时间戳（Unix 毫秒）。
    pub timestamp: u128,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RunResult {
    pub success: bool,
    pub code: Option<i32>,
}

/// 需要识别的流水线阶段关键词（不区分大小写匹配）。
const STAGE_KEYWORDS: &[&str] = &["checksum", "sign", "release", "package", "announce"];

fn detect_stage(line: &str) -> Option<String> {
    let lower = line.to_ascii_lowercase();
    STAGE_KEYWORDS
        .iter()
        .find(|kw| lower.contains(**kw))
        .map(|kw| kw.to_string())
}

fn now_ms() -> u128 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0)
}

/// 定位内置 JReleaser 可执行文件。
///
/// 优先顺序：
/// 1. Tauri 资源目录 `resource_dir()/jreleaser/bin/jreleaser[.exe|.bat]`（打包后）
/// 2. 开发态回退：当前工作目录下的 `src-tauri/resources/jreleaser/bin/...`
/// 3. 开发态兜底：相对当前可执行文件向上查找 `src-tauri/resources/...` 或 `resources/...`
fn resolve_engine<R: tauri::Runtime>(app: &AppHandle<R>) -> Result<PathBuf, String> {
    let file_names: &[&str] = &["jreleaser", "jreleaser.exe", "jreleaser.bat"];
    let mut candidates: Vec<PathBuf> = Vec::new();
    let mut push_under = |base: PathBuf| {
        for name in file_names {
            candidates.push(base.join("bin").join(name));
        }
    };

    if let Ok(resource_dir) = app.path().resource_dir() {
        push_under(resource_dir.join("jreleaser"));
    }

    if let Ok(cwd) = std::env::current_dir() {
        push_under(cwd.join("src-tauri").join("resources").join("jreleaser"));
        push_under(cwd.join("resources").join("jreleaser"));
    }

    if let Ok(exe) = std::env::current_exe() {
        let mut dir = exe.parent().map(Path::to_path_buf);
        for _ in 0..5 {
            if let Some(d) = dir.clone() {
                push_under(d.join("resources").join("jreleaser"));
                push_under(d.join("src-tauri").join("resources").join("jreleaser"));
            }
            dir = dir.and_then(|d| d.parent().map(Path::to_path_buf));
        }
    }

    candidates
        .into_iter()
        .find(|p| p.is_file())
        .ok_or_else(|| "未找到内置 JReleaser 可执行文件（bin/jreleaser[.exe|.bat]）".to_string())
}

/// 根据候选可执行文件构造 `Command`（`.bat` 必须经 cmd.exe 执行）。
pub(crate) fn engine_command(engine: &Path) -> Command {
    #[allow(unused_mut)]
    let mut cmd = if engine
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.eq_ignore_ascii_case("bat"))
        .unwrap_or(false)
    {
        let mut c = Command::new("cmd");
        c.args(["/C", &engine.to_string_lossy()]);
        c
    } else {
        Command::new(engine)
    };
    // Windows：隐藏黑框（CREATE_NO_WINDOW），其余平台无此概念。
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);
    cmd
}

/// 在命令上设置 UTF-8 相关环境（保证 Java 输出为 UTF-8）。
fn apply_utf8_env(cmd: &mut Command) {
    cmd.env("JAVA_TOOL_OPTIONS", "-Dfile.encoding=UTF-8");
    #[cfg(windows)]
    {
        cmd.env("PYTHONIOENCODING", "UTF-8");
    }
}

fn emit_log<R: tauri::Runtime>(app: &AppHandle<R>, stream: &str, line: String) {
    let event = LogEvent {
        stream: stream.to_string(),
        stage: detect_stage(&line),
        line,
        timestamp: now_ms(),
    };
    let _ = app.emit("jreleaser-log", event);
}

/// 检测内置引擎版本：运行 `jreleaser --version` 并返回版本字符串。
#[tauri::command]
pub async fn check_engine(app: AppHandle) -> Result<String, String> {
    let engine = resolve_engine(&app)?;
    let mut cmd = engine_command(&engine);
    cmd.arg("--version")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    apply_utf8_env(&mut cmd);

    let output = timeout(Duration::from_secs(30), cmd.output())
        .await
        .map_err(|_| "检测内置引擎超时（30 秒）".to_string())?
        .map_err(|e| format!("启动内置 JReleaser 失败: {e}"))?;

    // `--version` 输出可能落到 stdout 或 stderr，合并后清理空白取有效行。
    let mut text = String::from_utf8_lossy(&output.stdout).into_owned();
    let err_text = String::from_utf8_lossy(&output.stderr);
    if !err_text.trim().is_empty() {
        if !text.trim().is_empty() {
            text.push('\n');
        }
        text.push_str(&err_text);
    }
    let version: String = text
        .lines()
        .map(str::trim)
        // 过滤 JVM 因 JAVA_TOOL_OPTIONS 产生的提示行，保持版本展示干净。
        .filter(|l| !l.is_empty() && !l.starts_with("Picked up "))
        .collect::<Vec<_>>()
        .join("\n");
    if version.is_empty() {
        return Err("内置 JReleaser 未返回版本信息".to_string());
    }
    if !output.status.success() {
        return Err(format!(
            "内置 JReleaser --version 退出异常（{}）: {}",
            output
                .status
                .code()
                .map(|c| c.to_string())
                .unwrap_or_else(|| "unknown".into()),
            version.lines().next().unwrap_or("")
        ));
    }
    Ok(version)
}

/// 以 `project_dir` 为 cwd 执行 `full-release`。
///
/// - `dry_run=true` 时追加 `--dry-run`。
/// - 从系统钥匙串读取 GitHub Token，仅通过环境变量注入子进程（不打印）。
/// - stdout/stderr 逐行以 `jreleaser-log` 事件推送（阶段识别见 [`detect_stage`]）。
#[tauri::command]
pub async fn run_release(
    app: AppHandle,
    project_dir: String,
    dry_run: bool,
) -> Result<RunResult, String> {
    let project_dir = project_dir.trim().to_string();
    if project_dir.is_empty() {
        return Err("项目目录不能为空".to_string());
    }
    if !Path::new(&project_dir).is_dir() {
        return Err(format!("项目目录不存在: {project_dir}"));
    }

    let engine = resolve_engine(&app)?;

    // Token 只进入子进程环境变量，绝不写入日志、事件或错误消息。
    let token = crate::vault::read_secret()?;

    let mut cmd = engine_command(&engine);
    cmd.arg("full-release");
    if dry_run {
        cmd.arg("--dry-run");
    }
    cmd.current_dir(&project_dir)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    if let Some(token) = token {
        cmd.env("JRELEASER_GITHUB_TOKEN", token);
    }
    apply_utf8_env(&mut cmd);

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("启动 JReleaser 失败: {e}"))?;

    let stdout_pipe = child.stdout.take().expect("stdout 已配置为 piped");
    let stderr_pipe = child.stderr.take().expect("stderr 已配置为 piped");

    let app_out = app.clone();
    let stdout_task = tokio::spawn(async move {
        let mut reader = BufReader::new(stdout_pipe).lines();
        while let Ok(Some(line)) = reader.next_line().await {
            emit_log(&app_out, "stdout", line);
        }
    });

    let app_err = app.clone();
    let stderr_task = tokio::spawn(async move {
        let mut reader = BufReader::new(stderr_pipe).lines();
        while let Ok(Some(line)) = reader.next_line().await {
            emit_log(&app_err, "stderr", line);
        }
    });

    let status = match timeout(Duration::from_secs(3600), child.wait()).await {
        Ok(Ok(status)) => status,
        Ok(Err(e)) => {
            let _ = stdout_task.await;
            let _ = stderr_task.await;
            return Err(format!("等待 JReleaser 进程失败: {e}"));
        }
        Err(_) => {
            let _ = child.kill().await;
            let _ = stdout_task.await;
            let _ = stderr_task.await;
            return Err("JReleaser 执行超时（3600 秒）".to_string());
        }
    };
    let _ = stdout_task.await;
    let _ = stderr_task.await;

    Ok(RunResult {
        success: status.success(),
        code: status.code(),
    })
}
