//! The work behind each Tauri command as plain functions. src/commands.rs only moves it onto a
//! background thread and converts IPC types, so tests run exactly what the app runs.

use crate::texts::Text;
use crate::{msg, text};
use std::cell::RefCell;
use std::collections::{HashMap, HashSet};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};

use crate::arrange::pack::Rotation;
use crate::bundle::{self, Blob, BlobRef, Bundle, Extra, InMesh, OutMesh};
use crate::formats::paint::{self, Look, Paint, Picture};
use crate::formats::{self, ExportFormat, NamedMesh, display_name};
use crate::measure;
use crate::mesh::{
    Analysis, IDENTITY, Matrix, Mesh, MeshStats, analyze, analyze_unless_cancelled, bake,
    join_coincident, stats,
};
use crate::ops;
use crate::progress::{Progress, Stage};
use crate::project::{self, PartOut};
use crate::repair::open_edges::open_sides;
use crate::repair::scripts::{self, Imported, Script, Step, StoredScripts};
use crate::repair::shape::{self, Shape};
use crate::repair::status::{self, StatusDetail};
use crate::repair::topology::Edges;
use crate::repair::{
    self, Action, ActionId, Control, Origin, RepairError, ScriptOutcome, defaults, shells,
};
use crate::stats;

mod analysis;
mod arrange;
mod hollow;
mod modify;
mod solids;
pub use analysis::{ANALYSIS_PROGRESS, AnalysisProgress, analyze_part};
pub use arrange::{
    ARRANGE_PROGRESS, ArrangeProgress, PRESETS_FILE, arrange, load_preset_file, load_presets,
    preset_file, save_preset_file, save_presets,
};
pub use hollow::{
    HOLLOW_PROGRESS, HollowCache, HollowProgress, hollow_apply, hollow_holes, hollow_preview,
};
pub use modify::{MODIFY_PROGRESS, ModifyProgress, modify_run};
pub use solids::{SHAPE_PROGRESS, ShapeProgress, lighten, shape_run};

/// `import_mesh`: reads, welds and measures a file; returns the bundle described in src/io/ipc.ts.
pub fn import_mesh(path: &Path, merge: bool, progress: &mut Progress) -> Result<Vec<u8>, Text> {
    let options = formats::ImportOptions { merge, units: None };
    import_mesh_with(path, &options, progress)
}

/// `import_mesh` with the Import options: objects merged or not, and the unit to read the file in
/// (None: the file's own, else millimetres). The meta's `unit` is the millimetres per unit used,
/// null when the file names none. A part's colour comes as info `color` ("#rrggbb"), its triangles'
/// colours as `extra.colors`, one 0xRRGGBB per triangle.
pub fn import_mesh_with(
    path: &Path,
    options: &formats::ImportOptions,
    progress: &mut Progress,
) -> Result<Vec<u8>, Text> {
    let imported = formats::import_with(path, options, progress)?;
    let analyses = analyze_all(imported.parts.iter().map(|p| &p.mesh), progress);
    let mut meta = Map::new();
    meta.insert("format".into(), json!(imported.format.id()));
    meta.insert("objectCount".into(), json!(imported.object_count));
    meta.insert("splittable".into(), json!(imported.splittable));
    meta.insert("warnings".into(), json!(imported.warnings));
    meta.insert("unit".into(), json!(imported.unit));
    meta.insert("pictures".into(), pictures_out(&imported.pictures));
    let packed: Vec<Option<Vec<u32>>> = imported
        .parts
        .iter()
        .map(|part| {
            part.colors.as_ref().map(|c| {
                c.as_chunks::<3>()
                    .0
                    .iter()
                    .map(|rgb| (rgb[0] as u32) << 16 | (rgb[1] as u32) << 8 | rgb[2] as u32)
                    .collect()
            })
        })
        .collect();
    let meshes: Vec<OutMesh> = imported
        .parts
        .iter()
        .zip(&analyses)
        .map(|(part, analysis)| {
            let mut info = Map::new();
            info.insert("name".into(), json!(part.name));
            if let Some(matrix) = &part.matrix {
                info.insert("matrix".into(), json!(matrix.to_vec()));
            }
            if let Some(color) = part.color {
                info.insert("color".into(), json!(formats::scene::hex(color)));
            }
            info.insert("stats".into(), json!(analysis.stats));
            out_mesh(info, &part.mesh, analysis)
        })
        .collect();
    let extra: Vec<Extra> = packed
        .iter()
        .zip(&imported.parts)
        .map(|(c, part)| {
            let mut out: Extra = Vec::new();
            if let Some(c) = c {
                out.push(("colors", BlobRef::U32(c)));
            }
            out.extend(paint_out(&part.paint));
            out
        })
        .collect();
    Ok(bundle::encode_with_extra(&meta, &meshes, &extra))
}

/// `open_project`: reads a project 3MF with its parts' display fields and the platform size.
pub fn open_project(path: &Path, progress: &mut Progress) -> Result<Vec<u8>, Text> {
    open_project_with_sources(path, progress).map(|(bytes, _)| bytes)
}

/// Pictures as the window takes them: {name, type, data (base64)}.
fn pictures_out(pictures: &[Picture]) -> Value {
    let one = |p: &Picture| {
        let kind = paint::kind(&p.bytes).unwrap_or_default();
        json!({"name": p.name, "type": kind, "data": paint::to_base64(&p.bytes)})
    };
    json!(pictures.iter().map(one).collect::<Vec<_>>())
}

/// `extra.uv` and `extra.picture` of a part with pictures.
fn paint_out(paint: &Option<Paint>) -> Extra<'_> {
    match paint {
        Some(p) => vec![
            ("uv", BlobRef::F32(&p.uv)),
            ("picture", BlobRef::U32(&p.picture)),
        ],
        None => Vec::new(),
    }
}

/// `open_project`, also returning the files the parts were imported from (as the project saved
/// them), so Save and Export can open their dialogs in those folders again.
pub fn open_project_with_sources(
    path: &Path,
    progress: &mut Progress,
) -> Result<(Vec<u8>, Vec<PathBuf>), Text> {
    let project = project::open_file(path, progress)?;
    let sources: Vec<PathBuf> = project
        .parts
        .iter()
        .filter_map(|p| p.source.as_deref().map(PathBuf::from))
        .collect();
    let analyses = analyze_all(project.parts.iter().map(|p| &p.mesh), progress);
    let mut meta = Map::new();
    meta.insert("platform".into(), json!(project.platform));
    meta.insert("extras".into(), json!(project.extras));
    meta.insert("warnings".into(), json!(project.warnings));
    let meshes: Vec<OutMesh> = project
        .parts
        .iter()
        .zip(&analyses)
        .map(|(part, analysis)| {
            let mut info = Map::new();
            info.insert("name".into(), json!(part.name));
            info.insert("matrix".into(), json!(part.matrix.to_vec()));
            if let Some(color) = &part.color {
                info.insert("color".into(), json!(color));
            }
            for (key, value) in [
                ("visible", part.visible),
                ("transparent", part.transparent),
                ("locked", part.locked),
            ] {
                if let Some(value) = value {
                    info.insert(key.into(), json!(value));
                }
            }
            if let Some(priority) = part.priority {
                info.insert("priority".into(), json!(priority));
            }
            if let Some(rotation) = part.rotation {
                info.insert("rotation".into(), json!(rotation.word()));
            }
            if let Some(measurements) = &part.measurements {
                info.insert("measurements".into(), json!(measurements));
            }
            if let Some(analyses) = &part.analyses {
                info.insert("analyses".into(), json!(analyses));
            }
            if let Some(colors) = &part.colors {
                info.insert("colors".into(), json!(colors));
            }
            if let Some(source) = &part.source {
                info.insert("source".into(), json!(source));
            }
            if let Some(extras) = &part.extras {
                info.insert("extras".into(), json!(extras));
            }
            info.insert("stats".into(), json!(analysis.stats));
            out_mesh(info, &part.mesh, analysis)
        })
        .collect();
    meta.insert("pictures".into(), pictures_out(&project.pictures));
    let extras: Vec<Extra> = project.parts.iter().map(|p| paint_out(&p.paint)).collect();
    Ok((bundle::encode_with_extra(&meta, &meshes, &extras), sources))
}

fn out_mesh<'a>(info: Map<String, Value>, mesh: &'a Mesh, analysis: &'a Analysis) -> OutMesh<'a> {
    OutMesh {
        info,
        positions: &mesh.positions,
        indices: &mesh.indices,
        edges: Some(&analysis.problem_edges),
    }
}

/// Measures every mesh, reporting the analyze stage weighted by triangle count.
fn analyze_all<'a>(
    meshes: impl Iterator<Item = &'a Mesh>,
    progress: &mut Progress,
) -> Vec<Analysis> {
    let meshes: Vec<&Mesh> = meshes.collect();
    let total = meshes
        .iter()
        .map(|m| m.triangle_count())
        .sum::<usize>()
        .max(1) as f64;
    let mut done = 0.0;
    let mut out = Vec::with_capacity(meshes.len());
    for mesh in meshes {
        let share = mesh.triangle_count() as f64 / total;
        out.push(analyze(mesh, &mut |f| {
            progress.report(Stage::Analyze, done + f * share)
        }));
        done += share;
    }
    progress.report(Stage::Analyze, 1.0);
    out
}

fn export_format(meta: &Map<String, Value>, file: &str) -> Result<ExportFormat, Text> {
    meta.get("format")
        .and_then(Value::as_str)
        .and_then(ExportFormat::parse)
        .ok_or_else(|| {
            text!(
                "Could not write \"{file}\": the export format is unknown.",
                file = file
            )
        })
}

/// True when anything has the name `path`, a folder or a broken link too: writing would replace it.
/// The system answers the way it compares names, so case and short names are its own.
fn is_there(path: &Path) -> bool {
    std::fs::symlink_metadata(path).is_ok()
}

/// `export_mesh`: bakes each part's matrix into its vertices and writes one file. The system's
/// dialog asked before it gave the name of a file that is there, but knows nothing of the files
/// colours go to beside it (formats::companion_names): unless the meta says `replace`, it writes
/// nothing while any of those is there and returns their names, so the window can ask.
pub fn export_mesh(bundle: Bundle) -> Result<Vec<String>, Text> {
    let path = path_field(&bundle.meta)?;
    let file = display_name(&path);
    let format = export_format(&bundle.meta, &file)?;
    let parts = parts_from(&bundle, &file)?;
    let baked: Vec<Mesh> = parts
        .iter()
        .map(|(_, matrix, mesh)| bake(mesh, matrix))
        .collect();
    let named: Vec<NamedMesh> = parts
        .iter()
        .zip(&baked)
        .map(|((name, _, _), mesh)| NamedMesh { name, mesh })
        .collect();
    let looks: Vec<Option<Look>> = (bundle.meshes.iter().zip(&parts))
        .map(|(m, (_, matrix, _))| look_from(m, matrix))
        .collect();
    let pictures = pictures_from(&bundle);
    if !replaces(&bundle.meta) {
        let mut existing = formats::companion_names(&path, format, &named, &looks, &pictures);
        existing.retain(|name| is_there(&path.with_file_name(name)));
        if !existing.is_empty() {
            return Ok(existing);
        }
    }
    formats::export_painted(&path, format, &named, &looks, &pictures)?;
    Ok(Vec::new())
}

/// The window asked, and the files that are there may be replaced.
fn replaces(meta: &Map<String, Value>) -> bool {
    meta.get("replace").and_then(Value::as_bool) == Some(true)
}

/// A part's colours and pictures on the way out: `extra.colors` (0xRRGGBB per triangle), and with them `extra.uv` and
/// `extra.picture`, as the import gives them.
fn look_from(m: &InMesh, matrix: &Matrix) -> Option<Look> {
    let Some(Blob::U32(colors)) = m.extra("colors") else {
        return None;
    };
    let colors = colors
        .iter()
        .map(|c| [(c >> 16) as u8, (c >> 8) as u8, *c as u8])
        .collect();
    let paint = match (m.extra("uv"), m.extra("picture")) {
        (Some(Blob::F32(uv)), Some(Blob::U32(picture))) => Some(Paint {
            uv: uv.clone(),
            picture: picture.clone(),
        }),
        _ => None,
    };
    // `bake` turns the triangles of a mirrored part round.
    let turned = crate::mesh::linear_determinant(matrix) < 0.0;
    Some(Look {
        colors,
        paint: paint.map(|p| if turned { p.turned() } else { p }),
    })
}

