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
pub async fn read_project_config(project_dir: String) -> Result<Option<String>, String> {
    tokio::task::spawn_blocking(move || read_project_config_sync(&project_dir))
        .await
        .map_err(|e| format!("读取配置文件失败: {e}"))?
}

fn read_project_config_sync(project_dir: &str) -> Result<Option<String>, String> {
    use std::io::{ErrorKind, Read};
    let path = config_path(project_dir)?;
    let mut file = match std::fs::File::open(&path) {
        Ok(f) => f,
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(format!("读取配置文件失败: {e}")),
    };
    let metadata = file
        .metadata()
        .map_err(|e| format!("读取配置文件信息失败: {e}"))?;
    if !metadata.is_file() {
        return Err(format!("配置文件不是普通文件: {}", path.display()));
    }
    if metadata.len() > MAX_READ_BYTES {
        return Err(format!(
            "配置文件过大（{} 字节），上限 {} 字节",
            metadata.len(),
            MAX_READ_BYTES
        ));
    }
    let mut content = String::with_capacity(metadata.len() as usize);
    file.read_to_string(&mut content)
        .map_err(|e| format!("读取配置文件失败: {e}"))?;
    Ok(Some(content))
}

/// 将 YAML 文本写入项目目录下固定文件名的 `jreleaser.yml`，并返回写入的完整路径。
///
/// 覆盖已有文件由前端在调用前二次确认；写入失败（权限等）原样报错。
/// 采用“同目录临时文件 + 重命名”避免写一半留下损坏配置（同卷 rename 为原子操作）。
#[tauri::command]
pub async fn write_project_config(project_dir: String, content: String) -> Result<String, String> {
    tokio::task::spawn_blocking(move || write_project_config_sync(&project_dir, &content))
        .await
        .map_err(|e| format!("写入配置文件失败: {e}"))?
}

fn write_project_config_sync(project_dir: &str, content: &str) -> Result<String, String> {
    if content.len() > MAX_WRITE_BYTES {
        return Err(format!(
            "配置内容过大（{} 字节），上限 {} 字节",
            content.len(),
            MAX_WRITE_BYTES
        ));
    }
    let path = config_path(project_dir)?;
    let tmp_path = path.with_extension("yml.tmp");
    std::fs::write(&tmp_path, content).map_err(|e| format!("写入配置文件失败: {e}"))?;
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

use serde::Serialize;

/// 本地项目扫描结果：字段可空，扫不到即 `None`（前端仅填入当前为空的表单字段）。
///
/// 来源（均钳制在项目目录内的固定相对文件，失败忽略不报错）：
/// - `owner` / `repo`：`.git/config` 里 remote "origin" 的 url（仅 github.com）；
/// - `name` / `version`：优先 `package.json`，缺失再回退 `Cargo.toml` 的 `[package]`。
#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScanProjectInfo {
    pub owner: Option<String>,
    pub repo: Option<String>,
    pub name: Option<String>,
    pub version: Option<String>,
}

/// 读取上限（扫描文件都很小，与配置读取量级一致，防误读大文件）。
const MAX_SCAN_BYTES: u64 = 1_048_576;

/// 解析项目目录内的固定相对文件路径；越界（相对路径含 `..` 等）返回 `None`。
fn scan_file(project_dir: &Path, relative: &str) -> Option<PathBuf> {
    let rel = Path::new(relative);
    if rel.is_absolute() || relative.split(['/', '\\']).any(|seg| seg == "..") {
        return None;
    }
    let target = project_dir.join(rel);
    if !target.starts_with(project_dir) {
        return None;
    }
    Some(target)
}

fn read_scan_file(project_dir: &Path, relative: &str) -> Option<String> {
    use std::io::Read;
    let path = scan_file(project_dir, relative)?;
    let mut file = std::fs::File::open(&path).ok()?;
    let meta = file.metadata().ok()?;
    if !meta.is_file() || meta.len() > MAX_SCAN_BYTES {
        return None;
    }
    let mut buf = String::with_capacity(meta.len() as usize);
    file.read_to_string(&mut buf).ok()?;
    Some(buf)
}

