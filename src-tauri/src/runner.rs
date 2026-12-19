//! 内置 JReleaser standalone 子进程执行器。
//!
//! - 资源解析：优先 Tauri `resource_dir`（打包后），其次回退开发态工作区
//!   `src-tauri/resources/jreleaser/bin/jreleaser`（Windows 兼容 `.exe` / `.bat`）。
//! - GitHub Token 仅经环境变量 `JRELEASER_GITHUB_TOKEN` 注入子进程，绝不打印到日志。
//! - 输出逐行以 `jreleaser-log` 事件实时推送到前端。

use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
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
    /// 用户经 `cancel_release` 中途取消时为 `true`（前端据此保持失败态并显示已取消文案）。
    #[serde(default)]
    pub cancelled: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CancelResult {
    pub cancelled: bool,
}

/// 当前正在运行的 JReleaser 子进程句柄（全局单例，支撑流水线中途取消）。
///
/// 并发模型：外层 `std::Mutex<Option<Arc<...>>>` 只作句柄槽；内层
/// `Arc<std::sync::Mutex<Child>>` 让等待循环（try_wait）与 `cancel_release`
/// （同步命令内 `start_kill`）共持同一子进程。选用同步 std Mutex 而非
/// `tokio::sync::Mutex`：`try_wait`/`start_kill` 都是同步调用，临界区仅瞬间持有，
/// 绝不跨 await 持锁——若用 async Mutex 包裹 Child 供等待，直接在锁作用域内
/// `.await` 等待会跨 await 持锁、阻塞取消方拿锁；且 `Child` 的 `wait` 需要
/// `&mut self` 并发独占，套 async Mutex 同样只能串行化等待。轮询 try_wait
/// 解耦了“等待”与“杀进程”两条路径。
static RUNNING_CHILD: Mutex<Option<Arc<Mutex<tokio::process::Child>>>> = Mutex::new(None);

/// 本轮运行是否被 cancel_release 请求取消（cancel 在同步命令里置位，
/// run_release 的 try_wait 轮询退出后读取并复位，据此回 cancelled=true）。
static CANCEL_REQUESTED: AtomicBool = AtomicBool::new(false);

/// 需要识别的流水线阶段关键词（不区分大小写匹配）。
const STAGE_KEYWORDS: &[&str] = &["checksum", "sign", "release", "package", "announce"];

fn contains_ascii_ignore_case(haystack: &str, needle: &[u8]) -> bool {
    let h = haystack.as_bytes();
    if needle.len() > h.len() {
        return false;
    }
    h.windows(needle.len())
        .any(|w| w.eq_ignore_ascii_case(needle))
}

fn detect_stage(line: &str) -> Option<String> {
    STAGE_KEYWORDS
        .iter()
        .find(|kw| contains_ascii_ignore_case(line, kw.as_bytes()))
        .map(|kw| (*kw).to_string())
}

fn now_ms() -> u128 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0)
}

/// Windows 引擎文件名优先级：先 `.exe`、`.bat`（`.bat` 经 cmd.exe 执行，
/// 见 `engine_command`），再裸名；顺序即命中优先级。
#[cfg(windows)]
const ENGINE_FILE_NAMES: &[&str] = &["jreleaser.exe", "jreleaser.bat", "jreleaser"];
/// 非 Windows 只有裸名脚本。
#[cfg(not(windows))]
const ENGINE_FILE_NAMES: &[&str] = &["jreleaser"];

