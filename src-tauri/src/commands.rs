//! Tauri commands: the IPC contract in src/io/ipc.ts and src/repair/ipc.ts. Each command moves its
//! work onto a blocking thread (a sync command would run on the main thread and freeze the window;
//! only a few instant commands run in place) and leaves the work itself to src/jobs.rs; mesh work
//! runs below normal priority on at most all cores but one (src/workers.rs). The file commands
//! first check the path against src/grants.rs.

use crate::texts::Text;
use crate::{msg, text};
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use tauri::ipc::{Channel, InvokeBody, Request, Response};
use tauri::{AppHandle, Emitter, Manager, State, Window};
use tauri_plugin_dialog::{DialogExt, FileDialogBuilder};

use crate::autosave;
use crate::bundle::{self, Bundle};
use crate::formats::{ExportFormat, ImportFormat};
use crate::grants::Grants;
use crate::jobs::{self, CutCache, RepairCheck, RepairJobs};
use crate::measure::{self, MeasureCache};
use crate::mesh::MeshStats;
use crate::open_dialog;
use crate::ops::shell::{Estimate, EstimatePart, ShellSettings};
use crate::progress::Progress;
use crate::recent;
use crate::repair::defaults::Catalog;
use crate::repair::scripts::{Imported, Script, StoredScripts};
use crate::repair::shape;
use crate::report::{self, Report};
use crate::save_dialog;
use crate::workers;

/// `ImportProgress` in src/io/ipc.ts.
#[derive(Clone, Serialize)]
pub struct ImportProgress {
    stage: &'static str,
    fraction: f64,
}

async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, Text> + Send + 'static,
) -> Result<T, Text> {
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|e| text!("The background task stopped unexpectedly ({e}).", e = e))?
}

/// A job that reads or changes meshes: on a thread of its own below normal priority, with its
/// parallel loops on the worker pool (src/workers.rs).
async fn heavy<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, Text> + Send + 'static,
) -> Result<T, Text> {
    blocking(move || workers::run(work)).await
}

fn progress_to(channel: Channel<ImportProgress>) -> Progress<'static> {
    Progress::new(move |stage, fraction| {
        // A closed window drops the channel; the import still finishes.
        let _ = channel.send(ImportProgress {
            stage: stage.name(),
            fraction,
        });
    })
}

/// A raw-body request (`invoke(cmd, ArrayBuffer)`) decoded as a bundle.
fn bundle_of(request: &Request<'_>, failed: &'static str) -> Result<Bundle, Text> {
    let wrong_form = || {
        text!(
            "{failed}: the mesh data arrived in the wrong form.",
            failed = Text::from(failed)
        )
    };
    let fallback;
    let bytes: &[u8] = match request.body() {
        InvokeBody::Raw(bytes) => bytes,
        // If the webview blocks Tauri's ipc: protocol, Tauri falls back to postMessage, which
        // sends an ArrayBuffer as a JSON array of byte values.
        InvokeBody::Json(serde_json::Value::Array(values)) => {
            fallback = values
                .iter()
                .map(|v| v.as_u64().and_then(|b| u8::try_from(b).ok()))
                .collect::<Option<Vec<u8>>>()
                .ok_or_else(wrong_form)?;
            &fallback
        }
        InvokeBody::Json(_) => return Err(wrong_form()),
    };
    bundle::decode(bytes).map_err(|reason| {
        text!(
            "{failed}: {reason}.",
            failed = Text::from(failed),
            reason = reason
        )
    })
}

/// The bundle's target path, for the grant check. A missing or blank path passes here and fails in
/// the job with its own message.
fn target_path(meta: &Map<String, Value>) -> Option<&Path> {
    meta.get("path").and_then(Value::as_str).map(Path::new)
}

/// `units`: millimetres per unit to read the file in, or null for the file's own (Import options).
#[tauri::command]
pub async fn import_mesh(
    app: AppHandle,
    grants: State<'_, Grants>,
    path: String,
    merge: bool,
    units: Option<f64>,
    on_progress: Channel<ImportProgress>,
) -> Result<Response, Text> {
    let file = PathBuf::from(&path);
    grants.check_read(&file)?;
    let options = crate::formats::ImportOptions { merge, units };
    let bytes = heavy(move || {
        jobs::import_mesh_with(Path::new(&path), &options, &mut progress_to(on_progress))
    })
    .await?;
    remember_recent(&app, &file, recent::Kind::Mesh).await;
    Ok(Response::new(bytes))
}

#[tauri::command]
pub async fn open_project(
    app: AppHandle,
    grants: State<'_, Grants>,
    path: String,
    on_progress: Channel<ImportProgress>,
) -> Result<Response, Text> {
    let file = PathBuf::from(&path);
    grants.check_read(&file)?;
    let (bytes, sources) = heavy(move || {
        jobs::open_project_with_sources(Path::new(&path), &mut progress_to(on_progress))
    })
    .await?;
    // The opened project is the document now, so Save may write it back, provided the user picked
    // it in the File › Open dialog: an imported or dropped 3MF opens too, but stays read-only.
    grants.adopt_project(&file);
    // Save and Export open in the folders its parts were imported from, as before it was saved.
    grants.remember_source_folders(&sources);
    remember_recent(&app, &file, recent::Kind::Project).await;
    Ok(Response::new(bytes))
}