/// 从 GitHub 远端 url 提取 `(owner, repo)`。支持 https 与 ssh 两种写法：
/// - `https://github.com/owner/repo.git`
/// - `git@github.com:owner/repo.git`
///
/// 非 github.com 主机、或路径段不足两段时返回 `None`。
fn parse_github_remote(url: &str) -> Option<(String, String)> {
    let trimmed = url.trim().trim_matches('"').trim();
    // 取 github.com 之后的路径：https://github.com/o/r 或 git@github.com:o/r
    let marker = "github.com";
    let idx = trimmed.find(marker)?;
    let after_host = &trimmed[idx + marker.len()..];
    let path_part = after_host
        .strip_prefix(':')
        .or_else(|| after_host.strip_prefix('/'))?;
    let mut segments = path_part
        .trim_matches('/')
        .split('/')
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let owner = segments.next()?.to_string();
    let repo_raw = segments.next()?;
    let repo = repo_raw.strip_suffix(".git").unwrap_or(repo_raw).trim();
    if owner.is_empty()
        || repo.is_empty()
        || owner.contains(char::is_whitespace)
        || repo.contains(char::is_whitespace)
    {
        return None;
    }
    Some((owner, repo.to_string()))
}

/// 从 `.git/config` 文本中取 remote "origin" 的 `url` 并解析出 owner/repo。
fn parse_git_config_owner_repo(content: &str) -> Option<(String, String)> {
    let mut in_origin = false;
    for line in content.lines() {
        let trimmed = line.trim();
        if trimmed.starts_with('[') {
            // 区段头：[remote "origin"]（也兼容 [remote.origin] 旧式写法）
            let section = trimmed.trim_start_matches('[').trim_end_matches(']');
            in_origin = section == "remote \"origin\"" || section == "remote.origin";
            continue;
        }
        if in_origin {
            if let Some((key, value)) = trimmed.split_once('=') {
                if key.trim().eq_ignore_ascii_case("url") {
                    return parse_github_remote(value.trim());
                }
            }
        }
    }
    None
}

/// 从 `package.json` 文本中取 `name` / `version`（serde_json 解析，失败忽略）。
fn parse_package_json(content: &str) -> (Option<String>, Option<String>) {
    let Ok(value) = serde_json::from_str::<serde_json::Value>(content) else {
        return (None, None);
    };
    let get = |key: &str| {
        value
            .get(key)
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
    };
    (get("name"), get("version"))
}

/// 从 `Cargo.toml` 文本中取 `[package]` 的 `name` / `version`（简单行解析，
/// 不引 toml crate；只取该区段内首个出现的键值，失败忽略）。
fn parse_cargo_package(content: &str) -> (Option<String>, Option<String>) {
    let mut in_package = false;
    let mut name: Option<String> = None;
    let mut version: Option<String> = None;
    for line in content.lines() {
        let trimmed = line.trim();
        if trimmed.starts_with('[') {
            in_package = trimmed == "[package]";
            continue;
        }
        if !in_package {
            continue;
        }
        let Some((key, raw_value)) = trimmed.split_once('=') else {
            continue;
        };
        let value = raw_value.trim().trim_matches('"').trim_matches('\'').trim();
        if value.is_empty() {
            continue;
        }
        match key.trim() {
            "name" if name.is_none() => name = Some(value.to_string()),
            "version" if version.is_none() => version = Some(value.to_string()),
            _ => {}
        }
    }
    (name, version)
}