/// 纯函数：由四个基准路径生成有序的引擎候选路径（去重保序），不做任何 IO。
/// `resolve_engine` 只负责喂入真实基准并取首个存在者。
///
/// 候选顺序：
/// a) Tauri `resource_dir` 两种布局：`<resource_dir>/jreleaser/bin/...` 与
///    `<resource_dir>/resources/jreleaser/bin/...`。后者是打包真实落点：
///    `tauri.conf` 的 `bundle.resources = ["resources/jreleaser"]` 保留相对路径，
///    打包后为 `Contents/Resources/resources/jreleaser/bin/jreleaser`，
///    而 `resource_dir` 在 macOS 上即 `Contents/Resources`，故须多一层 `resources/`。
/// b) 编译期 `env!("CARGO_MANIFEST_DIR")/resources/jreleaser/bin/...`：
///    `tauri dev` 时绝对可靠（manifest dir 即 `src-tauri/`），与 cwd 无关；
///    打包机器上该路径不存在时只是无效候选，无害。
/// c) cwd 相对布局（保留）：`src-tauri/resources/jreleaser` 与 `resources/jreleaser`。
/// d) exe 祖先向上 6 层，每层生成 `resources/jreleaser`、
///    `src-tauri/resources/jreleaser`，以及 `.app` 布局的
///    `Resources/resources/jreleaser`（exe 在 `Contents/MacOS/` 下时，
///    向上走到 `Contents` 与 `.app` 两级均能命中打包落点）。
fn engine_candidates(
    resource_dir: Option<PathBuf>,
    manifest_dir: PathBuf,
    cwd: Option<PathBuf>,
    exe: Option<PathBuf>,
) -> Vec<PathBuf> {
    let mut candidates: Vec<PathBuf> = Vec::new();
    let mut push_under = |base: PathBuf| {
        for name in ENGINE_FILE_NAMES {
            candidates.push(base.join("bin").join(name));
        }
    };

    // a) Tauri 资源目录（打包后，含真实落点多一层 resources）
    if let Some(resource_dir) = resource_dir {
        push_under(resource_dir.join("jreleaser"));
        push_under(resource_dir.join("resources").join("jreleaser"));
    }

    // b) 编译期 manifest 目录（tauri dev 绝对可靠）
    push_under(manifest_dir.join("resources").join("jreleaser"));

    // c) cwd 相对布局
    if let Some(cwd) = cwd {
        push_under(cwd.join("src-tauri").join("resources").join("jreleaser"));
        push_under(cwd.join("resources").join("jreleaser"));
    }

    // d) exe 向上 6 层祖先，含 .app 布局
    if let Some(exe) = exe {
        let mut dir = exe.parent().map(Path::to_path_buf);
        for _ in 0..6 {
            if let Some(d) = dir.clone() {
                push_under(d.join("resources").join("jreleaser"));
                push_under(d.join("src-tauri").join("resources").join("jreleaser"));
                push_under(d.join("Resources").join("resources").join("jreleaser"));
            }
            dir = dir.and_then(|d| d.parent().map(Path::to_path_buf));
        }
    }

    // 去重保序：dev 布局下 manifest/cwd/exe 祖先常指向同一物理路径。
    let mut seen = std::collections::HashSet::new();
    candidates.retain(|p| seen.insert(p.clone()));
    candidates
}

/// 命中后保证 Unix 下可执行：打包/解压可能丢失执行位，非 Windows 补 `0o755`。
/// 已可执行则无操作；`.bat` / `.exe` 跳过；失败不阻断主流程（仅忽略）。
fn ensure_executable(path: &Path) {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let is_batch_or_exe = path
            .extension()
            .and_then(|e| e.to_str())
            .map(|e| e.eq_ignore_ascii_case("bat") || e.eq_ignore_ascii_case("exe"))
            .unwrap_or(false);
        if is_batch_or_exe {
            return;
        }
        let already_executable = std::fs::metadata(path)
            .map(|m| m.permissions().mode() & 0o111 != 0)
            .unwrap_or(false);
        if !already_executable {
            let _ = std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o755));
        }
    }
    #[cfg(not(unix))]
    {
        let _ = path;
    }
}