/// Puts a file the user just opened or saved on File › Recent files, before the command answers,
/// so the menu read next has it. The list is a convenience: a failure to keep it is logged, never
/// shown.
async fn remember_recent(app: &AppHandle, file: &Path, kind: recent::Kind) {
    let Ok(dir) = config_dir(app, msg!("Could not keep the recent files")) else {
        return;
    };
    let file = file.to_path_buf();
    if let Err(e) = blocking(move || recent::add(&dir, &file, kind)).await {
        eprintln!("tricky3d: {e}");
    }
}

/// File › Recent files: the list, newest first, without files that are gone.
#[tauri::command]
pub async fn recent_list(app: AppHandle) -> Result<Vec<recent::Entry>, Text> {
    let dir = config_dir(&app, msg!("Could not read the recent files"))?;
    blocking(move || Ok(recent::list(&dir))).await
}

/// Opening a recent file: when `path` is on the list and still there, the window may read it (a
/// project also save back to it, as when picked in File › Open), and gets its kind.
#[tauri::command]
pub async fn recent_open(
    app: AppHandle,
    grants: State<'_, Grants>,
    path: String,
) -> Result<recent::Kind, Text> {
    let dir = config_dir(&app, msg!("Could not read the recent files"))?;
    let file = PathBuf::from(&path);
    let entry = blocking(move || Ok(recent::find(&dir, &file))).await?;
    let Some(entry) = entry else {
        return Err(text!(
            "\"{name}\" is no longer there, so it was taken off the recent files.",
            name = crate::formats::display_name(Path::new(&path))
        ));
    };
    match entry.kind {
        recent::Kind::Project => grants.allow_project(entry.path),
        recent::Kind::Mesh => grants.allow_read(entry.path),
    }
    Ok(entry.kind)
}

#[tauri::command]
pub async fn export_mesh(
    grants: State<'_, Grants>,
    request: Request<'_>,
) -> Result<Vec<String>, Text> {
    let bundle = bundle_of(&request, msg!("Could not export"))?;
    if let Some(path) = target_path(&bundle.meta) {
        let extension = bundle
            .meta
            .get("format")
            .and_then(Value::as_str)
            .and_then(ExportFormat::parse)
            .map_or("", ExportFormat::extension);
        grants.check_write(path, extension, msg!("Could not write"))?;
    }
    heavy(move || jobs::export_mesh(bundle)).await
}

/// Export with one file per part: `path` must have been picked for it (pick_export_file with `each`).
#[tauri::command]
pub async fn export_each(
    window: Window,
    grants: State<'_, Grants>,
    request: Request<'_>,
) -> Result<jobs::EachResult, Text> {
    let bundle = bundle_of(&request, msg!("Could not export"))?;
    if let Some(path) = target_path(&bundle.meta) {
        grants.check_each(path)?;
    }
    heavy(move || {
        let job = bundle.meta.get("job").and_then(Value::as_u64).unwrap_or(0);
        let registry = window.state::<RepairJobs>();
        let running = registry.start(job);
        jobs::export_each(bundle, running.cancel_flag(), &mut |fraction| {
            let _ = window.emit(jobs::SHAPE_PROGRESS, jobs::ShapeProgress { job, fraction });
        })
    })
    .await
}

#[tauri::command]
pub async fn save_project(
    app: AppHandle,
    grants: State<'_, Grants>,
    request: Request<'_>,
) -> Result<(), Text> {
    let bundle = bundle_of(&request, msg!("Could not save the project"))?;
    let path = target_path(&bundle.meta).map(Path::to_path_buf);
    if let Some(path) = &path {
        grants.check_write(path, "3mf", msg!("Could not save"))?;
    }
    heavy(move || jobs::save_project(bundle)).await?;
    if let Some(path) = &path {
        remember_recent(&app, path, recent::Kind::Project).await;
    }
    Ok(())
}

// ---------------------------------------------------------------------------------------------
// Autosave (src/autosave.rs, src/io/autosave.ts).

/// This run's autosave session, made at start; None when the data folder could not be used.
pub struct AutosaveState(pub std::sync::Mutex<Option<autosave::Session>>);

fn autosave_session(state: &AutosaveState) -> std::sync::MutexGuard<'_, Option<autosave::Session>> {
    state.0.lock().unwrap_or_else(|p| p.into_inner())
}

/// Writes the open project as the next autosave, into the app's data folder, and keeps the newest
/// three. The bundle is a project's (src/io/files.ts projectMesh) without a path.
#[tauri::command]
pub async fn autosave_write(app: AppHandle, request: Request<'_>) -> Result<(), Text> {
    let bundle = bundle_of(&request, msg!("Could not save the project automatically"))?;
    let state = app.state::<AutosaveState>();
    let path = {
        let mut session = autosave_session(&state);
        let Some(session) = session.as_mut() else {
            return Err(text!(
                "Could not save the project automatically: its folder cannot be used."
            ));
        };
        session.next_file()
    };
    heavy(move || jobs::save_project_to(&path, &bundle)).await?;
    let state = app.state::<AutosaveState>();
    if let Some(session) = autosave_session(&state).as_ref() {
        session.prune();
    }
    Ok(())
}

/// The autosave a crashed run left, offered at start; null when there is none.
#[tauri::command]
pub fn autosave_recovery(state: State<'_, AutosaveState>) -> Option<autosave::Recovery> {
    autosave_session(&state).as_ref()?.recovery()
}