/// The meta's `pictures`: {name, data (base64)} each.
fn pictures_from(bundle: &Bundle) -> Vec<Picture> {
    let list = bundle.meta.get("pictures").and_then(Value::as_array);
    list.into_iter()
        .flatten()
        .map(|p| {
            let text = |key: &str| p.get(key).and_then(Value::as_str).unwrap_or_default();
            Picture {
                name: text("name").to_string(),
                bytes: paint::from_base64(text("data")).unwrap_or_default(),
            }
        })
        .collect()
}

/// `EachResult` in src/io/ipc.ts: the files `export_each` wrote (each part's own, not those its
/// colours are in), or, when it wrote none, the files that are already there.
#[derive(Debug, Default, Serialize)]
pub struct EachResult {
    pub written: Vec<String>,
    pub existing: Vec<String>,
    /// Cancelled before the last file: `written` names those that were done.
    pub stopped: bool,
}

/// `export_each`: one file per part in the folder of `path` (the file picked in the Export dialog),
/// each named after its part (formats::part_file_names) with its matrix baked in, and beside it the
/// files its colours go to (formats::companion_names), for which all of this holds too. Unless the meta
/// says `replace`, it writes nothing while any of those files is already there and lists them
/// instead, so the window can ask first. A part never writes over a file this export wrote for
/// another part, even through another name the system answers to (a short 8.3 name on Windows).
/// Each file is written whole or not at all, so running it again after a failure only rewrites
/// files. With `shells` in the meta, each shell of a part (`ops::shells::split_shells`: pieces not
/// joined to the rest) gets a file of its own, "<part> - shell 1" and so on, where it sits; a part
/// of one shell keeps its own name.
pub fn export_each(
    bundle: Bundle,
    cancel: &AtomicBool,
    report: &mut dyn FnMut(f64),
) -> Result<EachResult, Text> {
    let path = path_field(&bundle.meta)?;
    let file = display_name(&path);
    let format = export_format(&bundle.meta, &file)?;
    let replace = replaces(&bundle.meta);
    let by_shell = bundle.meta.get("shells").and_then(Value::as_bool) == Some(true);
    let folder = path
        .parent()
        .filter(|f| !f.as_os_str().is_empty())
        .ok_or_else(|| {
            text!(
                "Could not export next to \"{file}\": it names no folder.",
                file = file
            )
        })?;
    let parts = parts_from(&bundle, &file)?;
    // A shell on its own has no colours: which triangles it took is not kept.
    let split: Vec<(String, Matrix, std::borrow::Cow<Mesh>, Option<Look>)> = parts
        .into_iter()
        .zip(&bundle.meshes)
        .flat_map(|((name, matrix, mesh), sent)| {
            let shells = if by_shell {
                ops::shells::split_shells(mesh)
            } else {
                Vec::new()
            };
            if shells.len() <= 1 {
                vec![(
                    name,
                    matrix,
                    std::borrow::Cow::Borrowed(mesh),
                    look_from(sent, &matrix),
                )]
            } else {
                shells
                    .into_iter()
                    .enumerate()
                    .map(|(k, shell)| {
                        (
                            format!("{name} - shell {}", k + 1),
                            matrix,
                            std::borrow::Cow::Owned(shell),
                            None,
                        )
                    })
                    .collect()
            }
        })
        .collect();
    let parts = split;
    let pictures = pictures_from(&bundle);
    let ext = format.extension();
    let names = formats::part_file_names(parts.iter().map(|(name, ..)| name.as_str()), ext);
    let there = |name: &str| is_there(&folder.join(name));
    // The files of part `i` as `file`: it, and those its colours go to.
    let files_of = |i: usize, file: &str| -> Vec<String> {
        let (name, _, mesh, look) = &parts[i];
        let part = [NamedMesh { name, mesh }];
        let look = std::slice::from_ref(look);
        let mut files = vec![file.to_string()];
        files.extend(formats::companion_names(
            Path::new(file),
            format,
            &part,
            look,
            &pictures,
        ));
        files
    };
    let planned: Vec<Vec<String>> = (names.iter().enumerate())
        .map(|(i, name)| files_of(i, name))
        .collect();
    let mut existing: Vec<String> = planned.concat();
    existing.retain(|name| there(name));
    if !replace && !existing.is_empty() {
        return Ok(EachResult {
            existing,
            ..EachResult::default()
        });
    }
    // Every name planned, in any letter case, as part_file_names counts them.
    let mut taken: HashSet<String> = (planned.iter().flatten())
        .map(|name| name.to_lowercase())
        .collect();
    let mut written = Vec::with_capacity(names.len());
    // The files written so far, as the system names them (long names, the case on disk).
    let mut ours: Vec<PathBuf> = Vec::new();
    let count = names.len();
    for (i, ((name, matrix, mesh, look), mut files)) in parts.iter().zip(planned).enumerate() {
        // Between files, so none is left half written.
        if cancel.load(Ordering::Relaxed) {
            return Ok(EachResult {
                written,
                stopped: true,
                ..EachResult::default()
            });
        }
        report(i as f64 / count as f64);
        // A name can reach a file written a moment ago for another part, through another name the
        // system also answers to, such as a short 8.3 name ("GUN-ST~1.STL" for "gun -
        // stand.stl"). A file that was not there before may also have been made meanwhile. Neither
        // is written over: the part takes the next free name. Only files that were there before
        // are replaced, and only when the window asked (`replace`).
        // The files of its colours go with it, whichever of them is in the way.
        let lands_on_ours = |name: &String| {
            std::fs::canonicalize(folder.join(name)).is_ok_and(|file| ours.contains(&file))
        };
        let in_the_way =
            |name: &String| there(name) && (!existing.contains(name) || lands_on_ours(name));
        if files.iter().any(in_the_way) {
            let planned = &files[0];
            let stem = planned.strip_suffix(&format!(".{ext}")).unwrap_or(planned);
            files = (2..)
                .map(|n| files_of(i, &format!("{stem} ({n}).{ext}")))
                .find(|files| {
                    (files.iter()).all(|f| !taken.contains(&f.to_lowercase()) && !there(f))
                })
                .expect("a free name");
            taken.extend(files.iter().map(|f| f.to_lowercase()));
        }
        let target = folder.join(&files[0]);
        let baked = bake(mesh, matrix);
        let part = [NamedMesh { name, mesh: &baked }];
        formats::export_painted(
            &target,
            format,
            &part,
            std::slice::from_ref(look),
            &pictures,
        )?;
        ours.extend((files.iter()).filter_map(|f| std::fs::canonicalize(folder.join(f)).ok()));
        written.push(files.swap_remove(0));
    }
    Ok(EachResult {
        written,
        ..EachResult::default()
    })
}

/// `save_project`: writes a project 3MF, each part where it sits on the platform with its matrix
/// kept in the metadata (src/project.rs).
pub fn save_project(bundle: Bundle) -> Result<(), Text> {
    let path = path_field(&bundle.meta)?;
    save_project_to(&path, &bundle)
}

/// Writes the project in `bundle` to `path` (the bundle's own path is not looked at): Save, and
/// autosave into the app's data folder.
pub fn save_project_to(path: &Path, bundle: &Bundle) -> Result<(), Text> {
    let path = path.to_path_buf();
    let file = display_name(&path);
    let platform = bundle
        .meta
        .get("platform")
        .and_then(Value::as_array)
        .and_then(|a| {
            match a
                .iter()
                .map(Value::as_f64)
                .collect::<Option<Vec<f64>>>()?
                .as_slice()
            {
                &[x, y, z] if [x, y, z].iter().all(|v| v.is_finite() && *v > 0.0) => {
                    Some([x, y, z])
                }
                _ => None,
            }
        })
        .ok_or_else(|| {
            text!(
                "Could not save \"{file}\": the platform size is not valid.",
                file = file
            )
        })?;
    let parts = parts_from(bundle, &file)?;
    let out: Vec<PartOut> = parts
        .iter()
        .zip(&bundle.meshes)
        .map(|((name, matrix, mesh), m)| PartOut {
            name,
            matrix: *matrix,
            color: m.info.get("color").and_then(Value::as_str),
            visible: m
                .info
                .get("visible")
                .and_then(Value::as_bool)
                .unwrap_or(true),
            transparent: m
                .info
                .get("transparent")
                .and_then(Value::as_bool)
                .unwrap_or(false),
            locked: m
                .info
                .get("locked")
                .and_then(Value::as_bool)
                .unwrap_or(false),
            priority: m
                .info
                .get("priority")
                .and_then(Value::as_u64)
                .and_then(|p| u8::try_from(p).ok())
                .filter(|p| *p <= project::MAX_PRIORITY),
            rotation: m
                .info
                .get("rotation")
                .and_then(Value::as_str)
                .and_then(Rotation::from_word),
            measurements: m.info.get("measurements").and_then(Value::as_str),
            analyses: m.info.get("analyses").and_then(Value::as_str),
            colors: m.info.get("colors").and_then(Value::as_str),
            source: m.info.get("source").and_then(Value::as_str),
            extras: m.info.get("extras").and_then(Value::as_str),
            mesh,
        })
        .collect();
    let extras = bundle.meta.get("extras").and_then(Value::as_str);
    project::save_file(&path, platform, extras, &out)
}

/// `find_pieces`: meta {pieces: LoosePiece[] (src/repair/types.ts)} and one mesh, a part's; each piece
/// where it is in that mesh now, or null when it is gone or joined.
pub fn find_pieces(bundle: Bundle) -> Result<Vec<Option<shape::Loose>>, Text> {
    let damaged = || text!("Could not check the loose pieces: the request is damaged.");
    let wanted: Vec<shape::Wanted> = (bundle.meta.get("pieces"))
        .and_then(|p| serde_json::from_value(p.clone()).ok())
        .ok_or_else(damaged)?;
    let [part] = &bundle.meshes[..] else {
        return Err(damaged());
    };
    part.mesh.check().map_err(|_| damaged())?;
    let never = AtomicBool::new(false);
    shape::find_loose(&part.mesh, &wanted, &mut Control::new(&never, |_| {})).map_err(run_error)
}

/// `mesh_stats`: measures each mesh in order.
pub fn mesh_stats(bundle: Bundle) -> Result<Vec<MeshStats>, Text> {
    bundle
        .meshes
        .iter()
        .map(|m| {
            m.mesh.check().map_err(|reason| {
                text!("Could not measure the part: {reason}.", reason = reason)
            })?;
            Ok(stats(&m.mesh))
        })
        .collect()
}

fn path_field(meta: &Map<String, Value>) -> Result<PathBuf, Text> {
    match meta.get("path").and_then(Value::as_str) {
        Some(path) if !path.trim().is_empty() => Ok(PathBuf::from(path)),
        _ => Err(text!("Could not save: no file was chosen.")),
    }
}

/// (name, matrix, mesh) per part of a bundle, each mesh checked.
fn parts_from<'b>(bundle: &'b Bundle, file: &str) -> Result<Vec<(String, Matrix, &'b Mesh)>, Text> {
    bundle
        .meshes
        .iter()
        .enumerate()
        .map(|(n, m)| {
            let (name, matrix) = checked_part(m, n).map_err(|reason| {
                text!(
                    "Could not write \"{file}\": {reason}.",
                    file = file,
                    reason = reason
                )
            })?;
            Ok((name, matrix, &m.mesh))
        })
        .collect()
}

/// A bundle mesh's part name and matrix (missing = identity), after `Mesh::check`. The error is a
/// reason clause naming the part, for the caller's sentence.
fn checked_part(m: &InMesh, n: usize) -> Result<(String, Matrix), Text> {
    let name = formats::clean_name(m.info.get("name").and_then(Value::as_str))
        .unwrap_or_else(|| format!("Part {}", n + 1));
    let damaged = |reason: Text| {
        text!(
            "the data for \"{name}\" is damaged ({reason})",
            name = name,
            reason = reason
        )
    };
    m.mesh.check().map_err(damaged)?;
    let matrix = match m.info.get("matrix") {
        None | Some(Value::Null) => IDENTITY,
        Some(Value::Array(values)) => {
            let values: Option<Vec<f64>> = values
                .iter()
                .map(|v| v.as_f64().filter(|v| v.is_finite()))
                .collect();
            values
                .and_then(|v| Matrix::try_from(v.as_slice()).ok())
                .ok_or_else(|| damaged(msg!("its matrix is not 16 numbers").into()))?
        }
        Some(_) => return Err(damaged(msg!("its matrix is not 16 numbers").into())),
    };
    Ok((name, matrix))
}

// ---------------------------------------------------------------------------------------------
// Mesh operations. Each takes one bundle mesh per part with info
// { "name", "matrix" }, works in world space, and returns results with an identity matrix.

