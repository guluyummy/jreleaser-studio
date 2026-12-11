//! 系统外观（深色/浅色）读取与广播。
//!
//! 双端实现方式（原生 API，无平台补丁）：
//! - 本文件不直接读写注册表（Windows）或 NSUserDefaults（macOS）。
//!   窗口主题由 Tauri 2.13 原生能力提供：`Window::theme()` /
//!   `WebviewWindow::theme()` 返回当前生效主题；当窗口未显式设置
//!   theme（tauri.conf.json 不写 `theme` 字段）时，窗口跟随系统，
//!   系统主题变化时 Tauri 投递 `WindowEvent::ThemeChanged` 并同时
//!   向前端发出 `tauri://theme-changed`。
//! - `tauri::Theme` 枚举经核对只有 `Light` / `Dark` 两值（无
//!   followSystem 变体；JS 侧类型亦为 `'light' | 'dark'`），
//!   因此映射就是一一对应到小写字符串，注释于此说明，不臆造字段。
//!
//! 前后端契约：
//! - 命令 `get_system_theme` -> `"light" | "dark"`。
//! - 事件 `system-theme-changed`，payload 同为 `"light" | "dark"`
//!   （字符串裸 payload，前端 `listen<'light'|'dark'>`）。
//!   该自定义事件与原生 `tauri://theme-changed` 并存：原生事件
//!   只带窗口级通知；本模块转发为应用级自定义事件，方便前端
//!   只订阅一个明确的契约名。

use tauri::{AppHandle, Emitter, Manager, Theme, WindowEvent};

/// 前端自定义事件名（payload 为 "light" | "dark"）。
pub const SYSTEM_THEME_CHANGED_EVENT: &str = "system-theme-changed";

/// 将原生 `Theme` 映射为前端约定的小写字符串。
pub fn theme_to_str(theme: Theme) -> &'static str {
    match theme {
        Theme::Dark => "dark",
        Theme::Light => "light",
        // Theme 为 #[non_exhaustive]，未来新增变体时按浅色兜底（与前端默认一致）。
        _ => "light",
    }
}

/// 读取当前窗口生效主题并映射为小写字符串。
///
/// 取窗口策略：优先名为 `main` 的窗口（与 capabilities 的
/// windows 配置一致），找不到时回退到任意已创建窗口；都不可用
/// 时回退 `"light"`（浅色兜底，与前端默认 data-theme 一致），
/// 保证命令永不失败、前端任何情况下都能拿到可判定值。
fn current_system_theme(app: &AppHandle) -> &'static str {
    // 优先主窗口（capabilities 配置的窗口 label 为 "main"）；
    // 找不到时回退任意已创建 WebviewWindow，最终回退 "light"。
    // WebviewWindow::theme() 内部转发到其 Window::theme()，同一原生实现。
    if let Some(window) = app.get_webview_window("main") {
        if let Ok(theme) = window.theme() {
            return theme_to_str(theme);
        }
    }
    if let Some(window) = app.webview_windows().into_values().next() {
        if let Ok(theme) = window.theme() {
            return theme_to_str(theme);
        }
    }
    "light"
}

/// 前端启动时调用，读取系统当前主题。
#[tauri::command]
pub fn get_system_theme(app: AppHandle) -> Result<String, String> {
    Ok(current_system_theme(&app).to_string())
}

/// 注册应用级窗口事件监听：系统主题变化时向前端 emit
/// `system-theme-changed`（payload 为 "light" | "dark"）。
///
/// 接法（官方 `Builder::on_window_event`，签名
/// `Fn(&Window<R>, &WindowEvent)`）：窗口未显式设置 theme 时，
/// 系统外观变化即投递 `WindowEvent::ThemeChanged(Theme)`。
/// 此处不筛选窗口 label——本应用只有一个主窗口，全量转发即可；
/// emit 走 AppHandle 广播到全部前端窗口，前端只订阅一次。
pub fn register_theme_listener<R: tauri::Runtime>(builder: tauri::Builder<R>) -> tauri::Builder<R> {
    builder.on_window_event(|window, event| {
        if let WindowEvent::ThemeChanged(theme) = event {
            let _ = window
                .app_handle()
                .emit(SYSTEM_THEME_CHANGED_EVENT, theme_to_str(*theme));
        }
    })
}