/// Opens autosave `id` as a project bundle (as open_project answers). The window keeps it as a new
/// project with changes: Save asks where to put it.
#[tauri::command]
pub async fn autosave_restore(
    state: State<'_, AutosaveState>,
    id: String,
    on_progress: Channel<ImportProgress>,
) -> Result<Response, Text> {
    let file = autosave_session(&state)
        .as_ref()
        .and_then(|s| s.file(&id))
        .ok_or_else(|| text!("Could not restore the project: its autosave is gone."))?;
    let bytes = heavy(move || {
        jobs::open_project_with_sources(&file, &mut progress_to(on_progress)).map(|(b, _)| b)
    })
    .await?;
    Ok(Response::new(bytes))
}

/// The crashed run was dealt with (restored or not): it is not offered again.
#[tauri::command]
pub fn autosave_dismiss(state: State<'_, AutosaveState>) {
    if let Some(session) = autosave_session(&state).as_mut() {
        session.dismiss();
    }
}

#[tauri::command]
pub async fn mesh_stats(request: Request<'_>) -> Result<Vec<MeshStats>, Text> {
    let bundle = bundle_of(&request, msg!("Could not measure the part"))?;
    heavy(move || jobs::mesh_stats(bundle)).await
}

// ---------------------------------------------------------------------------------------------
// Mesh operations: bundles in, bundles out (src/io/ipc.ts, "Mesh operations").

/// Where a part's loose pieces are in its mesh now (src/loose/pieces.ts).
#[tauri::command]
pub async fn find_pieces(request: Request<'_>) -> Result<Vec<Option<shape::Loose>>, Text> {
    let bundle = bundle_of(&request, msg!("Could not check the loose pieces"))?;
    heavy(move || jobs::find_pieces(bundle)).await
}

#[tauri::command]
pub async fn split_shells(request: Request<'_>) -> Result<Response, Text> {
    let bundle = bundle_of(&request, msg!("Could not split the part"))?;
    heavy(move || jobs::split_shells(bundle))
        .await
        .map(Response::new)
}

#[tauri::command]
pub async fn merge_meshes(request: Request<'_>) -> Result<Response, Text> {
    let bundle = bundle_of(&request, msg!("Could not merge the parts"))?;
    heavy(move || jobs::merge_meshes(bundle))
        .await
        .map(Response::new)
}

#[tauri::command]
pub async fn cut_meshes(window: Window, request: Request<'_>) -> Result<Response, Text> {
    let bundle = bundle_of(&request, msg!("Could not cut the part"))?;
    heavy(move || {
        let registry = window.state::<RepairJobs>();
        jobs::cut_meshes(bundle, &registry, &mut |progress| {
            let _ = window.emit(jobs::SHAPE_PROGRESS, progress);
        })
    })
    .await
    .map(Response::new)
}

#[tauri::command]
pub async fn analyze_meshes(request: Request<'_>) -> Result<Response, Text> {
    let bundle = bundle_of(&request, msg!("Could not measure the part"))?;
    heavy(move || jobs::analyze_meshes(bundle))
        .await
        .map(Response::new)
}

// ---------------------------------------------------------------------------------------------
// File dialogs. They run here rather than through the dialog plugin's own commands so that the
// paths the user picks are granted (src/grants.rs) by code the webview cannot imitate.

/// `FileFilter` in src/io/ipc.ts, for save dialogs. Open dialogs use src/open_dialog.rs's own list.
#[derive(Deserialize)]
pub struct FileFilter {
    name: String,
    extensions: Vec<String>,
}

fn file_dialog(
    window: &Window,
    title: String,
    filters: &[FileFilter],
) -> FileDialogBuilder<tauri::Wry> {
    let mut dialog = window.dialog().file().set_parent(window).set_title(title);
    for filter in filters {
        let extensions: Vec<&str> = filter.extensions.iter().map(String::as_str).collect();
        dialog = dialog.add_filter(&filter.name, &extensions);
    }
    dialog
}

fn path_text(path: &Path) -> String {
    path.to_string_lossy().into_owned()
}

/// The open dialog with every format tricky3D reads (src/open_dialog.rs). Each file picked may be
/// read; none when the dialog is cancelled.
#[tauri::command]
pub async fn pick_files(
    window: Window,
    title: String,
    multiple: bool,
) -> Result<Vec<String>, Text> {
    // The dialog shows on the main thread and is waited for here.
    blocking(move || {
        let picked = open_dialog::pick(&window, &title, open_dialog::mesh_filters(), multiple)?;
        let grants = window.state::<Grants>();
        let mut out = Vec::with_capacity(picked.len());
        for path in picked {
            out.push(path_text(&path));
            grants.allow_read(path);
        }
        Ok(out)
    })
    .await
}

/// The File › Open dialog: the same formats, with a title Rust sets, so the window cannot dress an
/// import pick up as an Open pick. A 3MF picked here opens as a project and may be written once it
/// has (Grants::allow_project); any other mesh file may only be read, as the part of a new project.
#[tauri::command]
pub async fn pick_open_file(window: Window) -> Result<Option<String>, Text> {
    blocking(move || {
        let Some(path) =
            open_dialog::pick(&window, "Open", open_dialog::mesh_filters(), false)?.pop()
        else {
            return Ok(None);
        };
        let text = path_text(&path);
        let grants = window.state::<Grants>();
        if ImportFormat::from_path(&path) == Some(ImportFormat::ThreeMf) {
            grants.allow_project(path);
        } else {
            grants.allow_read(path);
        }
        Ok(Some(text))
    })
    .await
}

