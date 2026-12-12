//! 系统钥匙串 / 凭据管理器封装（keyring crate v3）。
//!
//! 安全约束：
//! - GitHub Token 只存入操作系统钥匙串（macOS）/ 凭据管理器（Windows），
//!   绝不写入文件、YAML、日志或前端持久化存储。
//! - 面向前端的命令只返回脱敏值（例如 `ghp_****`），永不返回完整 Token。
//! - 完整值仅通过 `pub(crate) read_secret` 供 runner 注入子进程环境变量。

use keyring::Entry;

const SERVICE: &str = "com.jreleaser.desktop";
const USER_NAME: &str = "github_token";

#[test]
fn app_identifier_and_keychain_service_are_stable() {
    let config: serde_json::Value =
        serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
    assert_eq!(config["identifier"], "com.jreleaser.desktop");
    assert_eq!(SERVICE, "com.jreleaser.desktop");
}

fn entry() -> Result<Entry, String> {
    Entry::new(SERVICE, USER_NAME).map_err(|e| format!("无法访问系统钥匙串: {e}"))
}

/// 脱敏：保留前缀（第一个 `_` 之前（含 `_`），最长 12 字符；否则前 4 字符）+ `****`。
/// 例：`ghp_xxxxxxxx` -> `ghp_****`。仅用于展示，不包含完整凭据的任何尾部信息。
fn mask(value: &str) -> String {
    let prefix_len = value
        .find('_')
        .map(|i| i + 1)
        .filter(|n| *n <= 12)
        .unwrap_or_else(|| 4.min(value.len()));
    // Token 为 ASCII，按字符边界安全截取前缀。
    let prefix: String = value.chars().take(prefix_len).collect();
    format!("{prefix}****")
}

/// 内部读取完整凭据（仅供 runner 注入子进程环境变量，禁止返回前端或写入日志）。
pub(crate) fn read_secret() -> Result<Option<String>, String> {
    match entry()?.get_password() {
        Ok(secret) => Ok(Some(secret)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(e) => Err(format!("读取系统钥匙串失败: {e}")),
    }
}

/// 保存 GitHub Token 到系统钥匙串；校验非空；返回脱敏值供前端展示。
#[tauri::command]
pub fn save_secret(token: String) -> Result<String, String> {
    let token = token.trim();
    if token.is_empty() {
        return Err("GitHub Token 不能为空".to_string());
    }
    entry()
        .and_then(|e| {
            e.set_password(token)
                .map_err(|err| format!("保存到系统钥匙串失败: {err}"))
        })?;
    Ok(mask(token))
}

/// 读取凭据状态：已保存时只返回脱敏值，未保存返回 `None`。
#[tauri::command]
pub fn get_secret() -> Result<Option<String>, String> {
    Ok(read_secret()?.map(|secret| mask(&secret)))
}

/// 删除钥匙串中的 GitHub Token；不存在时视为成功（幂等）。
#[tauri::command]
pub fn delete_secret() -> Result<(), String> {
    match entry()?.delete_credential() {
        Ok(()) => Ok(()),
        Err(keyring::Error::NoEntry) => Ok(()),
        Err(e) => Err(format!("删除系统钥匙串凭据失败: {e}")),
    }
}