/// 定位内置 JReleaser 可执行文件（候选生成见 `engine_candidates`），命中后缓存路径。
fn resolve_engine<R: tauri::Runtime>(app: &AppHandle<R>) -> Result<PathBuf, String> {
    static CACHED_ENGINE: Mutex<Option<PathBuf>> = Mutex::new(None);
    if let Ok(guard) = CACHED_ENGINE.lock() {
        if let Some(cached) = guard.as_ref() {
            if cached.is_file() {
                return Ok(cached.clone());
            }
        }
    }

    let resource_dir = app.path().resource_dir().ok();
    let manifest_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let cwd = std::env::current_dir().ok();
    let exe = std::env::current_exe().ok();

    let found = engine_candidates(resource_dir, manifest_dir, cwd, exe)
        .into_iter()
        .find(|p| p.is_file())
        .ok_or_else(|| "未找到内置 JReleaser 可执行文件（bin/jreleaser[.exe|.bat]）".to_string())?;
    ensure_executable(&found);
    if let Ok(mut guard) = CACHED_ENGINE.lock() {
        *guard = Some(found.clone());
    }
    Ok(found)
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

    // 已有发布在运行：直接拒绝，防止双开互抢同一子进程句柄。前端另以按钮禁用防连点。
    {
        let slot = RUNNING_CHILD
            .lock()
            .map_err(|_| "发布状态锁定失败，请重试".to_string())?;
        if slot.is_some() {
            return Err("已有发布在运行".to_string());
        }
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

    let child = cmd
        .spawn()
        .map_err(|e| format!("启动 JReleaser 失败: {e}"))?;

    // spawn 后立即登记到全局槽，供 cancel_release 拿同一 Arc 句柄杀进程。
    let shared_child = Arc::new(Mutex::new(child));
    {
        let mut slot = RUNNING_CHILD
            .lock()
            .map_err(|_| "发布状态锁定失败，请重试".to_string())?;
        // 登记瞬间若已有句柄（理论上已被开头的 is_some 检查拦下），
        // 撤销本次子进程，避免句柄被覆盖导致旧进程失控。
        if slot.is_some() {
            drop(slot);
            let _ = shared_child.lock().map(|mut c| c.start_kill());
            return Err("已有发布在运行".to_string());
        }
        *slot = Some(Arc::clone(&shared_child));
    }

    // 所有退出路径都要清槽：注册清理闭包并在每条返回路径上调用。
    let clear_running = || {
        if let Ok(mut slot) = RUNNING_CHILD.lock() {
            *slot = None;
        }
    };

    let (stdout_pipe, stderr_pipe) = {
        let mut guard = match shared_child.lock() {
            Ok(guard) => guard,
            Err(_) => {
                clear_running();
                return Err("发布状态锁定失败，请重试".to_string());
            }
        };
        (
            guard.stdout.take().expect("stdout 已配置为 piped"),
            guard.stderr.take().expect("stderr 已配置为 piped"),
        )
    };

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

    // 等待循环：轮询 try_wait（同步调用，内层锁仅瞬间持有、绝不跨 await）。
    // cancel_release 另一任务可随时拿同一把锁调 start_kill()；进程被终止后
    // 下一轮 try_wait 即返回退出码，再结合向上标记的 cancelled 标志判定。
    let deadline = tokio::time::Instant::now() + Duration::from_secs(3600);
    let status = loop {
        // try_wait 是同步调用、锁仅瞬间持有；结果先取到 owned 状态再判，
        // 避免 MutexGuard 跨 await 驻留（Guard 非 Send 会使命令 Future 非 Send）。
        let polled = match shared_child.lock() {
            Ok(mut guard) => guard.try_wait(),
            Err(poisoned) => {
                let mut guard = poisoned.into_inner();
                guard.try_wait()
            }
        };
        match polled {
            Ok(Some(status)) => break status,
            Ok(None) => {
                if tokio::time::Instant::now() >= deadline {
                    if let Ok(mut guard) = shared_child.lock() {
                        let _ = guard.start_kill();
                    }
                    let _ = stdout_task.await;
                    let _ = stderr_task.await;
                    clear_running();
                    return Err("JReleaser 执行超时（3600 秒）".to_string());
                }
            }
            Err(e) => {
                let _ = stdout_task.await;
                let _ = stderr_task.await;
                clear_running();
                return Err(format!("等待 JReleaser 进程失败: {e}"));
            }
        }
        tokio::time::sleep(Duration::from_millis(25)).await;
    };
    let _ = stdout_task.await;
    let _ = stderr_task.await;

    // 已退出：若句柄槽仍指向本次子进程则清空（cancel_release 本身不清槽，
    // 由这里统一确定性清理，避免死句柄残留）。
    clear_running();
    let was_cancelled = CANCEL_REQUESTED.swap(false, Ordering::SeqCst);

    Ok(RunResult {
        success: status.success() && !was_cancelled,
        code: status.code(),
        cancelled: was_cancelled,
    })
}

/// 取消正在运行的发布（同步命令，幂等）。
///
/// 实现：锁全局槽取 Arc 后短暂持内层锁调用 tokio `Child::start_kill()`——
/// 该方法是同步的（仅发终止信号，不等退出），故同步命令可直接调用；
/// 真正的等待收尾由 `run_release` 的 try_wait 轮询完成。
/// 无进程在运行时返回 `cancelled: false`（不报错）。
/// Windows 局限：直接子进程为 `cmd /C jreleaser.bat` 时，杀 cmd 本体不保证
/// 其孙进程 java 一并终止（无进程树清理），详见总结。
#[tauri::command]
pub fn cancel_release() -> Result<CancelResult, String> {
    let shared = {
        let slot = RUNNING_CHILD
            .lock()
            .map_err(|_| "发布状态锁定失败，请重试".to_string())?;
        slot.clone()
    };
    let Some(shared) = shared else {
        return Ok(CancelResult { cancelled: false });
    };
    let killed = {
        let mut guard = shared
            .lock()
            .map_err(|_| "发布状态锁定失败，请重试".to_string())?;
        CANCEL_REQUESTED.store(true, Ordering::SeqCst);
        // start_kill 为同步方法（仅发终止信号不等退出），同步命令可直接调用。
        guard.start_kill().is_ok()
    };
    Ok(CancelResult { cancelled: killed })
}

#[cfg(test)]
mod tests {
    use super::engine_candidates;
    use std::path::PathBuf;

    fn has(candidates: &[PathBuf], expected: &str) -> bool {
        candidates.iter().any(|p| p == &PathBuf::from(expected))
    }

    /// a) 打包后真实落点：resource_dir=.../Contents/Resources 时
    ///    须包含 .../Contents/Resources/resources/jreleaser/bin/jreleaser
    ///    （bundle.resources 保留相对路径造成的双层 resources）。
    #[test]
    fn packaged_layout_via_resource_dir() {
        let resource_dir = PathBuf::from("/Applications/JReleaser Studio.app/Contents/Resources");
        let manifest_dir = PathBuf::from("/build/src-tauri");
        let c = engine_candidates(Some(resource_dir), manifest_dir, None, None);
        // 旧布局（无双层 resources）也保留在列表中
        #[cfg(windows)]
        assert!(
            has(
                &c,
                "/Applications/JReleaser Studio.app/Contents/Resources/jreleaser/bin/jreleaser.exe"
            ),
            "{c:?}"
        );
        #[cfg(not(windows))]
        assert!(
            has(
                &c,
                "/Applications/JReleaser Studio.app/Contents/Resources/jreleaser/bin/jreleaser"
            ),
            "{c:?}"
        );
        // 打包真实落点（双层 resources）必须命中
        #[cfg(windows)]
        assert!(has(&c, "/Applications/JReleaser Studio.app/Contents/Resources/resources/jreleaser/bin/jreleaser.exe"), "{c:?}");
        #[cfg(not(windows))]
        assert!(has(&c, "/Applications/JReleaser Studio.app/Contents/Resources/resources/jreleaser/bin/jreleaser"), "{c:?}");
        // 打包落点应排在旧布局之后、manifest 候选之前
        let idx_double = c
            .iter()
            .position(|p| {
                p.ends_with("resources/jreleaser/bin/jreleaser")
                    || p.ends_with("resources/jreleaser\\bin\\jreleaser.exe")
            })
            .unwrap();
        let idx_manifest = c
            .iter()
            .position(|p| p.to_string_lossy().contains("/build/src-tauri"))
            .unwrap();
        assert!(
            idx_double < idx_manifest,
            "resource_dir 候选应优先于 manifest 候选: {c:?}"
        );
    }

    /// b) tauri dev：manifest_dir 即 src-tauri 目录，与 cwd 无关也必须命中。
    #[test]
    fn dev_layout_via_manifest_dir() {
        let manifest_dir = PathBuf::from("/Volumes/external/workplace/new/src-tauri");
        let c = engine_candidates(None, manifest_dir, None, None);
        #[cfg(windows)]
        assert!(
            has(
                &c,
                "/Volumes/external/workplace/new/src-tauri/resources/jreleaser/bin/jreleaser.exe"
            ),
            "{c:?}"
        );
        #[cfg(not(windows))]
        assert!(
            has(
                &c,
                "/Volumes/external/workplace/new/src-tauri/resources/jreleaser/bin/jreleaser"
            ),
            "{c:?}"
        );
    }

    /// c) cwd 保留两种相对布局；且没有 cwd 时不应凭空生成 cwd 候选。
    #[test]
    fn cwd_layouts_preserved() {
        let manifest_dir = PathBuf::from("/tmp/manifest/src-tauri");
        let with_cwd = engine_candidates(
            None,
            manifest_dir.clone(),
            Some(PathBuf::from("/work/proj")),
            None,
        );
        #[cfg(not(windows))]
        {
            assert!(
                has(
                    &with_cwd,
                    "/work/proj/src-tauri/resources/jreleaser/bin/jreleaser"
                ),
                "{with_cwd:?}"
            );
            assert!(
                has(&with_cwd, "/work/proj/resources/jreleaser/bin/jreleaser"),
                "{with_cwd:?}"
            );
        }
        let without = engine_candidates(None, manifest_dir, None, None);
        assert!(
            !without
                .iter()
                .any(|p| p.to_string_lossy().contains("/work/proj")),
            "{without:?}"
        );
    }

    /// d-dev) exe 在 src-tauri/target/debug/ 下时，向上祖先应命中
    ///      <proj>/src-tauri/resources/jreleaser/bin/jreleaser。
    #[test]
    fn dev_exe_ancestors_hit_project_resources() {
        let manifest_dir = PathBuf::from("/elsewhere/src-tauri");
        let exe = PathBuf::from(
            "/Volumes/external/workplace/new/src-tauri/target/debug/jreleaser-desktop",
        );
        let c = engine_candidates(None, manifest_dir, None, Some(exe));
        #[cfg(not(windows))]
        assert!(
            has(
                &c,
                "/Volumes/external/workplace/new/src-tauri/resources/jreleaser/bin/jreleaser"
            ),
            "{c:?}"
        );
        #[cfg(windows)]
        assert!(
            has(
                &c,
                "/Volumes/external/workplace/new/src-tauri/resources/jreleaser/bin/jreleaser.exe"
            ),
            "{c:?}"
        );
    }

    /// d-app) exe 在 Contents/MacOS/ 下时，祖先 Contents 与 .app 两级都应能
    ///      生成打包落点候选 .../Contents/Resources/resources/jreleaser/bin/jreleaser：
    ///      - 祖先=.app 时靠 Resources/resources 布局；
    ///      - 祖先=Contents 时靠 resources 布局（Contents/resources/... 不存在，但无害，
    ///        真正命中点是 .app 那一级）。
    #[test]
    fn app_exe_ancestors_hit_packaged_layout() {
        let manifest_dir = PathBuf::from("/build-machine/src-tauri");
        let exe =
            PathBuf::from("/Applications/JReleaser Studio.app/Contents/MacOS/jreleaser-desktop");
        let c = engine_candidates(None, manifest_dir, None, Some(exe));
        #[cfg(not(windows))]
        {
            // 祖先=.app 的 Resources/resources 布局 = 真实落点
            assert!(has(&c, "/Applications/JReleaser Studio.app/Resources/resources/jreleaser/bin/jreleaser"), "{c:?}");
            // 祖先=Contents 的 resources 布局也在列表中（顺序在前但文件不存在，无害）
            assert!(
                has(
                    &c,
                    "/Applications/JReleaser Studio.app/Contents/resources/jreleaser/bin/jreleaser"
                ),
                "{c:?}"
            );
        }
        #[cfg(windows)]
        {
            assert!(has(&c, "/Applications/JReleaser Studio.app/Resources/resources/jreleaser/bin/jreleaser.exe"), "{c:?}");
            assert!(has(&c, "/Applications/JReleaser Studio.app/Contents/resources/jreleaser/bin/jreleaser.exe"), "{c:?}");
        }
    }

    /// 文件名优先级：Windows 先 .exe 再 .bat 再裸名；非 Windows 只有裸名。
    /// 同一基址下相邻候选断言相对顺序。
    #[test]
    fn engine_file_name_priority() {
        let manifest_dir = PathBuf::from("/m/src-tauri");
        let c = engine_candidates(None, manifest_dir, None, None);
        #[cfg(windows)]
        {
            let exe = c
                .iter()
                .position(|p| {
                    p == &PathBuf::from("/m/src-tauri/resources/jreleaser/bin/jreleaser.exe")
                })
                .expect("exe candidate");
            let bat = c
                .iter()
                .position(|p| {
                    p == &PathBuf::from("/m/src-tauri/resources/jreleaser/bin/jreleaser.bat")
                })
                .expect("bat candidate");
            let bare = c
                .iter()
                .position(|p| p == &PathBuf::from("/m/src-tauri/resources/jreleaser/bin/jreleaser"))
                .expect("bare candidate");
            assert!(exe < bat && bat < bare, "{c:?}");
        }
        #[cfg(not(windows))]
        {
            assert!(
                has(&c, "/m/src-tauri/resources/jreleaser/bin/jreleaser"),
                "{c:?}"
            );
            assert!(
                !has(&c, "/m/src-tauri/resources/jreleaser/bin/jreleaser.exe"),
                "{c:?}"
            );
            assert!(
                !has(&c, "/m/src-tauri/resources/jreleaser/bin/jreleaser.bat"),
                "{c:?}"
            );
        }
    }

    /// 去重保序：dev 下 manifest 与 cwd/exe 祖先重合时同一路径只出现一次，
    /// 且首次出现位置不变（不被后面的重复项顶掉优先级）。
    #[test]
    fn candidates_deduplicated_in_order() {
        let manifest_dir = PathBuf::from("/p/src-tauri");
        let exe = PathBuf::from("/p/src-tauri/target/debug/jreleaser-desktop");
        let c = engine_candidates(
            None,
            manifest_dir.clone(),
            Some(PathBuf::from("/p")),
            Some(exe),
        );
        for (i, p) in c.iter().enumerate() {
            assert!(c[i + 1..].iter().all(|q| q != p), "重复候选 {p:?}: {c:?}");
        }
        #[cfg(not(windows))]
        {
            let first = c
                .iter()
                .position(|p| p == &PathBuf::from("/p/src-tauri/resources/jreleaser/bin/jreleaser"))
                .unwrap();
            // manifest 候选排在 cwd/exe 候选之前
            let cwd_pos = c
                .iter()
                .position(|p| p == &PathBuf::from("/p/resources/jreleaser/bin/jreleaser"))
                .unwrap();
            assert!(first < cwd_pos, "{c:?}");
        }
    }
}