/// Where a save dialog opens, from the window's `default_path` and `fallback_folder`: the folder of
/// `default_path` when the user already picked or dropped a file there (or an opened project named it
/// as a part's source) and it still exists, else `fallback_folder` under the same rule, else none (the
/// system's choice); and `default_path`'s file name.
fn save_start(
    grants: &Grants,
    default_path: Option<String>,
    fallback_folder: Option<String>,
) -> (Option<PathBuf>, Option<String>) {
    // Rebuilt from their components so a path the window wrote with "/" uses "\" on Windows.
    let rebuilt = |text: &str| -> PathBuf { Path::new(text).components().collect() };
    let default_path = default_path
        .filter(|p| !p.trim().is_empty())
        .map(|p| rebuilt(&p));
    let candidates = [
        default_path
            .as_deref()
            .and_then(Path::parent)
            .map(Path::to_path_buf),
        fallback_folder
            .filter(|p| !p.trim().is_empty())
            .map(|p| rebuilt(&p)),
    ];
    let folder = grants.dialog_folder(candidates.iter().flatten());
    let name = default_path
        .as_deref()
        .and_then(Path::file_name)
        .map(|n| n.to_string_lossy().into_owned());
    (folder, name)
}

/// The save dialog, opened as `save_start` says. The path picked may be written; null when the
/// dialog is cancelled.
#[tauri::command]
pub async fn pick_save_file(
    window: Window,
    grants: State<'_, Grants>,
    title: String,
    default_path: Option<String>,
    fallback_folder: Option<String>,
    filters: Vec<FileFilter>,
) -> Result<Option<String>, Text> {
    let mut dialog = file_dialog(&window, title, &filters);
    let (folder, name) = save_start(&grants, default_path, fallback_folder);
    if let Some(folder) = folder {
        dialog = dialog.set_directory(folder);
    }
    if let Some(name) = name {
        dialog = dialog.set_file_name(name);
    }
    let app = window.app_handle().clone();
    blocking(move || {
        let Some(path) = dialog.blocking_save_file().and_then(|p| p.into_path().ok()) else {
            return Ok(None);
        };
        let text = path_text(&path);
        app.state::<Grants>().allow_write(path);
        Ok(Some(text))
    })
    .await
}

/// `ExportPick` in src/io/ipc.ts: the file picked and the type selected (an extension).
#[derive(Serialize)]
pub struct ExportPick {
    path: String,
    format: &'static str,
}

/// The Export dialog (src/save_dialog.rs): every format tricky3D writes, always in the same order,
/// with `format` (an extension) selected, opened as `save_start` says. The path picked may be
/// written. With `each` the export makes one file per part in its folder instead, so it is granted
/// for that (Grants::allow_each), and on Windows the system does not ask about replacing it. Null
/// when cancelled.
#[tauri::command]
pub async fn pick_export_file(
    window: Window,
    grants: State<'_, Grants>,
    title: String,
    default_path: Option<String>,
    fallback_folder: Option<String>,
    format: String,
    each: bool,
) -> Result<Option<ExportPick>, Text> {
    let (folder, name) = save_start(&grants, default_path, fallback_folder);
    let request = save_dialog::export_request(title, folder, name, &format);
    // One file per part writes files named after the parts, not the file picked, and the window asks
    // about any of those it would replace. Only the Windows dialog can leave its own question out.
    #[cfg(windows)]
    let request = save_dialog::SaveRequest {
        confirm_replace: !each,
        ..request
    };
    blocking(move || {
        let Some(saved) = save_dialog::show(&window, &request)? else {
            return Ok(None);
        };
        let text = path_text(&saved.path);
        let grants = window.state::<Grants>();
        if each {
            grants.allow_each(saved.path);
        } else {
            grants.allow_write(saved.path);
        }
        let (format, _) = save_dialog::EXPORT_TYPES[saved.type_index];
        Ok(Some(ExportPick { path: text, format }))
    })
    .await
}

// ---------------------------------------------------------------------------------------------
// Repair mode (src/repair/ipc.ts). Script files are read and written right here in Rust, from
// paths picked in dialogs Rust shows: the window never names a path, so nothing is granted.

/// Built in memory in an instant, so it runs right here.
#[tauri::command]
pub fn repair_catalog() -> Catalog {
    jobs::repair_catalog()
}

#[tauri::command]
pub async fn repair_run(window: Window, request: Request<'_>) -> Result<Response, Text> {
    let bundle = bundle_of(&request, msg!("Could not run the repair"))?;
    heavy(move || {
        let registry = window.state::<RepairJobs>();
        jobs::repair_run(bundle, &registry, &mut |progress| {
            // A closed window only misses the event; the run still finishes.
            let _ = window.emit(jobs::REPAIR_PROGRESS, progress);
        })
    })
    .await
    .map(Response::new)
}

/// Only sets a flag, so it runs right here.
#[tauri::command]
pub fn repair_cancel(registry: State<'_, RepairJobs>, job: u64) {
    registry.cancel(job);
}

#[tauri::command]
pub async fn repair_check(request: Request<'_>) -> Result<Vec<RepairCheck>, Text> {
    let bundle = bundle_of(&request, msg!("Could not check the part"))?;
    heavy(move || jobs::repair_check(bundle)).await
}