/// Every mesh of an operation's bundle in world space: checked, then its matrix baked in.
/// `action` starts the error sentence, such as "Could not split the part".
fn world_meshes(bundle: Bundle, action: &'static str, join: bool) -> Result<Vec<Mesh>, Text> {
    world_meshes_with(bundle, action, |_, baked| {
        join.then(|| join_coincident(baked)).flatten()
    })
}

/// The parts in world space; `join` gets a part and what its matrix made of it, and may join vertices of that.
fn world_meshes_with(
    bundle: Bundle,
    action: &'static str,
    join: impl Fn(&Mesh, &Mesh) -> Option<Mesh>,
) -> Result<Vec<Mesh>, Text> {
    bundle
        .meshes
        .into_iter()
        .enumerate()
        .map(|(n, m)| {
            let (_, matrix) = checked_part(&m, n).map_err(|reason| {
                text!(
                    "{failed}: {reason}.",
                    failed = Text::from(action),
                    reason = reason
                )
            })?;
            // The window's arrays already are world space for an identity matrix: no copy.
            if matrix == IDENTITY {
                return Ok(m.mesh);
            }
            let baked = bake(&m.mesh, &matrix);
            Ok(join(&m.mesh, &baked).unwrap_or(baked))
        })
        .collect()
}

/// `split_shells`: meta out {"counts": [shells per input]}; meshes out: the shells of every input
/// with two or more, in input order then shell order (largest first), info {"source": i, "stats"}
/// plus problem edges. An input with one shell returns none. With {"keepCavities": true} a cavity stays with the
/// shell round it (`ops::shells::split_bodies`).
pub fn split_shells(bundle: Bundle) -> Result<Vec<u8>, Text> {
    let keep_cavities = bundle.meta.get("keepCavities").and_then(Value::as_bool);
    let meshes = world_meshes(bundle, msg!("Could not split the part"), false)?;
    let mut counts = Vec::with_capacity(meshes.len());
    let mut results = Vec::new();
    let keep_cavities = keep_cavities == Some(true);
    for (i, mesh) in meshes.iter().enumerate() {
        let found = if keep_cavities {
            ops::shells::split_bodies(mesh)
        } else {
            ops::shells::split_shells(mesh)
        };
        counts.push(found.len());
        if found.len() >= 2 {
            results.extend(found.into_iter().map(|m| (source_info(i), m)));
        }
    }
    let mut meta = Map::new();
    meta.insert("counts".into(), json!(counts));
    Ok(encode_results(&meta, &results))
}

/// `merge_meshes`: Merge parts. Two or more meshes in; one mesh out, the baked inputs concatenated
/// in the given order without welding one to another, info {"stats"} plus problem edges. Within
/// an input, vertices its bake moved onto one position are joined (`join_coincident`), so the
/// result holds each part as import would have read it from a file in world space.
pub fn merge_meshes(bundle: Bundle) -> Result<Vec<u8>, Text> {
    const ACTION: &str = msg!("Could not merge the parts");
    if bundle.meshes.len() < 2 {
        return Err(text!(
            "{failed}: at least two parts are needed.",
            failed = Text::from(ACTION)
        ));
    }
    let meshes = world_meshes(bundle, ACTION, true)?;
    let refs: Vec<&Mesh> = meshes.iter().collect();
    let merged = ops::concat(&refs).map_err(|reason| {
        text!(
            "{failed}: {reason}.",
            failed = Text::from(ACTION),
            reason = reason
        )
    })?;
    drop(meshes); // Before measuring and encoding: a big merge would otherwise be held twice.
    Ok(encode_results(&Map::new(), &[(Map::new(), merged)]))
}

/// `cut_meshes`: meta in {"job", "normal": [x, y, z], "offset", "cap": bool, "gap": mm >= 0 (optional)};
/// the plane is dot(normal, p) = offset, normalised here. Out meta {"openOutline": [bool per
/// input], "sound": [bool per input: capped into two closed solids that together are the part,
/// `ops::cut::sound`]}; meshes: for each input the plane crosses, its piece below the plane, then
/// the piece above (moved gap mm along the normal), info {"source": i, "side": "below" | "above",
/// "stats"} plus problem edges. An input with all of it on one side returns no pieces: it stays as
/// it is. Progress and Cancel as for `shape_run`.
pub fn cut_meshes(
    bundle: Bundle,
    jobs: &RepairJobs,
    emit: &mut dyn FnMut(&ShapeProgress),
) -> Result<Vec<u8>, Text> {
    const ACTION: &str = msg!("Could not cut the part");
    let invalid = || {
        text!(
            "{failed}: the cut settings are not valid.",
            failed = Text::from(ACTION)
        )
    };
    let (plane, cap, gap) = cut_settings(&bundle.meta).ok_or_else(invalid)?;
    let job = bundle
        .meta
        .get("job")
        .and_then(Value::as_u64)
        .ok_or_else(invalid)?;
    let meshes = world_meshes(bundle, ACTION, false)?;
    let running = jobs.start(job);
    let mut control = Control::new(running.cancel_flag(), solids::reporter(job, emit));
    let mut open = Vec::with_capacity(meshes.len());
    let mut sound = vec![false; meshes.len()];
    let mut results = Vec::new();
    let mut analyses = Vec::new();
    for (i, mesh) in meshes.iter().enumerate() {
        let share = 1.0 / meshes.len() as f64;
        let mut control = control.sub(i as f64 * share, (i + 1) as f64 * share);
        let mut pieces =
            ops::cut::cut_with(mesh, &plane, cap, &mut control.sub(0.0, 0.5)).map_err(run_error)?;
        open.push(pieces.open_outline);
        // A part the plane does not cross stays as it is, so its one side (the whole part) would
        // only be measured and sent back for nothing.
        let (Some(below), Some(mut above)) = (pieces.below.take(), pieces.above.take()) else {
            continue;
        };
        if gap > 0.0 {
            ops::translate(&mut above, plane.normal.map(|v| v * gap));
        }
        let measured = analyze_all([&below, &above].into_iter(), &mut Progress::silent());
        control.check().map_err(run_error)?;
        control.progress(0.9);
        sound[i] = cap && ops::cut::sound(mesh, &pieces, &measured[0].stats, &measured[1].stats);
        analyses.extend(measured);
        for (side, piece) in [("below", below), ("above", above)] {
            let mut info = source_info(i);
            info.insert("side".into(), json!(side));
            results.push((info, piece));
        }
    }
    let mut meta = Map::new();
    meta.insert("openOutline".into(), json!(open));
    meta.insert("sound".into(), json!(sound));
    let answer = encode_measured(&meta, &results, &analyses);
    control.check().map_err(run_error)?;
    Ok(answer)
}

/// The plane, cap flag and gap of a cut request; None when any of them is missing or unusable.
fn cut_settings(meta: &Map<String, Value>) -> Option<(ops::cut::Plane, bool, f64)> {
    let normal: Vec<f64> = meta
        .get("normal")?
        .as_array()?
        .iter()
        .map(Value::as_f64)
        .collect::<Option<_>>()?;
    let &[x, y, z] = normal.as_slice() else {
        return None;
    };
    let offset = meta.get("offset")?.as_f64()?;
    let cap = meta.get("cap")?.as_bool()?;
    let gap = match meta.get("gap") {
        None | Some(Value::Null) => 0.0,
        Some(v) => v.as_f64()?,
    };
    let length = (x * x + y * y + z * z).sqrt();
    if !(length.is_finite() && length > 0.0 && offset.is_finite() && gap.is_finite() && gap >= 0.0)
    {
        return None;
    }
    // Scaling the normal to unit length scales the offset with it: the same plane.
    let plane = ops::cut::Plane {
        normal: [x / length, y / length, z / length],
        offset: offset / length,
    };
    Some((plane, cap, gap))
}

/// `analyze_meshes`: stats and problem edges for meshes that already are world space (any matrix
/// is ignored), such as a boolean's result. Per input info {"stats"} plus problem edges, with
/// empty positions and indices: the window keeps its own arrays.
pub fn analyze_meshes(bundle: Bundle) -> Result<Vec<u8>, Text> {
    for (n, m) in bundle.meshes.iter().enumerate() {
        checked_part(m, n)
            .map_err(|reason| text!("Could not measure the part: {reason}.", reason = reason))?;
    }
    let analyses = analyze_all(
        bundle.meshes.iter().map(|m| &m.mesh),
        &mut Progress::silent(),
    );
    let out: Vec<OutMesh> = analyses
        .iter()
        .map(|a| {
            let mut info = Map::new();
            info.insert("stats".into(), json!(a.stats));
            OutMesh {
                info,
                positions: &[],
                indices: &[],
                edges: Some(&a.problem_edges),
            }
        })
        .collect();
    Ok(bundle::encode(&Map::new(), &out))
}

fn source_info(i: usize) -> Map<String, Value> {
    let mut info = Map::new();
    info.insert("source".into(), json!(i));
    info
}

/// Encodes result meshes with their stats and problem edges added, like import.
fn encode_results(meta: &Map<String, Value>, results: &[(Map<String, Value>, Mesh)]) -> Vec<u8> {
    let analyses = analyze_all(results.iter().map(|(_, m)| m), &mut Progress::silent());
    encode_measured(meta, results, &analyses)
}

/// `encode_results` for meshes already measured.
fn encode_measured(
    meta: &Map<String, Value>,
    results: &[(Map<String, Value>, Mesh)],
    analyses: &[Analysis],
) -> Vec<u8> {
    let out: Vec<OutMesh> = results
        .iter()
        .zip(analyses)
        .map(|((info, mesh), analysis)| {
            let mut info = info.clone();
            info.insert("stats".into(), json!(analysis.stats));
            out_mesh(info, mesh, analysis)
        })
        .collect();
    bundle::encode(meta, &out)
}

// ---------------------------------------------------------------------------------------------
// Repair mode (src/repair/ipc.ts). The window keeps the working copy and sends it with
// every request; nothing about a repair session stays here but the cancel flags of running jobs.

/// The Tauri event a repair run reports its progress with.
pub const REPAIR_PROGRESS: &str = "repair-progress";

/// What a cancelled repair run fails with, exactly: the window takes it as a cancel, not an error.
pub const CANCELLED: &str = "cancelled";

/// Shortest time between two progress events of a run (about 30 a second); each action's start
/// is sent regardless.
const PROGRESS_INTERVAL: Duration = Duration::from_millis(33);

/// `RepairProgress` in src/repair/types.ts.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct RepairProgress {
    pub job: u64,
    /// 0-based index of the running action, and the run's action count.
    pub step: usize,
    pub steps: usize,
    /// The running action's label.
    pub label: String,
    /// The step the running action is on ("Finding intersections"), for actions that name theirs.
    pub detail: Option<String>,
    /// 0..1 over the running action alone.
    pub local: f64,
    /// 0..1 over the whole run, never decreasing.
    pub fraction: f64,
}

/// `RepairCheck` in src/repair/types.ts: what a part's damage badge needs.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RepairCheck {
    pub closed: bool,
    pub oriented: bool,
    pub holes: u64,
    pub border_edges: u64,
    pub non_manifold_edges: u64,
    pub inverted_triangles: u64,
}

/// The cancel flags of the repair runs in progress, by job number (Tauri managed state). A cancel
/// can arrive before its run starts, while a big working copy is still on its way: a job number
/// above every one started so far is then remembered as cancelled until that job starts.
#[derive(Default)]
pub struct RepairJobs {
    table: Mutex<JobTable>,
}

#[derive(Default)]
struct JobTable {
    running: HashMap<u64, Arc<Flags>>,
    /// Jobs cancelled before they started.
    early: HashSet<u64>,
    /// The highest job number started so far.
    highest: Option<u64>,
}

/// What a run can be asked.
#[derive(Default)]
struct Flags {
    /// Stop, and change nothing.
    cancel: AtomicBool,
    /// Stop, and answer with the best so far.
    finish: AtomicBool,
}

/// A registered run: its flags, unregistered when this is dropped (the run ended, however).
pub struct RunningJob<'a> {
    jobs: &'a RepairJobs,
    job: u64,
    flags: Arc<Flags>,
}

