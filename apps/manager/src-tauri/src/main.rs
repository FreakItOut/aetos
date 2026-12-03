// Prevents an additional console window on Windows in release builds.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    // Headless-Flags (Task Scheduler) vor dem Tauri-Start auswerten.
    let args: Vec<String> = std::env::args().skip(1).collect();
    if let Some(code) = nexus_manager_lib::cli::run(&args) {
        std::process::exit(code);
    }
    nexus_manager_lib::run()
}