#[tauri::command]
pub async fn repair_shells(request: Request<'_>) -> Result<Response, Text> {
    let bundle = bundle_of(&request, msg!("Could not list the shells"))?;
    heavy(move || jobs::repair_shells(bundle))
        .await
        .map(Response::new)
}

#[tauri::command]
pub async fn repair_open_edges(request: Request<'_>) -> Result<Response, Text> {
    let bundle = bundle_of(&request, msg!("Could not list the open edges"))?;
    heavy(move || jobs::repair_open_edges(bundle))
        .await
        .map(Response::new)
}

#[tauri::command]
pub async fn repair_cut_path(window: Window, request: Request<'_>) -> Result<Response, Text> {
    let bundle = bundle_of(&request, msg!("Could not show the cut line"))?;
    heavy(move || jobs::repair_cut_path(bundle, &window.state::<CutCache>()))
        .await
        .map(Response::new)
}

/// Only drops a cached mesh, so it runs right here.
#[tauri::command]
pub fn repair_cut_reset(cache: State<'_, CutCache>) {
    cache.clear();
}

// ---------------------------------------------------------------------------------------------
// Part library (src/library/ipc.ts).

/// Built in memory in an instant, so it runs right here.
#[tauri::command]
pub fn library_catalog() -> Vec<crate::library::Item> {
    crate::library::catalog()
}

#[tauri::command]
pub async fn library_build(window: Window, request: Request<'_>) -> Result<Response, Text> {
    let bundle = bundle_of(&request, msg!("Could not make the part"))?;
    heavy(move || {
        let registry = window.state::<RepairJobs>();
        jobs::library_build(bundle, &registry, &mut |progress| {
            let _ = window.emit(jobs::LIBRARY_PROGRESS, progress);
        })
    })
    .await
    .map(Response::new)
}

/// Pictures larger than this are refused before they are read.
const MAX_PICTURE_BYTES: u64 = 64 << 20;

/// The open dialog for a picture (Part library › Bitmap, Heightmap, Picture sweep), read here. The
/// answer is the file's name as UTF-8, its length first as 4 little-endian bytes, then the file's
/// bytes for the window to decode; empty when the dialog is cancelled. The path never reaches the
/// window, so nothing is granted.
#[tauri::command]
pub async fn library_pick_image(window: Window) -> Result<Response, Text> {
    blocking(move || {
        let Some(path) = open_dialog::pick(
            &window,
            "Choose a picture",
            open_dialog::picture_filters(),
            false,
        )?
        .pop() else {
            return Ok(Response::new(Vec::new()));
        };
        let name = crate::formats::display_name(&path);
        let fail = |reason: Text| {
            text!(
                "Could not read \"{name}\": {reason}.",
                name = name,
                reason = reason
            )
        };
        let size = std::fs::metadata(&path)
            .map_err(|e| fail(crate::formats::read_error(&e)))?
            .len();
        if size > MAX_PICTURE_BYTES {
            return Err(fail(text!("the picture is larger than 64 MB")));
        }
        let bytes = std::fs::read(&path).map_err(|e| fail(crate::formats::read_error(&e)))?;
        let mut out = Vec::with_capacity(4 + name.len() + bytes.len());
        out.extend_from_slice(&(name.len() as u32).to_le_bytes());
        out.extend_from_slice(name.as_bytes());
        out.extend_from_slice(&bytes);
        Ok(Response::new(out))
    })
    .await
}

// ---------------------------------------------------------------------------------------------
// Labels (src/label/ipc.ts).

/// The fonts a label may use: the bundled one first, then those installed on this computer.
#[tauri::command]
pub async fn label_fonts(window: Window) -> Result<Vec<crate::label::FontInfo>, Text> {
    blocking(move || {
        Ok(window
            .state::<jobs::Fonts>()
            .list(crate::label::font::system_dirs))
    })
    .await
}

#[tauri::command]
pub async fn label_shape(
    window: Window,
    request: Request<'_>,
) -> Result<crate::label::ShapeReply, Text> {
    let bundle = bundle_of(&request, msg!("Could not draw the label"))?;
    heavy(move || jobs::label_shape(bundle, &window.state::<jobs::Fonts>())).await
}

/// A new label's starting height on the part, and the part's thickness under it.
#[tauri::command]
pub async fn label_fit(
    window: Window,
    request: Request<'_>,
) -> Result<crate::label::fit::Fit, Text> {
    let bundle = bundle_of(&request, msg!("Could not size the label"))?;
    heavy(move || jobs::label_fit(bundle, &window.state::<jobs::Fonts>())).await
}

#[tauri::command]
pub async fn label_apply(window: Window, request: Request<'_>) -> Result<Response, Text> {
    let bundle = bundle_of(&request, msg!("Could not add the labels"))?;
    heavy(move || {
        let registry = window.state::<RepairJobs>();
        jobs::label_apply(
            bundle,
            &window.state::<jobs::Fonts>(),
            &registry,
            &mut |progress| {
                let _ = window.emit(jobs::LABEL_PROGRESS, progress);
            },
        )
    })
    .await
    .map(Response::new)
}

/// `CsvFile` in src/label/ipc.ts.
#[derive(Clone, Debug, serde::Serialize)]
pub struct CsvFile {
    pub name: String,
    pub rows: Vec<Vec<String>>,
}