impl RepairJobs {
    fn table(&self) -> MutexGuard<'_, JobTable> {
        // The table stays valid even if a thread panicked while holding the lock.
        self.table
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// Registers the run `job`, already cancelled when its cancel came first.
    pub fn start(&self, job: u64) -> RunningJob<'_> {
        let mut table = self.table();
        table.highest = Some(table.highest.map_or(job, |h| h.max(job)));
        let early = table.early.remove(&job);
        // Early cancels of lower numbers belong to runs that never started.
        table.early.retain(|&j| j > job);
        let flags = table.running.entry(job).or_default().clone();
        if early {
            flags.cancel.store(true, Ordering::Relaxed);
        }
        RunningJob {
            jobs: self,
            job,
            flags,
        }
    }

    /// `repair_cancel`: asks the run `job` to stop. A job that already ended is ignored.
    pub fn cancel(&self, job: u64) {
        let mut table = self.table();
        if let Some(flags) = table.running.get(&job) {
            flags.cancel.store(true, Ordering::Relaxed);
        } else if table.highest.is_none_or(|h| job > h) {
            table.early.insert(job);
        }
    }

    /// `arrange_finish`: asks the search `job` to end with the best it has. Only a run that is
    /// going has any.
    pub fn finish(&self, job: u64) {
        if let Some(flags) = self.table().running.get(&job) {
            flags.finish.store(true, Ordering::Relaxed);
        }
    }

    /// True when no run is registered and no early cancel waits.
    pub fn is_idle(&self) -> bool {
        let table = self.table();
        table.running.is_empty() && table.early.is_empty()
    }
}

impl RunningJob<'_> {
    pub fn cancel_flag(&self) -> &AtomicBool {
        &self.flags.cancel
    }

    pub fn finish_flag(&self) -> &AtomicBool {
        &self.flags.finish
    }
}

impl Drop for RunningJob<'_> {
    fn drop(&mut self) {
        self.jobs.table().running.remove(&self.job);
    }
}

/// `repair_catalog`: every action with its parameters, and the built-in scripts.
pub fn repair_catalog() -> defaults::Catalog {
    defaults::catalog()
}

/// A repair_run request, checked.
struct RunRequest {
    job: u64,
    label: Text,
    /// The enabled steps as actions, each with its label.
    actions: Vec<(Action, String)>,
    with_status: bool,
    /// Compare the result's shape with the part's (`repair::shape`): for scripts and Wrap.
    check_shape: bool,
    /// Send which triangle each triangle of the result came from, for a working copy with colours.
    with_origin: bool,
    mesh: Mesh,
    selection: Vec<u32>,
}

/// Reads and checks a repair_run request: meta {job, label, actions, withStatus, checkShape,
/// withOrigin}, one mesh with `extra.selection`. Every enabled step is parsed here, so a bad one fails the run before
/// anything runs.
fn run_request(bundle: Bundle) -> Result<RunRequest, Text> {
    let damaged = || text!("Could not run the repair: the request from the window is damaged.");
    let Bundle { meta, meshes } = bundle;
    let job = meta
        .get("job")
        .and_then(Value::as_u64)
        .ok_or_else(damaged)?;
    let label = meta
        .get("label")
        .and_then(Value::as_str)
        .and_then(|l| formats::clean_name(Some(l)))
        .map_or_else(|| text!("the repair"), Text::from);
    let flag = |name: &str| match meta.get(name) {
        None | Some(Value::Null) => Ok(false),
        Some(v) => v.as_bool().ok_or_else(damaged),
    };
    let with_status = flag("withStatus")?;
    let check_shape = flag("checkShape")?;
    let with_origin = flag("withOrigin")?;
    let list = match meta.get("actions") {
        None | Some(Value::Null) => &[][..],
        Some(Value::Array(list)) => list.as_slice(),
        Some(_) => return Err(damaged()),
    };
    let mut steps: Vec<Step> = Vec::with_capacity(list.len());
    for (n, value) in list.iter().enumerate() {
        let step = Step::deserialize(value).map_err(|_| {
            let name = value.get("type").and_then(Value::as_str);
            match name.filter(|&name| ActionId::deserialize(&json!(name)).is_err()) {
                Some(name) => text!("Could not run {label}: step {number} is \"{name}\", which tricky3D does not know.", label = label, number = n + 1, name = name),
                None => text!("Could not run {label}: step {number} is damaged.", label = label, number = n + 1),
            }
        })?;
        steps.push(step);
    }
    let mut meshes = meshes.into_iter();
    let (Some(input), None) = (meshes.next(), meshes.next()) else {
        return Err(damaged());
    };
    input.mesh.check().map_err(|reason| {
        text!(
            "Could not run {label}: the working copy is damaged ({reason}).",
            label = label,
            reason = reason
        )
    })?;
    let triangles = input.mesh.triangle_count();
    let selection = match input.extra("selection") {
        None => Vec::new(),
        Some(Blob::U32(ids))
            if ids.windows(2).all(|w| w[0] < w[1])
                && ids.last().is_none_or(|&t| (t as usize) < triangles) =>
        {
            ids.clone()
        }
        Some(_) => {
            return Err(text!(
                "Could not run {label}: the selection does not fit the working copy.",
                label = label
            ));
        }
    };
    let mut actions = Vec::with_capacity(steps.len());
    for (n, step) in steps.iter().enumerate().filter(|(_, s)| s.enabled) {
        let action = scripts::parse_action(step).map_err(|reason| {
            if steps.len() == 1 {
                text!("{reason}.", reason = reason)
            } else {
                text!(
                    "{reason} (step {number} of {label}).",
                    reason = reason,
                    number = n + 1,
                    label = label
                )
            }
        })?;
        actions.push((action, defaults::label_of(step.action).to_string()));
    }
    Ok(RunRequest {
        job,
        label,
        actions,
        with_status,
        check_shape,
        with_origin,
        mesh: input.mesh,
        selection,
    })
}

/// `repair_run`: runs the request's enabled actions on its working copy (a script, one action, or
/// none for the Update button) and answers with the bundle src/repair/ipc.ts reads: meta {changed,
/// selected, reports, status, shape, warnings}; mesh 0 with the new arrays, stats and problem edges when
/// changed, empty arrays when not; `extra.selection` carried through the run (set by an action
/// when `selected`), the status highlights
/// (border, nonManifold, inverted, degenerate) when asked for, and `extra.intersecting` when an
/// action left a highlight. `emit` receives the progress events. A cancelled run fails with
/// exactly CANCELLED; the window keeps the working copy it sent.
pub fn repair_run(
    bundle: Bundle,
    jobs: &RepairJobs,
    emit: &mut dyn FnMut(&RepairProgress),
) -> Result<Vec<u8>, Text> {
    let request = run_request(bundle)?;
    let running = jobs.start(request.job);
    // Windows would slow the run down as soon as the user switches to another app.
    let full_speed = crate::power::FullSpeed::start();
    let cancel = running.cancel_flag();
    let checked = request.check_shape
        || (request.actions.iter()).any(|(a, _)| matches!(a, Action::WrapPartSurface));
    let mut checked_shape = None;
    let outcome = if request.actions.is_empty() {
        ScriptOutcome {
            mesh: request.mesh,
            changed: false,
            selection: request.selection,
            selected: false,
            reports: Vec::new(),
            highlight: None,
            origin: Origin::Same,
        }
    } else {
        let events = RefCell::new(ProgressEvents::new(request.job, &request.actions, emit));
        let last = request.actions.len();
        if checked {
            events.borrow_mut().labels.push(msg!("Check the shape"));
        }
        let outcome = repair::run_script(
            &request.actions,
            &request.mesh,
            &request.selection,
            cancel,
            |step, _| events.borrow_mut().started(step),
            |step, fraction| events.borrow_mut().progress(step, fraction),
            |step, name| events.borrow_mut().stage(step, name),
        )
        .map_err(run_error)?;
        if checked && outcome.changed && outcome.mesh.check().is_ok() {
            events.borrow_mut().started(last);
            let mut control = Control::new(cancel, |f| events.borrow_mut().progress(last, f));
            checked_shape =
                Some(shape::check(&request.mesh, &outcome.mesh, &mut control).map_err(run_error)?);
        }
        outcome
    };
    if outcome.changed {
        // A broken action must not hand the window indices it would choke on.
        outcome.mesh.check().map_err(|reason| {
            text!(
                "Could not run {label}: a repair action produced a damaged mesh ({reason}).",
                label = request.label,
                reason = reason
            )
        })?;
    }
    let detail = if request.with_status {
        let mut control = Control::new(cancel, |_| {});
        Some(status::analyze(&outcome.mesh, &mut control).map_err(run_error)?)
    } else {
        None
    };
    // The run stays registered until its answer is built, so a cancel still reaches it.
    let answer = run_response(
        &outcome,
        detail.as_ref(),
        checked_shape.as_ref(),
        request.with_origin,
        cancel,
    );
    drop(full_speed);
    drop(running);
    answer
}

/// The command's error for a run that did not finish: CANCELLED, or the action's own sentence.
fn run_error(e: RepairError) -> Text {
    match e {
        RepairError::Cancelled => CANCELLED.into(),
        RepairError::Failed(message) => message,
    }
}

/// The answer to a run, or CANCELLED when `cancel` is set while a changed working copy is measured
/// for it: on a big result that takes longer than many actions do.
fn run_response(
    outcome: &ScriptOutcome,
    detail: Option<&StatusDetail>,
    shape: Option<&Shape>,
    with_origin: bool,
    cancel: &AtomicBool,
) -> Result<Vec<u8>, Text> {
    // Every warning of the run once, in order; the reports carry them per action too.
    let mut warnings: Vec<&Text> = Vec::new();
    for w in outcome.reports.iter().flat_map(|r| &r.warnings) {
        if !warnings.contains(&w) {
            warnings.push(w);
        }
    }
    let mut meta = Map::new();
    meta.insert("changed".into(), json!(outcome.changed));
    meta.insert("selected".into(), json!(outcome.selected));
    meta.insert("reports".into(), json!(outcome.reports));
    meta.insert(
        "status".into(),
        detail.map_or(Value::Null, |d| json!(d.status)),
    );
    meta.insert("shape".into(), json!(shape));
    meta.insert("warnings".into(), json!(warnings));
    // An unchanged working copy does not go back: the window keeps its own arrays.
    let analysis = match outcome.changed {
        true => Some(analyze_unless_cancelled(&outcome.mesh, cancel).ok_or(CANCELLED)?),
        false => None,
    };
    let mut info = Map::new();
    let out = match &analysis {
        Some(a) => {
            info.insert("stats".into(), json!(a.stats));
            OutMesh {
                info,
                positions: &outcome.mesh.positions,
                indices: &outcome.mesh.indices,
                edges: Some(&a.problem_edges),
            }
        }
        None => OutMesh {
            info,
            positions: &[],
            indices: &[],
            edges: None,
        },
    };
    let mut extra: Extra = vec![("selection", BlobRef::U32(&outcome.selection))];
    if let Some(d) = detail {
        extra.push(("border", BlobRef::F32(&d.border)));
        extra.push(("nonManifold", BlobRef::F32(&d.non_manifold)));
        extra.push(("inverted", BlobRef::U32(&d.inverted)));
        extra.push(("degenerate", BlobRef::U32(&d.degenerate)));
    }
    if let Some(s) = shape {
        extra.push(("shapeCodes", BlobRef::U32(&s.codes)));
    }
    if let Some(highlight) = &outcome.highlight {
        extra.push(("intersecting", BlobRef::U32(highlight)));
    }
    // Without it the triangles are the input's, in order.
    if let Origin::Map(origin) = &outcome.origin
        && with_origin
    {
        extra.push(("origin", BlobRef::U32(origin)));
    }
    Ok(bundle::encode_with_extra(&meta, &[out], &[extra]))
}

/// Turns run_script's per-action progress into `repair-progress` events over the whole run: one
/// when each action starts, otherwise at most one per PROGRESS_INTERVAL.
struct ProgressEvents<'a> {
    job: u64,
    labels: Vec<&'a str>,
    emit: &'a mut dyn FnMut(&RepairProgress),
    last: Option<Instant>,
    sent: f64,
    /// The running action's step, and its local progress when the step started.
    detail: Option<&'static str>,
    local: f64,
}

