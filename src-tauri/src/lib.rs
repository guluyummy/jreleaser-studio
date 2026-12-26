mod cloud_build;
mod config_io;
mod git_history;
mod github;
mod repo_setup;
mod runner;
mod studio_state;
mod theme;
mod upload_code;
mod vault;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // 系统主题监听：窗口未显式设置 theme（conf 不写 theme 字段）时跟随系统；
    // 变化经 WindowEvent::ThemeChanged 转发为前端事件 system-theme-changed。
    let builder = theme::register_theme_listener(tauri::Builder::default());
    builder
        // 文件对话框插件：仅用于系统文件/目录选择与确认框，不开放通用文件系统权限。
        .plugin(tauri_plugin_dialog::init())
        // GitHub 发布页直达：权限在 capabilities 中收敛到 https://github.com/**。
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![
            vault::save_secret,
            vault::get_secret,
            vault::delete_secret,
            github::verify_github_token,
            cloud_build::check_cloud_build_ready,
            cloud_build::check_release_tag_absent,
            cloud_build::trigger_cloud_build,
            cloud_build::generate_cloud_workflow_template,
            cloud_build::status::get_cloud_build_status,
            git_history::get_git_graph,
            git_history::get_commit_files,
            git_history::rollback_to_commit,
            repo_setup::create_blank_github_repo,
            repo_setup::ensure_github_repo_ready,
            repo_setup::check_github_repo_ready,
            upload_code::check_upload_code,
            upload_code::upload_code,
            repo_setup::stage_artifact_with_clean_name,
            runner::check_engine,
            runner::run_release,
            runner::cancel_release,
            config_io::read_project_config,
            config_io::write_project_config,
            config_io::scan_project_info,
            studio_state::read_studio_state,
            studio_state::write_studio_state,
            theme::get_system_theme,
        ])
        .run(tauri::generate_context!())
        .expect("failed to run JReleaser Desktop");
}