/// The open dialog for a list label's CSV file, read here; null when it is cancelled. The path
/// never reaches the window, so nothing is granted.
#[tauri::command]
pub async fn label_pick_csv(window: Window) -> Result<Option<CsvFile>, Text> {
    blocking(move || {
        let Some(path) =
            open_dialog::pick(&window, "Choose a list", open_dialog::csv_filters(), false)?.pop()
        else {
            return Ok(None);
        };
        Ok(Some(CsvFile {
            name: crate::formats::display_name(&path),
            rows: jobs::read_csv(&path)?,
        }))
    })
    .await
}

// ---------------------------------------------------------------------------------------------
// Measure mode (src/measure/ipc.ts).

#[tauri::command]
pub async fn measure_pick(window: Window, request: Request<'_>) -> Result<jobs::PickReply, Text> {
    let bundle = bundle_of(&request, msg!("Could not measure there"))?;
    heavy(move || jobs::measure_pick(bundle, &window.state::<MeasureCache>())).await
}

/// A few numbers, so it runs right here.
#[tauri::command]
pub fn measure_fit(kind: String, points: Vec<measure::Feature>) -> Result<measure::Feature, Text> {
    jobs::measure_fit(&kind, &points)
}

/// A few numbers, so it runs right here.
#[tauri::command]
pub fn measure_evaluate(
    op: measure::Op,
    features: Vec<measure::Feature>,
    matrix: Vec<f64>,
) -> Result<measure::Evaluation, Text> {
    let matrix: crate::mesh::Matrix = matrix
        .try_into()
        .map_err(|_| text!("Could not measure: the part's matrix is not 16 numbers."))?;
    measure::evaluate(op, &features, &matrix)
}

/// Only drops the cached meshes, so it runs right here.
#[tauri::command]
pub fn measure_reset(cache: State<'_, MeasureCache>) {
    cache.clear();
}

// ---------------------------------------------------------------------------------------------
// Platform statistics (src/stats/ipc.ts).

#[tauri::command]
pub async fn platform_stats(
    window: Window,
    request: Request<'_>,
) -> Result<jobs::StatsReply, Text> {
    let bundle = bundle_of(&request, msg!("Could not work out the platform statistics"))?;
    heavy(move || {
        let registry = window.state::<RepairJobs>();
        jobs::platform_stats(bundle, &registry, &mut |progress| {
            let _ = window.emit(jobs::STATS_PROGRESS, progress);
        })
    })
    .await
}

// ---------------------------------------------------------------------------------------------
// Generate shell (src/shell/ipc.ts).

#[tauri::command]
pub async fn shell_generate(window: Window, request: Request<'_>) -> Result<Response, Text> {
    let bundle = bundle_of(&request, msg!("Could not generate the shell"))?;
    heavy(move || {
        let registry = window.state::<RepairJobs>();
        jobs::shell_generate(bundle, &registry, &mut |progress| {
            let _ = window.emit(jobs::SHELL_PROGRESS, progress);
        })
    })
    .await
    .map(Response::new)
}

// ---------------------------------------------------------------------------------------------
// Arrange: Align, Duplicate, Lay flat, Rotate to smallest box, Orient, Pack (src/arrange/ipc.ts).

#[tauri::command]
pub async fn arrange(window: Window, request: Request<'_>) -> Result<Response, Text> {
    let bundle = bundle_of(&request, msg!("Could not arrange the parts"))?;
    heavy(move || {
        let registry = window.state::<RepairJobs>();
        jobs::arrange(bundle, &registry, &mut |progress| {
            let _ = window.emit(jobs::ARRANGE_PROGRESS, progress);
        })
    })
    .await
    .map(Response::new)
}

/// Ends a 2D True Shape pack with the best so far. Only sets a flag, so it runs right here.
#[tauri::command]
pub fn arrange_finish(registry: State<'_, RepairJobs>, job: u64) {
    registry.finish(job);
}

// ---------------------------------------------------------------------------------------------
// Modify's mesh tools (src/modify/ipc.ts).

#[tauri::command]
pub async fn modify_run(window: Window, request: Request<'_>) -> Result<Response, Text> {
    let bundle = bundle_of(&request, msg!("Could not run the mesh tool"))?;
    heavy(move || {
        let registry = window.state::<RepairJobs>();
        jobs::modify_run(bundle, &registry, &mut |progress| {
            let _ = window.emit(jobs::MODIFY_PROGRESS, progress);
        })
    })
    .await
    .map(Response::new)
}

// ---------------------------------------------------------------------------------------------
// Hollow (src/hollow/ipc.ts).

#[tauri::command]
pub async fn hollow_preview(window: Window, request: Request<'_>) -> Result<Response, Text> {
    let bundle = bundle_of(&request, msg!("Could not hollow the part"))?;
    heavy(move || {
        let registry = window.state::<RepairJobs>();
        let cache = window.state::<jobs::HollowCache>();
        jobs::hollow_preview(bundle, &registry, &cache, &mut |progress| {
            let _ = window.emit(jobs::HOLLOW_PROGRESS, progress);
        })
    })
    .await
    .map(Response::new)
}

#[tauri::command]
pub async fn hollow_holes(window: Window, request: Request<'_>) -> Result<Response, Text> {
    let bundle = bundle_of(&request, msg!("Could not place the holes"))?;
    heavy(move || jobs::hollow_holes(bundle, &window.state::<jobs::HollowCache>()))
        .await
        .map(Response::new)
}