impl<'a> ProgressEvents<'a> {
    fn new(
        job: u64,
        actions: &'a [(Action, String)],
        emit: &'a mut dyn FnMut(&RepairProgress),
    ) -> ProgressEvents<'a> {
        ProgressEvents {
            job,
            labels: actions.iter().map(|(_, label)| label.as_str()).collect(),
            emit,
            last: None,
            sent: 0.0,
            detail: None,
            local: 0.0,
        }
    }

    fn started(&mut self, step: usize) {
        self.detail = None;
        self.local = 0.0;
        self.send(step, 0.0, true);
    }

    fn progress(&mut self, step: usize, fraction: f64) {
        self.local = fraction;
        self.send(step, fraction, false);
    }

    /// A new step inside the action is sent right away, so the dialog never names an old one.
    fn stage(&mut self, step: usize, name: &'static str) {
        if self.detail != Some(name) {
            self.detail = Some(name);
            self.send(step, self.local, true);
        }
    }

    fn send(&mut self, step: usize, local: f64, always: bool) {
        let now = Instant::now();
        if !always
            && self
                .last
                .is_some_and(|t| now.duration_since(t) < PROGRESS_INTERVAL)
        {
            return;
        }
        let steps = self.labels.len();
        let Some(label) = self.labels.get(step) else {
            return;
        };
        self.last = Some(now);
        let overall = (step as f64 + local.clamp(0.0, 1.0)) / steps as f64;
        self.sent = self.sent.max(overall.clamp(0.0, 1.0));
        (self.emit)(&RepairProgress {
            job: self.job,
            step,
            steps,
            label: label.to_string(),
            detail: self.detail.map(str::to_string),
            local: local.clamp(0.0, 1.0),
            fraction: self.sent,
        });
    }
}

/// `repair_check`: whether each mesh is closed and oriented, with the counts its damage badge
/// names, in order.
pub fn repair_check(bundle: Bundle) -> Result<Vec<RepairCheck>, Text> {
    bundle
        .meshes
        .iter()
        .map(|m| {
            m.mesh.check().map_err(|reason| {
                text!(
                    "Could not check the part: its data is damaged ({reason}).",
                    reason = reason
                )
            })?;
            let s = repair::silent(|c| status::analyze(&m.mesh, c))
                .map_err(run_error)?
                .status;
            Ok(RepairCheck {
                closed: s.closed,
                oriented: s.oriented,
                holes: s.holes,
                border_edges: s.border_edges,
                non_manifold_edges: s.non_manifold_edges,
                inverted_triangles: s.inverted_triangles,
            })
        })
        .collect()
}

// ---------------------------------------------------------------------------------------------
// Part library (src/library/ipc.ts)

/// The Tauri event a Part library build reports its progress with.
pub const LIBRARY_PROGRESS: &str = "library-progress";

/// `LibraryProgress` in src/library/ipc.ts.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct LibraryProgress {
    pub job: u64,
    /// 0..1.
    pub fraction: f64,
}

/// `library_build`: meta {id, params (key → number, text, bool), job, preview}; the selected parts
/// as bundle meshes with info {name, matrix} (for the items made from them), and a picked picture
/// as a mesh without triangles, info {picture: true, width, height} and an extra f32 array "gray"
/// (0 black to 1 white, rows from the top). The answer is a bundle like import's: one mesh with
/// info {stats, world} and its problem edges; `world` is true when the mesh is in world space
/// (made from the selection) rather than standing centred at the origin. Cancel (`repair_cancel`
/// with `job`) makes it fail with CANCELLED at any point.
pub fn library_build(
    bundle: Bundle,
    jobs: &RepairJobs,
    emit: &mut dyn FnMut(&LibraryProgress),
) -> Result<Vec<u8>, Text> {
    const ACTION: &str = msg!("Could not make the part");
    let damaged = || {
        text!(
            "{failed}: the request from the window is damaged.",
            failed = Text::from(ACTION)
        )
    };
    let meta = &bundle.meta;
    let id = meta
        .get("id")
        .and_then(Value::as_str)
        .ok_or_else(damaged)?
        .to_string();
    let params = meta
        .get("params")
        .and_then(Value::as_object)
        .cloned()
        .unwrap_or_default();
    let job = meta
        .get("job")
        .and_then(Value::as_u64)
        .ok_or_else(damaged)?;
    let preview = meta
        .get("preview")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let Bundle { meta, meshes } = bundle;
    let _ = meta;
    let (pictures, parts): (Vec<InMesh>, Vec<InMesh>) = meshes
        .into_iter()
        .partition(|m| m.info.get("picture").and_then(Value::as_bool) == Some(true));
    let picture = match pictures.into_iter().next() {
        None => None,
        Some(m) => {
            let size = |key: &str| m.info.get(key).and_then(Value::as_u64).map(|v| v as usize);
            let (Some(width), Some(height), Some(Blob::F32(gray))) =
                (size("width"), size("height"), m.extra("gray"))
            else {
                return Err(damaged());
            };
            if width == 0 || height == 0 || width.checked_mul(height) != Some(gray.len()) {
                return Err(damaged());
            }
            Some(crate::library::Picture {
                width,
                height,
                gray: gray.clone(),
            })
        }
    };
    let parts = world_meshes(
        Bundle {
            meta: Map::new(),
            meshes: parts,
        },
        ACTION,
        true,
    )?;
    let sources = crate::library::Sources { parts, picture };
    let running = jobs.start(job);
    let full_speed = crate::power::FullSpeed::start();
    let cancel = running.cancel_flag();
    let mut last: Option<Instant> = None;
    let mut report = |fraction: f64| {
        let now = Instant::now();
        if last.is_some_and(|t| now.duration_since(t) < PROGRESS_INTERVAL) {
            return;
        }
        last = Some(now);
        emit(&LibraryProgress { job, fraction });
    };
    let mut control = Control::new(cancel, |f| report(0.9 * f));
    let made =
        crate::library::make(&id, &params, &sources, preview, &mut control).map_err(run_error)?;
    drop(control);
    drop(sources);
    let analysis =
        analyze_unless_cancelled(&made.mesh, cancel).ok_or_else(|| CANCELLED.to_string())?;
    let mut info = Map::new();
    info.insert("stats".into(), json!(analysis.stats));
    info.insert("world".into(), json!(made.world));
    let answer = bundle::encode(&Map::new(), &[out_mesh(info, &made.mesh, &analysis)]);
    drop(full_speed);
    drop(running);
    Ok(answer)
}

// ---------------------------------------------------------------------------------------------
// Labels (src/label/ipc.ts)

/// The Tauri event a label run reports its progress with.
pub const LABEL_PROGRESS: &str = "label-progress";

/// `LabelProgress` in src/label/ipc.ts.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct LabelProgress {
    pub job: u64,
    /// 0..1.
    pub fraction: f64,
}

/// The fonts found the first time the window asked, so a label's font id names one of them and
/// nothing else: the window cannot make tricky3D read any other file.
#[derive(Default)]
pub struct Fonts(Mutex<Option<Vec<(crate::label::FontInfo, crate::label::FontSource)>>>);

impl Fonts {
    /// The bundled font and those in `dirs`, looked through once.
    pub fn list(&self, dirs: impl FnOnce() -> Vec<PathBuf>) -> Vec<crate::label::FontInfo> {
        let mut fonts = self.0.lock().unwrap_or_else(|p| p.into_inner());
        fonts
            .get_or_insert_with(|| crate::label::font::list(&dirs()))
            .iter()
            .map(|f| f.0.clone())
            .collect()
    }

    /// The bytes and face index of the font `id`: the bundled one, or one `list` found.
    pub fn data(&self, id: &str) -> Result<(Vec<u8>, u32), Text> {
        if id == crate::label::BUNDLED_ID {
            return Ok((crate::label::font::BUNDLED.to_vec(), 0));
        }
        let source = self
            .0
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .as_ref()
            .and_then(|fonts| fonts.iter().find(|f| f.0.id == id).map(|f| f.1.clone()))
            .ok_or_else(|| {
                text!("That font is not available any more. Pick another in Font › ….")
            })?;
        Ok((crate::label::font::load(&source)?, source.index))
    }
}

/// `ShapeRequest` in src/label/ipc.ts: what a label's flat shape depends on.
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ShapeRequest {
    kind: crate::label::Kind,
    #[serde(default)]
    text: String,
    /// A list's entries: its widest sets the shape.
    #[serde(default)]
    entries: Vec<String>,
    #[serde(default = "bundled_font")]
    font: String,
    #[serde(default = "default_font_size")]
    font_size: f64,
    #[serde(default = "half")]
    threshold: f64,
}

fn bundled_font() -> String {
    crate::label::BUNDLED_ID.into()
}

fn default_font_size() -> f64 {
    48.0
}

fn half() -> f64 {
    0.5
}

/// A picture sent as a mesh without triangles, info {picture: true, width, height} and an f32
/// array "gray" (0 black to 1 white, rows from the top), as the Part library sends one.
fn picture_of(m: &InMesh) -> Option<crate::library::Picture> {
    let size = |key: &str| m.info.get(key).and_then(Value::as_u64).map(|v| v as usize);
    let (Some(width), Some(height), Some(Blob::F32(gray))) =
        (size("width"), size("height"), m.extra("gray"))
    else {
        return None;
    };
    (width > 0 && height > 0 && width.checked_mul(height) == Some(gray.len())).then(|| {
        crate::library::Picture {
            width,
            height,
            gray: gray.clone(),
        }
    })
}

/// The shape a request's label is sized by (src/label sizing_shape).
fn sizing_shape(
    request: &ShapeRequest,
    picture: Option<&crate::library::Picture>,
    fonts: &Fonts,
) -> Result<crate::label::Shape, Text> {
    crate::label::sizing_shape(
        request.kind,
        &request.text,
        &request.entries,
        &|| fonts.data(&request.font),
        request.font_size,
        picture,
        request.threshold,
    )
}

/// `label_shape`: meta {kind, text, entries, font, fontSize, threshold}, and for an Image label
/// the picture. The label's flat shape at unit height (a list's widest entry), for the window to
/// draw while it is placed.
pub fn label_shape(bundle: Bundle, fonts: &Fonts) -> Result<crate::label::ShapeReply, Text> {
    let request: ShapeRequest = serde_json::from_value(Value::Object(bundle.meta))
        .map_err(|_| text!("The label request from the window is damaged."))?;
    let picture = bundle.meshes.first().and_then(picture_of);
    sizing_shape(&request, picture.as_ref(), fonts)?.reply()
}

/// `label_fit`: meta as `label_shape`'s plus {point, normal, angle} where the label was placed;
/// the part as a bundle mesh with info {name, matrix}, then an Image label's picture if it has
/// one (without one the label is sized as a square). The label's starting height and the part's
/// thickness under the point (src/label/fit.rs).
pub fn label_fit(bundle: Bundle, fonts: &Fonts) -> Result<crate::label::fit::Fit, Text> {
    const ACTION: &str = msg!("Could not size the label");
    let damaged = || {
        text!(
            "{failed}: the request from the window is damaged.",
            failed = Text::from(ACTION)
        )
    };
    let request: ShapeRequest =
        serde_json::from_value(Value::Object(bundle.meta.clone())).map_err(|_| damaged())?;
    let vector = |key: &str| -> Option<[f64; 3]> {
        field::<[f64; 3]>(&bundle.meta, key).filter(|v| v.iter().all(|x| x.is_finite()))
    };
    let (Some(point), Some(normal)) = (vector("point"), vector("normal")) else {
        return Err(damaged());
    };
    let angle = bundle
        .meta
        .get("angle")
        .and_then(Value::as_f64)
        .unwrap_or(0.0);
    let Bundle { meta: _, meshes } = bundle;
    let (pictures, parts): (Vec<InMesh>, Vec<InMesh>) = meshes
        .into_iter()
        .partition(|m| m.info.get("picture").and_then(Value::as_bool) == Some(true));
    let picture = pictures.first().and_then(picture_of);
    let mut parts = world_meshes(
        Bundle {
            meta: Map::new(),
            meshes: parts,
        },
        ACTION,
        false,
    )?;
    if parts.len() != 1 {
        return Err(damaged());
    }
    let part = parts.remove(0);
    let aspect = match (request.kind, &picture) {
        (crate::label::Kind::Image, None) => 1.0,
        _ => sizing_shape(&request, picture.as_ref(), fonts)?.aspect,
    };
    let frame =
        crate::label::Frame::label(point, normal, angle.to_radians()).ok_or_else(damaged)?;
    Ok(crate::label::fit::fit(&part, &frame, aspect))
}

