mod model;
mod project;
mod render;
#[cfg(test)]
mod tests;

use model::Project;
use std::path::PathBuf;
use tauri::ipc::Channel;

#[derive(Clone, serde::Serialize)]
struct ImportProgress {
    completed: usize,
    total: usize,
    name: String,
}

#[tauri::command]
async fn open_project(path: String) -> Result<Project, String> {
    tauri::async_runtime::spawn_blocking(move || project::read(&PathBuf::from(path)))
        .await
        .map_err(|e| format!("Project task failed: {e}"))?
}

#[tauri::command]
async fn save_project(path: String, project: Project) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || project::write(&PathBuf::from(path), &project))
        .await
        .map_err(|e| format!("Save task failed: {e}"))?
}

#[tauri::command]
async fn save_project_as(
    old_path: String,
    new_path: String,
    project: Project,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        project::save_as(&PathBuf::from(old_path), &PathBuf::from(new_path), &project)
    })
    .await
    .map_err(|e| format!("Save As task failed: {e}"))?
}

#[tauri::command]
async fn import_images(
    path: String,
    project: Project,
    sources: Vec<String>,
    on_progress: Channel<ImportProgress>,
    target: Option<project::ImportTarget>,
) -> Result<Project, String> {
    tauri::async_runtime::spawn_blocking(move || {
        project::import_with_progress(
            &PathBuf::from(path),
            project,
            sources,
            target,
            |completed, total, name| {
                on_progress
                    .send(ImportProgress {
                        completed,
                        total,
                        name: name.into(),
                    })
                    .map_err(|error| format!("Cannot report import progress: {error}"))
            },
        )
    })
    .await
    .map_err(|e| format!("Import task failed: {e}"))?
}

#[tauri::command]
fn drag_positions_are_logical() -> bool {
    // Wry reports macOS drag positions in points, but Windows positions in physical pixels.
    cfg!(target_os = "macos")
}

#[derive(serde::Serialize)]
struct UpdateTarget {
    platform: &'static str,
    arch: &'static str,
}

#[tauri::command]
fn update_target() -> UpdateTarget {
    UpdateTarget {
        platform: std::env::consts::OS,
        arch: std::env::consts::ARCH,
    }
}

#[tauri::command]
async fn image_preview(
    path: String,
    relative: String,
    width: u32,
    height: u32,
    regenerate: Option<bool>,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        project::thumbnail(
            &PathBuf::from(path),
            &relative,
            width,
            height,
            regenerate.unwrap_or(false),
        )
    })
    .await
    .map_err(|e| format!("Preview task failed: {e}"))?
}

#[tauri::command]
async fn export_layout(
    path: String,
    project: Project,
    layout_id: String,
    output: String,
    dpi: u16,
    on_progress: Channel<render::ExportProgress>,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        render::export_with_progress(
            &PathBuf::from(path),
            &project,
            &layout_id,
            &PathBuf::from(output),
            dpi,
            |update| {
                on_progress
                    .send(update)
                    .map_err(|error| format!("Cannot report export progress: {error}"))
            },
        )
    })
    .await
    .map_err(|e| format!("Export task failed: {e}"))?
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_http::init())
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![
            open_project,
            save_project,
            save_project_as,
            import_images,
            drag_positions_are_logical,
            update_target,
            image_preview,
            export_layout
        ])
        .run(tauri::generate_context!())
        .expect("error while running PhotoJig");
}