#[tauri::command]
pub async fn hollow_apply(window: Window, request: Request<'_>) -> Result<Response, Text> {
    let bundle = bundle_of(&request, msg!("Could not hollow the part"))?;
    heavy(move || {
        let registry = window.state::<RepairJobs>();
        let cache = window.state::<jobs::HollowCache>();
        jobs::hollow_apply(bundle, &registry, &cache, &mut |progress| {
            let _ = window.emit(jobs::HOLLOW_PROGRESS, progress);
        })
    })
    .await
    .map(Response::new)
}

/// The Hollow panel closed: its preview is no longer kept.
#[tauri::command]
pub fn hollow_close(cache: State<'_, jobs::HollowCache>) {
    cache.clear();
}

// ---------------------------------------------------------------------------------------------
// Cuts with pins and free cuts (src/shape/ipc.ts).

#[tauri::command]
pub async fn shape_run(window: Window, request: Request<'_>) -> Result<Response, Text> {
    let bundle = bundle_of(&request, msg!("Could not run the tool"))?;
    heavy(move || {
        let registry = window.state::<RepairJobs>();
        jobs::shape_run(bundle, &registry, &mut |progress| {
            let _ = window.emit(jobs::SHAPE_PROGRESS, progress);
        })
    })
    .await
    .map(Response::new)
}

// ---------------------------------------------------------------------------------------------
// The lighter copy a part is drawn with (src/lod/copies.ts).

#[tauri::command]
pub async fn lighten(window: Window, request: Request<'_>) -> Result<Response, Text> {
    let bundle = bundle_of(&request, msg!("Could not make the lighter copy"))?;
    heavy(move || {
        let registry = window.state::<RepairJobs>();
        jobs::lighten(bundle, &registry, &mut |progress| {
            let _ = window.emit(jobs::SHAPE_PROGRESS, progress);
        })
    })
    .await
    .map(Response::new)
}

// ---------------------------------------------------------------------------------------------
// Part analyses (src/analysis/ipc.ts).

#[tauri::command]
pub async fn analyze_part(window: Window, request: Request<'_>) -> Result<Response, Text> {
    let bundle = bundle_of(&request, msg!("Could not analyze the part"))?;
    heavy(move || {
        let registry = window.state::<RepairJobs>();
        jobs::analyze_part(bundle, &registry, &mut |progress| {
            let _ = window.emit(jobs::ANALYSIS_PROGRESS, progress);
        })
    })
    .await
    .map(Response::new)
}

#[tauri::command]
pub async fn packing_presets_load(app: AppHandle) -> Result<Map<String, Value>, Text> {
    let dir = config_dir(&app, msg!("Could not read your packing presets"))?;
    blocking(move || jobs::load_presets(&dir)).await
}

#[tauri::command]
pub async fn packing_presets_save(app: AppHandle, presets: Map<String, Value>) -> Result<(), Text> {
    let dir = config_dir(&app, msg!("Could not save your packing presets"))?;
    blocking(move || jobs::save_presets(&dir, &presets)).await
}

/// The analysis and mesh tool presets (`group` "analysis" or "modify", src/dialogs/presets.ts).
#[tauri::command]
pub async fn settings_presets_load(
    app: AppHandle,
    group: String,
) -> Result<Map<String, Value>, Text> {
    let (file, what) =
        jobs::preset_file(&group).ok_or_else(|| text!("Could not read the presets."))?;
    let dir = config_dir(
        &app,
        text!("Could not read your {what}", what = Text::from(what)),
    )?;
    blocking(move || jobs::load_preset_file(&dir, file, what)).await
}

#[tauri::command]
pub async fn settings_presets_save(
    app: AppHandle,
    group: String,
    presets: Map<String, Value>,
) -> Result<(), Text> {
    let (file, what) =
        jobs::preset_file(&group).ok_or_else(|| text!("Could not save the presets."))?;
    let dir = config_dir(
        &app,
        text!("Could not save your {what}", what = Text::from(what)),
    )?;
    blocking(move || jobs::save_preset_file(&dir, file, what, &presets)).await
}

/// A few numbers, so it runs right here.
#[tauri::command]
pub fn shell_estimate(parts: Vec<EstimatePart>, settings: ShellSettings) -> Estimate {
    jobs::shell_estimate(&parts, &settings)
}

/// Export to CSV: `path` must be a file picked in the save dialog (pick_save_file).
#[tauri::command]
pub async fn export_text(
    grants: State<'_, Grants>,
    path: String,
    text: String,
) -> Result<(), Text> {
    let path = PathBuf::from(path);
    grants.check_write(&path, "csv", msg!("Could not write"))?;
    blocking(move || jobs::export_text(&path, &text)).await
}

/// Generate report: `path` must be a file picked in the save dialog; its extension says PDF or HTML.
#[tauri::command]
pub async fn export_report(
    grants: State<'_, Grants>,
    path: String,
    report: Report,
) -> Result<(), Text> {
    let path = PathBuf::from(path);
    let page = path
        .extension()
        .is_some_and(|e| e.eq_ignore_ascii_case("html"));
    grants.check_write(
        &path,
        if page { "html" } else { "pdf" },
        msg!("Could not write"),
    )?;
    heavy(move || {
        let bytes = if page {
            report::html(&report)?.into_bytes()
        } else {
            report::pdf(&report)?
        };
        jobs::export_bytes(&path, &bytes)
    })
    .await
}