/// `label_apply`: meta {labels: [Spec as src/label/types.ts sends it], job}; the part as the
/// first bundle mesh with info {name, matrix}, then each Image label's picture with info
/// {picture: true, label: its index in labels, width, height} and "gray". The answer: meta
/// {note}, and one mesh per copy (world space) with info {name: the list entries, stats} and
/// its problem edges. Cancel (`repair_cancel` with `job`) makes it fail with CANCELLED.
pub fn label_apply(
    bundle: Bundle,
    fonts: &Fonts,
    jobs: &RepairJobs,
    emit: &mut dyn FnMut(&LabelProgress),
) -> Result<Vec<u8>, Text> {
    const ACTION: &str = msg!("Could not add the labels");
    let damaged = || {
        text!(
            "{failed}: the request from the window is damaged.",
            failed = Text::from(ACTION)
        )
    };
    let specs: Vec<crate::label::Spec> = bundle
        .meta
        .get("labels")
        .cloned()
        .and_then(|v| serde_json::from_value(v).ok())
        .ok_or_else(damaged)?;
    let job = bundle
        .meta
        .get("job")
        .and_then(Value::as_u64)
        .ok_or_else(damaged)?;
    let Bundle { meta: _, meshes } = bundle;
    let (pictures, parts): (Vec<InMesh>, Vec<InMesh>) = meshes
        .into_iter()
        .partition(|m| m.info.get("picture").and_then(Value::as_bool) == Some(true));
    let mut by_label: Vec<Option<crate::library::Picture>> = vec![None; specs.len()];
    for m in &pictures {
        let i = m
            .info
            .get("label")
            .and_then(Value::as_u64)
            .ok_or_else(damaged)? as usize;
        let slot = by_label.get_mut(i).ok_or_else(damaged)?;
        *slot = Some(picture_of(m).ok_or_else(damaged)?);
    }
    let mut parts = world_meshes(
        Bundle {
            meta: Map::new(),
            meshes: parts,
        },
        ACTION,
        true,
    )?;
    if parts.len() != 1 {
        return Err(damaged());
    }
    let part = parts.remove(0);
    let running = jobs.start(job);
    let full_speed = crate::power::FullSpeed::start();
    let cancel = running.cancel_flag();
    let mut last: Option<Instant> = None;
    let mut report = |fraction: f64| {
        let now = Instant::now();
        if last.is_some_and(|t| now.duration_since(t) < PROGRESS_INTERVAL) {
            return;
        }
        last = Some(now);
        emit(&LabelProgress { job, fraction });
    };
    // A list reads its font once per entry: keep the bytes of the fonts already read.
    let cache: RefCell<HashMap<String, (Vec<u8>, u32)>> = RefCell::new(HashMap::new());
    let font = |id: &str| -> Result<(Vec<u8>, u32), Text> {
        if let Some(hit) = cache.borrow().get(id) {
            return Ok(hit.clone());
        }
        let data = fonts.data(id)?;
        cache.borrow_mut().insert(id.to_string(), data.clone());
        Ok(data)
    };
    let sources = crate::label::Sources {
        font: &font,
        pictures: &by_label,
    };
    let mut control = Control::new(cancel, |f| report(0.9 * f));
    let applied =
        crate::label::apply(&part, &specs, &sources, &mut control).map_err(run_error)??;
    drop(control);
    let mut meshes = Vec::with_capacity(applied.copies.len());
    let mut analyses = Vec::with_capacity(applied.copies.len());
    for (_, mesh) in &applied.copies {
        analyses.push(analyze_unless_cancelled(mesh, cancel).ok_or_else(|| CANCELLED.to_string())?);
    }
    for ((name, mesh), analysis) in applied.copies.iter().zip(&analyses) {
        let mut info = Map::new();
        info.insert("name".into(), json!(name));
        info.insert("stats".into(), json!(analysis.stats));
        meshes.push(out_mesh(info, mesh, analysis));
    }
    let mut meta = Map::new();
    meta.insert("note".into(), json!(applied.note));
    let answer = bundle::encode(&meta, &meshes);
    drop(full_speed);
    drop(running);
    Ok(answer)
}

/// Rows at most a CSV file for a list label may be read up to, in bytes.
pub const MAX_CSV_BYTES: u64 = 16 << 20;

/// A list label's CSV file, read and split into rows of cells.
pub fn read_csv(path: &Path) -> Result<Vec<Vec<String>>, Text> {
    let name = display_name(path);
    let fail = |reason: Text| {
        text!(
            "Could not read \"{name}\": {reason}.",
            name = name,
            reason = reason
        )
    };
    let size = std::fs::metadata(path)
        .map_err(|e| fail(formats::read_error(&e)))?
        .len();
    if size > MAX_CSV_BYTES {
        return Err(fail(text!("the file is larger than 16 MB")));
    }
    let bytes = std::fs::read(path).map_err(|e| fail(formats::read_error(&e)))?;
    // Spreadsheets on Windows may still write the old Western code page: read those bytes as it.
    let text = match String::from_utf8(bytes) {
        Ok(text) => text,
        Err(e) => e.into_bytes().into_iter().map(char::from).collect(),
    };
    Ok(crate::label::list::parse_csv(&text))
}

// ---------------------------------------------------------------------------------------------
// Measure mode (src/measure/ipc.ts)

/// `PickReply` in src/measure/ipc.ts: the feature in the owning part's frame, the same in world
/// space, and a surface's outline (world, x, y, z, x, y, z per segment).
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct PickReply {
    pub feature: measure::Feature,
    pub world: measure::Feature,
    pub outline: Vec<f64>,
}

fn matrix_field(meta: &Map<String, Value>, key: &str) -> Option<Matrix> {
    let values: Vec<f64> = meta
        .get(key)?
        .as_array()?
        .iter()
        .map(Value::as_f64)
        .collect::<Option<_>>()?;
    Matrix::try_from(values.as_slice())
        .ok()
        .filter(|m| m.iter().all(|v| v.is_finite()))
}

fn field<T: serde::de::DeserializeOwned>(meta: &Map<String, Value>, key: &str) -> Option<T> {
    serde_json::from_value(meta.get(key)?.clone()).ok()
}

/// What a squashed-flat part (no inverse) gives the measure commands.
const FLAT: &str = msg!("The part is squashed flat, so nothing on it can be measured.");

/// `measure_pick`: what a click picks. Meta {meshKey, kind, triangle, hit: world [x, y, z], matrix:
/// the clicked part's, owner: the matrix of the part the measurement belongs to, snap, tolerance:
/// world mm, clip: world planes}; one mesh, the clicked part's own (part-local), kept in `cache`
/// under `meshKey`, or one without triangles to use the one kept (MESH_NEEDED when there is none).
pub fn measure_pick(bundle: Bundle, cache: &measure::MeasureCache) -> Result<PickReply, Text> {
    const ACTION: &str = msg!("Could not measure there");
    let damaged = || {
        text!(
            "{failed}: the request from the window is damaged.",
            failed = Text::from(ACTION)
        )
    };
    let Bundle { meta, meshes } = bundle;
    let mut meshes = meshes.into_iter();
    let (Some(input), None) = (meshes.next(), meshes.next()) else {
        return Err(damaged());
    };
    let key = meta
        .get("meshKey")
        .and_then(Value::as_u64)
        .ok_or_else(damaged)?;
    let index = if input.mesh.triangle_count() > 0 {
        input.mesh.check().map_err(|reason| {
            text!(
                "{failed}: the part is damaged ({reason}).",
                failed = Text::from(ACTION),
                reason = reason
            )
        })?;
        let index = Arc::new(measure::MeshIndex::new(input.mesh));
        cache.put(key, index.clone());
        index
    } else {
        cache.get(key).ok_or_else(|| MESH_NEEDED.to_string())?
    };
    let kind: measure::PickKind = field(&meta, "kind").ok_or_else(damaged)?;
    let snap: measure::Snap = field(&meta, "snap").ok_or_else(damaged)?;
    let triangle = meta
        .get("triangle")
        .and_then(Value::as_u64)
        .ok_or_else(damaged)? as u32;
    let hit: [f64; 3] = field(&meta, "hit").ok_or_else(damaged)?;
    let tolerance = meta
        .get("tolerance")
        .and_then(Value::as_f64)
        .filter(|t| t.is_finite() && *t >= 0.0)
        .ok_or_else(damaged)?;
    let clip: Vec<measure::ClipPlane> = field(&meta, "clip").ok_or_else(damaged)?;
    let matrix = matrix_field(&meta, "matrix").ok_or_else(damaged)?;
    let owner = matrix_field(&meta, "owner").ok_or_else(damaged)?;
    let to_local = measure::invert(&matrix).ok_or(FLAT)?;
    let to_owner = crate::mesh::multiply(&measure::invert(&owner).ok_or(FLAT)?, &matrix);
    let scale = crate::mesh::linear_determinant(&matrix)
        .abs()
        .cbrt()
        .max(1e-300);
    // A world plane n.x + c >= 0 is (A^T n).x_local + (n.t + c) >= 0 in the part's frame.
    let local_clip: Vec<measure::ClipPlane> = clip
        .iter()
        .map(|p| measure::ClipPlane {
            normal: [0, 1, 2].map(|c| (0..3).map(|r| matrix[c * 4 + r] * p.normal[r]).sum()),
            constant: (0..3).map(|r| p.normal[r] * matrix[12 + r]).sum::<f64>() + p.constant,
        })
        .collect();
    let click = measure::Click {
        triangle,
        hit: crate::mesh::transform_point(&to_local, hit),
        snap,
        tolerance: tolerance / scale,
        clip: &local_clip,
    };
    let (feature, outline) = measure::pick(&index, kind, &click)?;
    let outline = outline
        .as_chunks::<3>()
        .0
        .iter()
        .flat_map(|p| crate::mesh::transform_point(&matrix, *p))
        .collect();
    Ok(PickReply {
        world: measure::transform(&feature, &matrix)?,
        feature: measure::transform(&feature, &to_owner)?,
        outline,
    })
}

/// `measure_fit`: the 3-point circle or 4-point sphere through points (each a point feature).
pub fn measure_fit(kind: &str, points: &[measure::Feature]) -> Result<measure::Feature, Text> {
    let at: Vec<[f64; 3]> = points
        .iter()
        .map(|f| match f {
            measure::Feature::Point { p } => Ok(*p),
            _ => Err(text!("A circle or sphere is fitted to points only.")),
        })
        .collect::<Result<_, _>>()?;
    match (kind, at.as_slice()) {
        ("circle3", &[a, b, c]) => measure::circle_through([a, b, c]),
        ("sphere4", &[a, b, c, d]) => measure::sphere_through([a, b, c, d]),
        _ => Err(text!(
            "Pick three points for a circle, or four for a sphere."
        )),
    }
}

// ---------------------------------------------------------------------------------------------
// Platform statistics (src/stats/ipc.ts)

/// The Tauri event a platform statistics run reports its progress with: {job, fraction}.
pub const STATS_PROGRESS: &str = "platform-stats-progress";

/// `StatsProgress` in src/stats/ipc.ts.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct StatsProgress {
    pub job: u64,
    /// 0..1 over the whole run.
    pub fraction: f64,
}

/// `StatsReply` in src/stats/ipc.ts: a row per part in the order sent, and the Information section
/// for every part and for the selected ones.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct StatsReply {
    pub parts: Vec<stats::PartStats>,
    pub all: stats::Summary,
    pub selected: stats::Summary,
}

/// `platform_stats`: meta {"job", "platform": [x, y, z], "selected": [part index]}, one bundle mesh
/// per part with info {"name", "matrix"}. Each part is measured in its own frame and its matrix
/// applied to the numbers, as the Information panel does. Cancel (`repair_cancel` with the job)
/// stops it between and inside parts with CANCELLED.
pub fn platform_stats(
    bundle: Bundle,
    jobs: &RepairJobs,
    emit: &mut dyn FnMut(&StatsProgress),
) -> Result<StatsReply, Text> {
    const ACTION: &str = msg!("Could not work out the platform statistics");
    let damaged = || {
        text!(
            "{failed}: the request from the window is damaged.",
            failed = Text::from(ACTION)
        )
    };
    let job = bundle
        .meta
        .get("job")
        .and_then(Value::as_u64)
        .ok_or_else(damaged)?;
    let platform = bundle
        .meta
        .get("platform")
        .and_then(Value::as_array)
        .and_then(|a| a.iter().map(Value::as_f64).collect::<Option<Vec<f64>>>())
        .and_then(|v| <[f64; 3]>::try_from(v).ok())
        .filter(|p| p.iter().all(|v| v.is_finite() && *v > 0.0))
        .ok_or_else(damaged)?;
    let selected: Vec<usize> = bundle
        .meta
        .get("selected")
        .and_then(Value::as_array)
        .and_then(|a| a.iter().map(|v| v.as_u64().map(|i| i as usize)).collect())
        .ok_or_else(damaged)?;
    let mut parts = Vec::with_capacity(bundle.meshes.len());
    for (n, m) in bundle.meshes.iter().enumerate() {
        let (_, matrix) = checked_part(m, n).map_err(|reason| {
            text!(
                "{failed}: {reason}.",
                failed = Text::from(ACTION),
                reason = reason
            )
        })?;
        parts.push((matrix, &m.mesh));
    }
    let running = jobs.start(job);
    let total = parts
        .iter()
        .map(|(_, m)| m.triangle_count())
        .sum::<usize>()
        .max(1) as f64;
    let mut done = 0.0;
    let mut last = Instant::now();
    let mut rows = Vec::with_capacity(parts.len());
    for (matrix, mesh) in &parts {
        let share = mesh.triangle_count() as f64 / total;
        let start = done;
        let mut control = Control::new(running.cancel_flag(), |f| {
            if last.elapsed() >= PROGRESS_INTERVAL {
                last = Instant::now();
                emit(&StatsProgress {
                    job,
                    fraction: start + f * share,
                });
            }
        });
        let row = stats::part_stats(mesh, matrix, &mut control).map_err(run_error)?;
        drop(control);
        rows.push(row);
        done += share;
    }
    emit(&StatsProgress { job, fraction: 1.0 });
    let every: Vec<usize> = (0..rows.len()).collect();
    Ok(StatsReply {
        all: stats::summary(&rows, &every, platform),
        selected: stats::summary(&rows, &selected, platform),
        parts: rows,
    })
}

