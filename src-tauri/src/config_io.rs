//! 项目配置文件的读写（仅限项目目录下的固定文件名 `jreleaser.yml`）。
//!
//! 设计取舍：不为前端开放通用文件系统权限；读写只经这两个命令完成，
//! 路径被钳制在用户选定的项目目录内（文件名固定），防止目录穿越。
//! 前端仍使用系统文件对话框选择项目目录与产物文件。

use std::path::{Path, PathBuf};

/// 配置文件固定文件名。
const CONFIG_FILE_NAME: &str = "jreleaser.yml";
/// 读取上限：配置文件不会很大，超过即拒绝，避免误读二进制/大文件。
const MAX_READ_BYTES: u64 = 1_048_576;
/// 写入上限，与读取保持一致。
const MAX_WRITE_BYTES: usize = 1_048_576;

/// 解析并校验 `<project_dir>/jreleaser.yml` 的绝对路径。
///
/// - `project_dir` 必须为已存在的目录；
/// - 目标路径必须位于该目录之下（固定文件名本身已保证，这里做显式断言）。
fn config_path(project_dir: &str) -> Result<PathBuf, String> {
    let dir = project_dir.trim();
    if dir.is_empty() {
        return Err("项目目录不能为空".to_string());
    }
    let dir_path = Path::new(dir);
    if !dir_path.is_dir() {
        return Err(format!("项目目录不存在或不是目录: {dir}"));
    }
    let target = dir_path.join(CONFIG_FILE_NAME);
    // 防目录穿越：固定文件名不含分隔符，规范化前缀必须仍在项目目录下。
    if target.parent().is_none() || !target.starts_with(dir_path) {
        return Err("非法路径：配置文件必须位于项目目录内".to_string());
    }
    Ok(target)
}

/// 读取项目目录下已有的 `jreleaser.yml` 内容。
///
/// - 文件不存在时返回 `Ok(None)`（视为新项目，不报错）；
/// - 存在但不是普通文件、或超过大小上限时返回错误。
#[tauri::command]
pub fn read_project_config(project_dir: String) -> Result<Option<String>, String> {
    let path = config_path(&project_dir)?;
    if !path.exists() {
        return Ok(None);
    }
    if !path.is_file() {
        return Err(format!("配置文件不是普通文件: {}", path.display()));
    }
    let metadata = std::fs::metadata(&path)
        .map_err(|e| format!("读取配置文件信息失败: {e}"))?;
    if metadata.len() > MAX_READ_BYTES {
        return Err(format!(
            "配置文件过大（{} 字节），上限 {} 字节",
            metadata.len(),
            MAX_READ_BYTES
        ));
    }
    let content = std::fs::read_to_string(&path)
        .map_err(|e| format!("读取配置文件失败: {e}"))?;
    Ok(Some(content))
}

/// 将 YAML 文本写入项目目录下固定文件名的 `jreleaser.yml`，并返回写入的完整路径。
///
/// 覆盖已有文件由前端在调用前二次确认；写入失败（权限等）原样报错。
/// 采用“同目录临时文件 + 重命名”避免写一半留下损坏配置（同卷 rename 为原子操作）。
#[tauri::command]
pub fn write_project_config(project_dir: String, content: String) -> Result<String, String> {
    if content.len() > MAX_WRITE_BYTES {
        return Err(format!(
            "配置内容过大（{} 字节），上限 {} 字节",
            content.len(),
            MAX_WRITE_BYTES
        ));
    }
    let path = config_path(&project_dir)?;
    let tmp_path = path.with_extension("yml.tmp");
    std::fs::write(&tmp_path, &content)
        .map_err(|e| format!("写入配置文件失败: {e}"))?;
    // Windows 上 rename 不能覆盖已存在目标：先删目标再重试一次。
    if std::fs::rename(&tmp_path, &path).is_err() {
        let _ = std::fs::remove_file(&path);
        if let Err(e) = std::fs::rename(&tmp_path, &path) {
            let _ = std::fs::remove_file(&tmp_path);
            return Err(format!("写入配置文件失败: {e}"));
        }
    }
    Ok(path.to_string_lossy().into_owned())
}
