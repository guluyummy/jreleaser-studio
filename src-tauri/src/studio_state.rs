use serde::{Deserialize, Serialize};
use std::{
    fs,
    io::ErrorKind,
    path::{Path, PathBuf},
    sync::Mutex,
};
use tauri::Manager;
use tempfile::NamedTempFile;

const FILE_NAME: &str = "studio-state.json";
static STATE_LOCK: Mutex<()> = Mutex::new(());

#[derive(Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct StudioState {
    recent_projects: Vec<RecentProject>,
    active_project_dir: String,
    language: Language,
    theme: Theme,
}

#[derive(Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct RecentProject {
    project_dir: String,
    name: String,
    owner: String,
    repo: String,
    last_opened_at: i64,
}

#[derive(Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Language {
    Zh,
    En,
    System,
}

#[derive(Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Theme {
    Light,
    Dark,
    System,
}

fn config_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_config_dir()
        .map_err(|e| format!("无法定位应用配置目录: {e}"))
}

#[tauri::command]
pub fn read_studio_state(app: tauri::AppHandle) -> Result<Option<StudioState>, String> {
    let _guard = STATE_LOCK.lock().map_err(|_| "无法获取状态锁")?;
    read_state(&config_dir(&app)?.join(FILE_NAME))
}

#[tauri::command]
pub fn write_studio_state(
    app: tauri::AppHandle,
    state: StudioState,
    initialize: bool,
) -> Result<StudioState, String> {
    write_state(&config_dir(&app)?, state, initialize)
}

fn read_state(path: &Path) -> Result<Option<StudioState>, String> {
    match fs::symlink_metadata(path) {
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(format!("无法检查应用状态: {e}")),
        Ok(meta) if !meta.is_file() => return Err("应用状态路径不是普通文件".into()),
        Ok(_) => {}
    }
    let bytes = fs::read(path).map_err(|e| format!("读取应用状态失败: {e}"))?;
    let state: StudioState = serde_json::from_slice(&bytes).map_err(|e| {
        format!(
            "应用状态格式无效（第 {} 行，第 {} 列）",
            e.line(),
            e.column()
        )
    })?;
    // Serde 也接受按字段顺序排列的数组和对象形式的枚举，文件只接受约定的 JSON 结构。
    let json: serde_json::Value = serde_json::from_slice(&bytes).map_err(|e| e.to_string())?;
    if serde_json::to_value(&state).map_err(|e| e.to_string())? != json {
        return Err("应用状态结构无效".into());
    }
    Ok(Some(state))
}

fn write_state(dir: &Path, state: StudioState, initialize: bool) -> Result<StudioState, String> {
    let _guard = STATE_LOCK.lock().map_err(|_| "无法获取状态锁")?;
    let path = dir.join(FILE_NAME);
    // 普通更新也必须先验证旧文件，避免覆盖损坏或由新版写入的状态。
    if let Some(existing) = read_state(&path)? {
        if initialize {
            return Ok(existing);
        }
    }
    fs::create_dir_all(dir).map_err(|e| format!("创建应用配置目录失败: {e}"))?;
    let mut temp = NamedTempFile::new_in(dir).map_err(|e| format!("创建临时文件失败: {e}"))?;
    serde_json::to_writer(&mut temp, &state).map_err(|e| format!("写入应用状态失败: {e}"))?;
    temp.as_file()
        .sync_all()
        .map_err(|e| format!("同步应用状态失败: {e}"))?;
    if initialize {
        match temp.persist_noclobber(&path) {
            Ok(_) => {}
            Err(e) if e.error.kind() == ErrorKind::AlreadyExists => {
                return read_state(&path)?.ok_or_else(|| "初始化期间应用状态已被移除".into());
            }
            Err(e) => return Err(format!("初始化应用状态失败: {e}")),
        }
    } else {
        temp.persist(&path)
            .map_err(|e| format!("替换应用状态失败: {e}"))?;
    }
    Ok(state)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use tempfile::tempdir;

    fn sample() -> serde_json::Value {
        json!({
            "recentProjects": [{
                "projectDir": "/demo", "name": "示例", "owner": "team", "repo": "demo",
                "lastOpenedAt": 1700000000123_i64
            }],
            "activeProjectDir": "/demo", "language": "zh", "theme": "system"
        })
    }

    fn state() -> StudioState {
        serde_json::from_value(sample()).unwrap()
    }

    #[test]
    fn missing_create_and_update() {
        let root = tempdir().unwrap();
        let dir = root.path().join("config");
        let path = dir.join(FILE_NAME);
        assert_eq!(read_state(&path).unwrap(), None);
        assert!(!dir.exists());
        assert_eq!(write_state(&dir, state(), false).unwrap(), state());
        let saved: serde_json::Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
        assert_eq!(saved, sample());
        let updated = StudioState {
            language: Language::En,
            theme: Theme::Dark,
            ..state()
        };
        let result = write_state(&dir, updated, false).unwrap();
        assert_eq!(result.theme, Theme::Dark);
        assert_eq!(read_state(&path).unwrap(), Some(result));
        assert_eq!(fs::read_dir(dir).unwrap().count(), 1);
    }

    #[test]
    fn migration_preserves_existing_file() {
        let dir = tempdir().unwrap();
        let path = dir.path().join(FILE_NAME);
        assert_eq!(write_state(dir.path(), state(), true).unwrap(), state());
        let original = serde_json::to_vec_pretty(&sample()).unwrap();
        fs::write(&path, &original).unwrap();
        let incoming = StudioState {
            language: Language::System,
            theme: Theme::Light,
            ..state()
        };
        assert_eq!(write_state(dir.path(), incoming, true).unwrap(), state());
        assert_eq!(fs::read(path).unwrap(), original);
    }

    #[test]
    fn invalid_or_future_state_is_never_overwritten() {
        let dir = tempdir().unwrap();
        let path = dir.path().join(FILE_NAME);
        let mut extra = sample();
        extra["future"] = json!(true);
        let mut nested = sample();
        nested["recentProjects"][0]["future"] = json!(true);
        let mut fractional = sample();
        fractional["recentProjects"][0]["lastOpenedAt"] = json!(1.5);
        for original in [
            "{".to_owned(),
            "{}".to_owned(),
            extra.to_string(),
            nested.to_string(),
            fractional.to_string(),
            json!([[], "", "en", "dark"]).to_string(),
            sample().to_string().replace("zh", "fr"),
            sample().to_string().replace("system", "auto"),
        ] {
            fs::write(&path, &original).unwrap();
            assert!(read_state(&path).is_err());
            for initialize in [true, false] {
                assert!(write_state(dir.path(), state(), initialize).is_err());
                assert_eq!(fs::read_to_string(&path).unwrap(), original);
            }
        }
    }
}
