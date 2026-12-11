mod runner;
mod vault;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![
            vault::save_secret,
            vault::get_secret,
            vault::delete_secret,
            runner::check_engine,
            runner::run_release,
        ])
        .run(tauri::generate_context!())
        .expect("failed to run JReleaser Desktop");
}