/// 扫描本地项目目录，提取可回填表单的信息（见 [`ScanProjectInfo`]）。
///
/// 路径钳制在 `project_dir` 内的固定相对文件：`.git/config`、`package.json`、
/// `Cargo.toml`。目录本身为空/不存在时报错；任一文件不存在或解析失败仅该
/// 来源字段为空，不阻断整体（前端另有 try/catch 兜底）。
#[tauri::command]
pub async fn scan_project_info(project_dir: String) -> Result<ScanProjectInfo, String> {
    tokio::task::spawn_blocking(move || scan_project_info_sync(&project_dir))
        .await
        .map_err(|e| format!("扫描项目信息失败: {e}"))?
}

fn scan_project_info_sync(project_dir: &str) -> Result<ScanProjectInfo, String> {
    let dir = project_dir.trim();
    if dir.is_empty() {
        return Err("项目目录不能为空".to_string());
    }
    let dir_path = Path::new(dir);
    if !dir_path.is_dir() {
        return Err(format!("项目目录不存在或不是目录: {dir}"));
    }

    let mut info = ScanProjectInfo::default();

    if let Some(git_config) = read_scan_file(dir_path, ".git/config") {
        if let Some((owner, repo)) = parse_git_config_owner_repo(&git_config) {
            info.owner = Some(owner);
            info.repo = Some(repo);
        }
    }

    // name/version：package.json 优先，Cargo.toml 回退补空缺。
    let (pkg_name, pkg_version) = read_scan_file(dir_path, "package.json")
        .map(|c| parse_package_json(&c))
        .unwrap_or((None, None));
    info.name = pkg_name;
    info.version = pkg_version;
    if info.name.is_none() || info.version.is_none() {
        if let Some(cargo_toml) = read_scan_file(dir_path, "Cargo.toml") {
            let (cargo_name, cargo_version) = parse_cargo_package(&cargo_toml);
            if info.name.is_none() {
                info.name = cargo_name;
            }
            if info.version.is_none() {
                info.version = cargo_version;
            }
        }
    }

    Ok(info)
}

#[cfg(test)]
mod tests {
    use super::{
        parse_cargo_package, parse_git_config_owner_repo, parse_github_remote, parse_package_json,
    };

    #[test]
    fn github_url_https_and_ssh() {
        assert_eq!(
            parse_github_remote("https://github.com/owner/repo.git"),
            Some(("owner".into(), "repo".into()))
        );
        assert_eq!(
            parse_github_remote("git@github.com:owner/repo.git"),
            Some(("owner".into(), "repo".into()))
        );
        assert_eq!(
            parse_github_remote("https://github.com/owner/repo"),
            Some(("owner".into(), "repo".into()))
        );
        assert_eq!(
            parse_github_remote("https://gitlab.com/owner/repo.git"),
            None
        );
        assert_eq!(parse_github_remote("https://github.com/owner"), None);
    }

    #[test]
    fn git_config_origin_section_only() {
        let content = "[remote \"upstream\"]\n\turl = https://github.com/up/stream.git\n[remote \"origin\"]\n\turl = git@github.com:myowner/myrepo.git\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n";
        assert_eq!(
            parse_git_config_owner_repo(content),
            Some(("myowner".into(), "myrepo".into()))
        );
    }

    #[test]
    fn package_json_name_version_and_broken_json() {
        let (name, version) = parse_package_json(r#"{"name":"app","version":"1.2.3"}"#);
        assert_eq!(name.as_deref(), Some("app"));
        assert_eq!(version.as_deref(), Some("1.2.3"));
        let (name, version) = parse_package_json("{not json");
        assert_eq!(name, None);
        assert_eq!(version, None);
    }

    #[test]
    fn cargo_package_section_only() {
        let content = "[dependencies]\nname = \"wrong\"\n[package]\nname = \"crate-x\"\nversion = \"0.3.0\"\n";
        let (name, version) = parse_cargo_package(content);
        assert_eq!(name.as_deref(), Some("crate-x"));
        assert_eq!(version.as_deref(), Some("0.3.0"));
    }
}