// ---------------------------------------------------------------------------------------------
// Generate shell (src/shell/ipc.ts)

/// The Tauri event a Generate shell run reports its progress with.
pub const SHELL_PROGRESS: &str = "shell-progress";

/// `ShellProgress` in src/shell/types.ts.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct ShellProgress {
    pub job: u64,
    /// 0-based index of the part being worked on, and how many there are.
    pub part: usize,
    pub parts: usize,
    /// The step it is on ("Measuring distances").
    pub stage: Option<String>,
    /// 0..1 over the whole run, never decreasing.
    pub fraction: f64,
}

/// `shell_generate`: meta {job, settings: ShellSettings}; one bundle mesh per part with info
/// {name, matrix}. Every part must be closed and oriented: when one is not, nothing is generated
/// and the answer's meta is {refused: [{source, closed, oriented, holes, borderEdges,
/// nonManifoldEdges, invertedTriangles}]} with no meshes. Otherwise meta {results: [{source, made,
/// warnings}]} per part, and a mesh per part made (world space), info {source, stats} plus problem
/// edges. Cancel (`repair_cancel` with the job) fails it with CANCELLED at any point.
pub fn shell_generate(
    bundle: Bundle,
    jobs: &RepairJobs,
    emit: &mut dyn FnMut(&ShellProgress),
) -> Result<Vec<u8>, Text> {
    const ACTION: &str = msg!("Could not generate the shell");
    let damaged = || {
        text!(
            "{failed}: the request from the window is damaged.",
            failed = Text::from(ACTION)
        )
    };
    let job = bundle
        .meta
        .get("job")
        .and_then(Value::as_u64)
        .ok_or_else(damaged)?;
    let settings: ops::shell::ShellSettings =
        field(&bundle.meta, "settings").ok_or_else(damaged)?;
    if let Some(problem) = ops::shell::settings_problem(&settings) {
        return Err(problem);
    }
    let meshes = world_meshes(bundle, ACTION, true)?;
    let running = jobs.start(job);
    let full_speed = crate::power::FullSpeed::start();
    let cancel = running.cancel_flag();
    let parts = meshes.len();
    let total = meshes
        .iter()
        .map(|m| m.triangle_count())
        .sum::<usize>()
        .max(1) as f64;
    let events = RefCell::new(ShellEvents {
        job,
        shares: meshes
            .iter()
            .map(|m| m.triangle_count() as f64 / total)
            .collect(),
        emit,
        last: None,
        sent: 0.0,
        stage: None,
        local: 0.0,
    });
    // The check takes a tenth of each part's share, the shell the rest.
    let mut refused = Vec::new();
    for (i, mesh) in meshes.iter().enumerate() {
        events.borrow_mut().stage(i, msg!("Checking the part"));
        let mut control = Control::new(cancel, |f| events.borrow_mut().progress(i, 0.1 * f));
        let s = status::analyze(mesh, &mut control)
            .map_err(run_error)?
            .status;
        if !(s.closed && s.oriented) {
            refused.push(json!({
                "source": i,
                "closed": s.closed,
                "oriented": s.oriented,
                "holes": s.holes,
                "borderEdges": s.border_edges,
                "nonManifoldEdges": s.non_manifold_edges,
                "invertedTriangles": s.inverted_triangles,
            }));
        }
    }
    if !refused.is_empty() {
        let mut meta = Map::new();
        meta.insert("refused".into(), json!(refused));
        return Ok(bundle::encode(&meta, &[]));
    }
    let mut results = Vec::with_capacity(parts);
    let mut made = Vec::new();
    for (i, mesh) in meshes.iter().enumerate() {
        let mut control = Control::new(cancel, |f| events.borrow_mut().progress(i, 0.1 + 0.9 * f))
            .with_stages(|name| events.borrow_mut().stage(i, name));
        let shell = ops::shell::generate(mesh, &settings, &mut control).map_err(run_error)?;
        drop(control);
        results.push(json!({
            "source": i,
            "made": shell.mesh.is_some(),
            "warnings": shell.warnings,
        }));
        if let Some(m) = shell.mesh {
            made.push((source_info(i), m));
        }
    }
    drop(meshes);
    let mut meta = Map::new();
    meta.insert("results".into(), json!(results));
    let answer = encode_results(&meta, &made);
    if cancel.load(Ordering::Relaxed) {
        return Err(CANCELLED.into());
    }
    drop(full_speed);
    drop(running);
    Ok(answer)
}

/// Turns a shell run's progress into `shell-progress` events over all its parts: each part's
/// share is its share of the triangles; a new step is sent at once, the rest at most once per
/// PROGRESS_INTERVAL.
struct ShellEvents<'a> {
    job: u64,
    shares: Vec<f64>,
    emit: &'a mut dyn FnMut(&ShellProgress),
    last: Option<Instant>,
    sent: f64,
    stage: Option<&'static str>,
    /// How far along the current part is.
    local: f64,
}

impl ShellEvents<'_> {
    fn progress(&mut self, part: usize, local: f64) {
        self.local = local;
        self.send(part, false);
    }

    fn stage(&mut self, part: usize, name: &'static str) {
        if self.stage != Some(name) {
            self.stage = Some(name);
            self.send(part, true);
        }
    }

    fn send(&mut self, part: usize, always: bool) {
        let now = Instant::now();
        if !always
            && self
                .last
                .is_some_and(|t| now.duration_since(t) < PROGRESS_INTERVAL)
        {
            return;
        }
        self.last = Some(now);
        let start: f64 = self.shares[..part].iter().sum();
        let fraction = start + self.shares[part] * self.local.clamp(0.0, 1.0);
        self.sent = self.sent.max(fraction.clamp(0.0, 1.0));
        (self.emit)(&ShellProgress {
            job: self.job,
            part,
            parts: self.shares.len(),
            stage: self.stage.map(str::to_string),
            fraction: self.sent,
        });
    }
}

/// `shell_estimate`: what Generate shell would take for these parts and settings.
pub fn shell_estimate(
    parts: &[ops::shell::EstimatePart],
    settings: &ops::shell::ShellSettings,
) -> ops::shell::Estimate {
    ops::shell::estimate(parts, settings)
}

/// `export_text`: writes `text` (UTF-8) to `path`, a file the user picked in a save dialog: the
/// platform statistics' Export to CSV. The grant is checked by the command.
pub fn export_text(path: &Path, text: &str) -> Result<(), Text> {
    export_bytes(path, text.as_bytes())
}

/// Writes a whole file the user picked, or leaves what was there.
pub fn export_bytes(path: &Path, bytes: &[u8]) -> Result<(), Text> {
    let file = display_name(path);
    formats::write_atomic(path, |mut w| {
        w.write_all(bytes)?;
        Ok(w)
    })
    .map_err(|e| {
        text!(
            "Could not write \"{file}\": {reason}.",
            file = file,
            reason = formats::write_error(&e)
        )
    })
}

/// `repair_shells`: the Shells tab of one working copy. Meta {rows}; mesh 0 has empty arrays and
/// `extra.shellOf`, the row of each triangle.
pub fn repair_shells(bundle: Bundle) -> Result<Vec<u8>, Text> {
    const ACTION: &str = msg!("Could not list the shells");
    let [input] = bundle.meshes.as_slice() else {
        return Err(text!(
            "{failed}: the request from the window is damaged.",
            failed = Text::from(ACTION)
        ));
    };
    input.mesh.check().map_err(|reason| {
        text!(
            "{failed}: the working copy is damaged ({reason}).",
            failed = Text::from(ACTION),
            reason = reason
        )
    })?;
    let (rows, shell_of) = shells::shell_table(&input.mesh);
    let mut meta = Map::new();
    meta.insert("rows".into(), json!(rows));
    let out = OutMesh {
        info: Map::new(),
        positions: &[],
        indices: &[],
        edges: None,
    };
    Ok(bundle::encode_with_extra(
        &meta,
        &[out],
        &[vec![("shellOf", BlobRef::U32(&shell_of))]],
    ))
}

/// `repair_open_edges`: the open edges of one working copy, for Bridge a gap to pick from. Mesh 0 has
/// empty arrays and `extra.openEdges`, two vertices per edge.
pub fn repair_open_edges(bundle: Bundle) -> Result<Vec<u8>, Text> {
    const ACTION: &str = msg!("Could not list the open edges");
    let [input] = bundle.meshes.as_slice() else {
        return Err(text!(
            "{failed}: the request from the window is damaged.",
            failed = Text::from(ACTION)
        ));
    };
    input.mesh.check().map_err(|reason| {
        text!(
            "{failed}: the working copy is damaged ({reason}).",
            failed = Text::from(ACTION),
            reason = reason
        )
    })?;
    let sides = open_sides(&input.mesh, &Edges::new(&input.mesh), &[]);
    let open: Vec<u32> = sides.iter().flat_map(|s| [s.a, s.b]).collect();
    let out = OutMesh {
        info: Map::new(),
        positions: &[],
        indices: &[],
        edges: None,
    };
    Ok(bundle::encode_with_extra(
        &Map::new(),
        &[out],
        &[vec![("openEdges", BlobRef::U32(&open))]],
    ))
}

/// The working copy Cut surfaces draws its line on, kept between `repair_cut_path` calls: the
/// window sends it once, not with every click (12 MB for 700k triangles, which took longer to send
/// than the line takes to route). One at a time, under the number the window gave that working
/// copy; the window empties it when the cutting mode ends (`repair_cut_reset`). Only a cache: the
/// cut itself goes through `repair_run` with the working copy, like every repair run.
#[derive(Default)]
pub struct CutCache(Mutex<Option<(u64, Arc<Mesh>)>>);

impl CutCache {
    fn get(&self, key: u64) -> Option<Arc<Mesh>> {
        let held = self.0.lock().unwrap_or_else(|p| p.into_inner());
        held.as_ref()
            .filter(|(k, _)| *k == key)
            .map(|(_, m)| m.clone())
    }

    fn put(&self, key: u64, mesh: Arc<Mesh>) {
        *self.0.lock().unwrap_or_else(|p| p.into_inner()) = Some((key, mesh));
    }

    /// `repair_cut_reset`: lets go of the working copy.
    pub fn clear(&self) {
        *self.0.lock().unwrap_or_else(|p| p.into_inner()) = None;
    }
}

/// What `repair_cut_path` fails with when it was sent no mesh and holds none under the key: the
/// window then sends the working copy.
pub const MESH_NEEDED: &str = "mesh needed";