/// Save screenshot: a PNG in base64 to a file picked in the save dialog.
#[tauri::command]
pub async fn export_picture(
    grants: State<'_, Grants>,
    path: String,
    png: String,
) -> Result<(), Text> {
    let path = PathBuf::from(path);
    grants.check_write(&path, "png", msg!("Could not write"))?;
    heavy(move || jobs::export_bytes(&path, &report::png(&png)?)).await
}

/// The app's config folder, which holds the user's repair scripts. `action` starts the message.
fn config_dir(app: &AppHandle, action: impl Into<Text>) -> Result<PathBuf, Text> {
    let failed = action.into();
    app.path().app_config_dir().map_err(|e| {
        text!(
            "{failed}: the settings folder cannot be found ({e}).",
            failed = failed,
            e = e
        )
    })
}

#[tauri::command]
pub async fn repair_scripts_load(app: AppHandle) -> Result<Option<StoredScripts>, Text> {
    let dir = config_dir(&app, msg!("Could not read your repair scripts"))?;
    blocking(move || jobs::load_scripts(&dir)).await
}

#[tauri::command]
pub async fn repair_scripts_save(app: AppHandle, data: StoredScripts) -> Result<(), Text> {
    let dir = config_dir(&app, msg!("Could not save your repair scripts"))?;
    blocking(move || jobs::save_scripts(&dir, &data)).await
}

/// The open dialog for a script file; the file is read here. Null when the dialog is cancelled.
#[tauri::command]
pub async fn repair_script_import(window: Window) -> Result<Option<Imported>, Text> {
    blocking(move || {
        let filters = open_dialog::script_filters();
        let Some(path) = open_dialog::pick(&window, "Import repair script", filters, false)?.pop()
        else {
            return Ok(None);
        };
        jobs::import_script(&path).map(Some)
    })
    .await
}

/// The save dialog for exporting `script`, which is written here. False when it is cancelled.
#[tauri::command]
pub async fn repair_script_export(window: Window, script: Script) -> Result<bool, Text> {
    let dialog = window
        .dialog()
        .file()
        .set_parent(&window)
        .set_title("Export repair script")
        .add_filter("tricky3D script (*.json)", &["json"])
        .set_file_name(jobs::script_file_name(&script.name));
    blocking(move || {
        let Some(path) = dialog.blocking_save_file().and_then(|p| p.into_path().ok()) else {
            return Ok(false);
        };
        jobs::export_script(&path, &script).map(|()| true)
    })
    .await
}

#[cfg(test)]
mod tests {
    use std::path::{Path, PathBuf};

    use crate::formats::{ExportFormat, NamedMesh, write_export};
    use crate::grants::Grants;
    use crate::jobs;
    use crate::mesh::{IDENTITY, make_box};
    use crate::progress::Progress;
    use crate::project::{self, PartOut};

    use super::path_text;

    /// What a path picked in a dialog goes through: `path_text` sends it to the window as JSON, and
    /// the window sends the same text back as the file command's `path` argument.
    fn through_the_window(picked: &Path) -> String {
        let sent = serde_json::to_string(&path_text(picked)).unwrap();
        serde_json::from_str(&sent).unwrap()
    }

    #[test]
    fn picked_files_with_spaces_and_non_ascii_names_pass_the_grant_check_and_open() {
        let root = crate::test_dir::temp_dir("picked");
        // "й" spelled as macOS file names often store it: "и" plus a combining breve.
        let folder = root
            .join("Модели 3D")
            .join("Мои\u{438}\u{306} файлы (копия)");
        std::fs::create_dir_all(&folder).unwrap();
        let mesh = make_box([0.0; 3], [10.0; 3]);

        let stl = folder.join("деталь номер 1.STL");
        let bytes = write_export(
            std::io::Cursor::new(Vec::new()),
            ExportFormat::StlBinary,
            "деталь",
            &[NamedMesh {
                name: "деталь",
                mesh: &mesh,
            }],
        )
        .unwrap()
        .into_inner();
        std::fs::write(&stl, bytes).unwrap();

        let project_file = folder.join("плита и стол.3MF");
        let part = PartOut {
            name: "деталь",
            matrix: IDENTITY,
            color: None,
            visible: true,
            transparent: false,
            locked: false,
            priority: None,
            rotation: None,
            measurements: None,
            analyses: None,
            colors: None,
            source: None,
            extras: None,
            mesh: &mesh,
        };
        project::save_file(&project_file, [200.0; 3], None, &[part]).unwrap();

        let grants = Grants::default();
        // Picked in Import part or File › Open (a mesh): readable.
        grants.allow_read(stl.clone());
        let arg = through_the_window(&stl);
        assert_eq!(PathBuf::from(&arg), stl);
        grants.check_read(Path::new(&arg)).unwrap();
        jobs::import_mesh(Path::new(&arg), false, &mut Progress::silent()).unwrap();

        // Picked in File › Open (a 3MF): readable, and writable once it opened as a project.
        grants.allow_project(project_file.clone());
        let arg = through_the_window(&project_file);
        grants.check_read(Path::new(&arg)).unwrap();
        jobs::open_project(Path::new(&arg), &mut Progress::silent()).unwrap();
        grants.adopt_project(Path::new(&arg));
        grants
            .check_write(Path::new(&arg), "3mf", "Could not save")
            .unwrap();
    }
}