/// `repair_cut_path`: the cut line Cut surfaces would cut along, for the window to draw. Meta
/// {meshKey, points, smooth, step, snap, closed}, the last five as the `cut_surface` action takes
/// them, and one mesh: the working copy, kept in `cache` under `meshKey`, or one without
/// triangles to use the working copy kept under it (MESH_NEEDED when there is none). Answers meta
/// {pieces: the point count of each piece, null for one that found no way along the surface;
/// spans: the clicked points each piece joins; anchors: where each clicked point went, [x, y, z]};
/// mesh 0 has empty arrays and `extra.path`, every piece's points (x, y, z each) one after the
/// other.
pub fn repair_cut_path(bundle: Bundle, cache: &CutCache) -> Result<Vec<u8>, Text> {
    const ACTION: &str = msg!("Could not show the cut line");
    let Bundle { meta, meshes } = bundle;
    let mut meshes = meshes.into_iter();
    let (Some(input), None) = (meshes.next(), meshes.next()) else {
        return Err(text!(
            "{failed}: the request from the window is damaged.",
            failed = Text::from(ACTION)
        ));
    };
    let key = meta.get("meshKey").and_then(Value::as_u64);
    let mesh = if input.mesh.triangle_count() > 0 {
        input.mesh.check().map_err(|reason| {
            text!(
                "{failed}: the working copy is damaged ({reason}).",
                failed = Text::from(ACTION),
                reason = reason
            )
        })?;
        let mesh = Arc::new(input.mesh);
        if let Some(key) = key {
            cache.put(key, mesh.clone());
        }
        mesh
    } else {
        key.and_then(|k| cache.get(k))
            .ok_or_else(|| MESH_NEEDED.to_string())?
    };
    let step = Step {
        action: ActionId::CutSurface,
        enabled: true,
        params: meta,
    };
    let Action::CutSurface(line) =
        scripts::parse_action(&step).map_err(|r| text!("{reason}.", reason = r))?
    else {
        return Err(text!(
            "{failed}: the request from the window is damaged.",
            failed = Text::from(ACTION)
        ));
    };
    let preview =
        repair::silent(|c| repair::surface_cut::preview(&mesh, &line, c)).map_err(run_error)?;
    let mut path: Vec<f32> = Vec::new();
    let pieces: Vec<Value> = preview
        .pieces
        .iter()
        .map(|piece| match piece {
            Some(points) => {
                path.extend(points.iter().flat_map(|p| p.map(|x| x as f32)));
                json!(points.len())
            }
            None => Value::Null,
        })
        .collect();
    let mut out = Map::new();
    out.insert("pieces".into(), json!(pieces));
    out.insert("spans".into(), json!(preview.spans));
    out.insert("anchors".into(), json!(preview.anchors));
    let mesh = OutMesh {
        info: Map::new(),
        positions: &[],
        indices: &[],
        edges: None,
    };
    Ok(bundle::encode_with_extra(
        &out,
        &[mesh],
        &[vec![("path", BlobRef::F32(&path))]],
    ))
}

/// The user's repair scripts and picker order, in the app's config folder. Never sent anywhere.
pub const SCRIPTS_FILE: &str = "repair-scripts.json";

/// `repair_scripts_load`: the scripts file in `dir`; None before anything was saved there.
pub fn load_scripts(dir: &Path) -> Result<Option<StoredScripts>, Text> {
    let text = match std::fs::read_to_string(dir.join(SCRIPTS_FILE)) {
        Ok(text) => text,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => {
            return Err(text!(
                "Could not read your repair scripts: {reason}.",
                reason = formats::read_error(&e)
            ));
        }
    };
    serde_json::from_str(&text).map(Some).map_err(|e| {
        text!("Could not read your repair scripts: {scripts_file} in the settings folder is damaged ({e}).", scripts_file = SCRIPTS_FILE, e = e)
    })
}

/// `repair_scripts_save`: writes the user's scripts to `dir` (created when missing) through a
/// temporary file renamed into place, so a crash never leaves half a file. Built-in scripts are
/// never stored.
pub fn save_scripts(dir: &Path, data: &StoredScripts) -> Result<(), Text> {
    let fail = |reason: Text| {
        text!(
            "Could not save your repair scripts: {reason}.",
            reason = reason
        )
    };
    let own = StoredScripts {
        scripts: data
            .scripts
            .iter()
            .filter(|s| !s.built_in)
            .cloned()
            .collect(),
        order: data.order.clone(),
    };
    let mut text = serde_json::to_string_pretty(&own).map_err(|e| fail(e.to_string().into()))?;
    text.push('\n');
    std::fs::create_dir_all(dir).map_err(|e| fail(formats::write_error(&e)))?;
    write_text(&dir.join(SCRIPTS_FILE), &text).map_err(|e| fail(formats::write_error(&e)))
}

fn write_text(path: &Path, text: &str) -> std::io::Result<()> {
    formats::write_atomic(path, |mut w| {
        w.write_all(text.as_bytes())?;
        Ok(w)
    })
}

/// Largest script file tricky3D reads; real ones are a few kilobytes.
const MAX_SCRIPT_FILE: u64 = 16 << 20;

/// `repair_script_import`: reads a script file picked in the open dialog, the reference tool's
/// `.repair` XML or our own JSON, told apart by the extension, or else by the first character.
pub fn import_script(path: &Path) -> Result<Imported, Text> {
    let file = display_name(path);
    let fail = |reason: Text| {
        text!(
            "Could not import \"{file}\": {reason}.",
            file = file,
            reason = reason
        )
    };
    let bytes = read_script_file(path).map_err(fail)?;
    let text = script_text(&bytes).map_err(fail)?;
    let xml = if formats::has_extension(path, "repair") {
        true
    } else if formats::has_extension(path, "json") {
        false
    } else {
        match text
            .trim_start_matches(['\u{feff}', ' ', '\t', '\r', '\n'])
            .chars()
            .next()
        {
            Some('<') => true,
            Some('{') => false,
            _ => return Err(fail(text!("it is not a repair script"))),
        }
    };
    let imported = if xml {
        scripts::import_repair_xml(&text)
    } else {
        scripts::import_json(&text)
    };
    imported.map_err(fail)
}

fn read_script_file(path: &Path) -> Result<Vec<u8>, Text> {
    let file = std::fs::File::open(path).map_err(|e| formats::read_error(&e))?;
    let mut bytes = Vec::new();
    file.take(MAX_SCRIPT_FILE + 1)
        .read_to_end(&mut bytes)
        .map_err(|e| formats::read_error(&e))?;
    if bytes.len() as u64 > MAX_SCRIPT_FILE {
        return Err(text!("it is too large to be a repair script"));
    }
    Ok(bytes)
}

/// A script file's text: UTF-8, with or without a byte order mark, or UTF-16 with one (as some
/// Windows programs write XML).
fn script_text(bytes: &[u8]) -> Result<String, Text> {
    let not_text = || text!("it is not a text file");
    let utf16 = |rest: &[u8], unit: fn([u8; 2]) -> u16| {
        let (units, tail) = rest.as_chunks::<2>();
        if !tail.is_empty() {
            return Err(not_text());
        }
        let units: Vec<u16> = units.iter().map(|&pair| unit(pair)).collect();
        String::from_utf16(&units).map_err(|_| not_text())
    };
    if let Some(rest) = bytes.strip_prefix(b"\xEF\xBB\xBF") {
        String::from_utf8(rest.to_vec()).map_err(|_| not_text())
    } else if let Some(rest) = bytes.strip_prefix(b"\xFF\xFE") {
        utf16(rest, u16::from_le_bytes)
    } else if let Some(rest) = bytes.strip_prefix(b"\xFE\xFF") {
        utf16(rest, u16::from_be_bytes)
    } else {
        String::from_utf8(bytes.to_vec()).map_err(|_| not_text())
    }
}

/// `repair_script_export`: writes `script` in our JSON format to `path`, picked in the save dialog.
pub fn export_script(path: &Path, script: &Script) -> Result<(), Text> {
    write_text(path, &scripts::export_json(script)).map_err(|e| {
        text!(
            "Could not export \"{file}\": {reason}.",
            file = display_name(path),
            reason = formats::write_error(&e)
        )
    })
}

/// The file name the export dialog suggests for the script `name`: characters file systems refuse
/// replaced by "_", cut to a safe length, never a name Windows reserves, and ".json" added.
pub fn script_file_name(name: &str) -> String {
    let cleaned: String = name
        .chars()
        .map(|c| {
            if c.is_control() || r#"<>:"/\|?*"#.contains(c) {
                '_'
            } else {
                c
            }
        })
        .collect();
    let mut stem = String::new();
    for c in cleaned.trim().chars() {
        // Bytes, not characters: file systems limit names to 255 bytes.
        if stem.len() + c.len_utf8() > 120 {
            break;
        }
        stem.push(c);
    }
    // Windows drops trailing dots and spaces from file names.
    let mut stem = stem.trim_end_matches(['.', ' ']).to_string();
    if stem.is_empty() {
        stem = "Repair script".into();
    }
    // Windows reserves device names before any extension ("con.backup" too): mark the device part.
    let upper = stem.to_ascii_uppercase();
    let device = upper.split('.').next().unwrap_or("");
    let numbered = (device.starts_with("COM") || device.starts_with("LPT"))
        && device.len() == 4
        && matches!(device.as_bytes()[3], b'1'..=b'9');
    if matches!(device, "CON" | "PRN" | "AUX" | "NUL") || numbered {
        stem.insert(device.len(), '_');
    }
    format!("{stem}.json")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::repair::SanitizeParams;

    fn actions(n: usize) -> Vec<(Action, String)> {
        (0..n)
            .map(|k| {
                (
                    Action::SanitizeDuplicateNodes(SanitizeParams { tolerance: 0.0 }),
                    format!("Action {k}"),
                )
            })
            .collect()
    }

    #[test]
    fn progress_events_are_throttled_but_every_start_is_sent() {
        let actions = actions(3);
        let mut seen = Vec::new();
        let started = Instant::now();
        {
            let mut emit = |p: &RepairProgress| seen.push(p.clone());
            let mut events = ProgressEvents::new(5, &actions, &mut emit);
            for step in 0..3 {
                events.started(step);
                for i in 0..=100_000 {
                    events.progress(step, i as f64 / 100_000.0);
                }
            }
            // Past the end, or a step that does not exist: nothing.
            events.progress(7, 0.5);
        }
        let elapsed = started.elapsed().as_secs_f64();
        let budget = 3 + (elapsed / PROGRESS_INTERVAL.as_secs_f64()).ceil() as usize + 1;
        assert!(seen.len() <= budget, "{} events in {elapsed} s", seen.len());
        assert!(seen.windows(2).all(|w| w[1].fraction >= w[0].fraction));
        for step in 0..3 {
            let first = seen.iter().find(|p| p.step == step).unwrap();
            assert_eq!(first.fraction, step as f64 / 3.0);
            assert_eq!(first.label, format!("Action {step}"));
            assert_eq!((first.job, first.steps), (5, 3));
        }
    }

    #[test]
    fn progress_never_goes_back_or_past_the_end() {
        let actions = actions(2);
        let mut seen = Vec::new();
        {
            let mut emit = |p: &RepairProgress| seen.push(p.fraction);
            let mut events = ProgressEvents::new(1, &actions, &mut emit);
            events.started(0);
            std::thread::sleep(PROGRESS_INTERVAL);
            events.progress(0, 0.8);
            std::thread::sleep(PROGRESS_INTERVAL);
            // An action that reports less than before, or more than all of it.
            events.progress(0, 0.3);
            std::thread::sleep(PROGRESS_INTERVAL);
            events.progress(0, 7.0);
            events.started(1);
            std::thread::sleep(PROGRESS_INTERVAL);
            events.progress(1, f64::INFINITY);
        }
        assert_eq!(seen, [0.0, 0.4, 0.4, 0.5, 0.5, 1.0]);
    }

    #[test]
    fn jobs_register_cancel_and_unregister() {
        let jobs = RepairJobs::default();
        {
            let run = jobs.start(1);
            assert!(!run.cancel_flag().load(Ordering::Relaxed));
            assert!(!jobs.is_idle());
            jobs.cancel(1);
            assert!(run.cancel_flag().load(Ordering::Relaxed));
        }
        assert!(jobs.is_idle());
        // A cancel for a job not started yet waits for it; one for an older job is ignored.
        jobs.cancel(3);
        jobs.cancel(1);
        {
            let run = jobs.start(3);
            assert!(run.cancel_flag().load(Ordering::Relaxed));
        }
        assert!(jobs.is_idle());
        {
            let run = jobs.start(2);
            assert!(!run.cancel_flag().load(Ordering::Relaxed));
        }
        assert!(jobs.is_idle());
    }

    #[test]
    fn script_text_reads_utf8_and_utf16() {
        assert_eq!(script_text(b"<a/>").unwrap(), "<a/>");
        assert_eq!(script_text(b"\xEF\xBB\xBF{}").unwrap(), "{}");
        assert_eq!(script_text(b"\xFF\xFE<\0a\0/\0>\0").unwrap(), "<a/>");
        assert_eq!(script_text(b"\xFE\xFF\0<\0a\0/\0>").unwrap(), "<a/>");
        assert_eq!(script_text("Ü".as_bytes()).unwrap(), "Ü");
        assert!(script_text(b"\xFF\xFE<").is_err());
        assert!(script_text(b"\xC3(").is_err());
        // An unpaired surrogate is not text.
        assert!(script_text(b"\xFF\xFE\x00\xD8").is_err());
    }

    #[test]
    fn runs_fail_with_exactly_cancelled() {
        assert_eq!(run_error(RepairError::Cancelled), "cancelled");
        assert_eq!(
            run_error(RepairError::Failed(
                "Wrap part surface ran out of memory.".into()
            )),
            "Wrap part surface ran out of memory."
        );
    }
}
