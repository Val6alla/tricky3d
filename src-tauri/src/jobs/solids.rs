//! Tools that cut and build solids (src/shape/ipc.ts): the cut with pins and the free cut. One command for all of
//! them, off the UI thread, with progress and Cancel. Each part is worked on alone: one that cannot be done is left as
//! it is, and its note says why.

use std::cell::RefCell;
use std::sync::atomic::Ordering;
use std::time::Instant;

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};

use super::{
    CANCELLED, PROGRESS_INTERVAL, RepairJobs, encode_results, field, source_info, world_meshes_with,
};
use crate::bundle::{BlobRef, Bundle, OutMesh, encode_with_extra};
use crate::mesh::Mesh;
use crate::ops::base_plate::{self, BasePlateSettings};
use crate::ops::cut::Plane;
use crate::ops::free_cut::{self, FreeCutSettings};
use crate::ops::lighten;
use crate::ops::perforation::{self, PerforationSettings};
use crate::ops::pins::groove::{self, GrooveSettings};
use crate::ops::pins::{self, PinSettings};
use crate::ops::{signed_volume, translate};
use crate::repair::{Control, RepairError, RepairResult, status};

pub const SHAPE_PROGRESS: &str = "shape-progress";

/// `ShapeProgress` in src/shape/types.ts.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct ShapeProgress {
    pub job: u64,
    /// 0..1, never decreasing.
    pub fraction: f64,
}

/// `ShapeTool` in src/shape/types.ts.
#[derive(Clone, Debug, PartialEq, Deserialize)]
#[serde(tag = "type", rename_all = "kebab-case")]
enum Tool {
    /// Plane cut with pins on one piece and holes in the other. `gap` mm between the pieces.
    Pins {
        normal: [f64; 3],
        offset: f64,
        gap: f64,
        pins: PinSettings,
    },
    /// The same with a ridge and its groove.
    Groove {
        normal: [f64; 3],
        offset: f64,
        gap: f64,
        groove: GrooveSettings,
    },
    FreeCut(FreeCutSettings),
    Perforation(PerforationSettings),
    BasePlate(BasePlateSettings),
}

/// The plane of a request, its normal made unit length; None when it is not one.
fn plane_of(normal: &[f64; 3], offset: f64) -> Option<Plane> {
    let length = normal.iter().map(|x| x * x).sum::<f64>().sqrt();
    (length.is_finite() && length > 0.0 && offset.is_finite()).then(|| Plane {
        normal: normal.map(|x| x / length),
        offset: offset / length,
    })
}

/// What a tool made of one part: its pieces, each with what it is (`side`), and what to say about it.
#[derive(Default)]
struct Made {
    pieces: Vec<(&'static str, Mesh)>,
    notes: Vec<String>,
}

impl Tool {
    fn problem(&self) -> Option<String> {
        match self {
            Tool::Pins {
                normal,
                offset,
                gap,
                ..
            }
            | Tool::Groove {
                normal,
                offset,
                gap,
                ..
            } if plane_of(normal, *offset).is_none() || !gap.is_finite() || *gap < 0.0 => {
                Some("The cut plane is not valid.".into())
            }
            Tool::Pins { pins, .. } => pins.problem(),
            Tool::Groove { groove, .. } => groove.problem(),
            Tool::FreeCut(settings) => settings.problem(),
            Tool::Perforation(settings) => settings.problem(),
            Tool::BasePlate(settings) => settings.problem(),
        }
    }

    fn run(&self, part: &Mesh, control: &mut Control) -> RepairResult<Made> {
        let mut out = Made::default();
        match self {
            Tool::Pins {
                normal,
                offset,
                gap,
                pins,
            } => {
                let Some(plane) = plane_of(normal, *offset) else {
                    return Ok(out);
                };
                let Some(mut made) = pins::cut(part, &plane, pins, control)? else {
                    return Ok(out);
                };
                if made.pins == 0 {
                    out.notes.push(
                        "Cut without pins: the wall is too thin or too short for them everywhere. \
                         Try thinner or shorter pins, or a smaller least wall."
                            .into(),
                    );
                } else if made.left_out > 0 {
                    let (n, all) = (made.left_out, made.left_out + made.pins);
                    out.notes.push(format!(
                        "{n} of {all} pins {} left out, since there the wall is too thin or too short for {}.",
                        if n == 1 { "was" } else { "were" },
                        if n == 1 { "it" } else { "them" },
                    ));
                }
                translate(&mut made.above, plane.normal.map(|x| x * gap));
                out.pieces = vec![("below", made.below), ("above", made.above)];
            }
            Tool::Groove {
                normal,
                offset,
                gap,
                groove,
            } => {
                let Some(plane) = plane_of(normal, *offset) else {
                    return Ok(out);
                };
                let Some(mut made) = groove::cut(part, &plane, groove, control)? else {
                    return Ok(out);
                };
                if made.pins == 0 {
                    out.notes.push(
                        "Cut without a groove: no straight wall is thick and long enough for a ridge \
                         three times as long as wide. Try a narrower or lower one, or a smaller least wall."
                            .into(),
                    );
                }
                translate(&mut made.above, plane.normal.map(|x| x * gap));
                out.pieces = vec![("below", made.below), ("above", made.above)];
            }
            Tool::FreeCut(settings) => {
                if let Some(made) = free_cut::cut(part, settings, control)? {
                    out.pieces = vec![("below", made.outside), ("above", made.inside)];
                }
            }
            Tool::Perforation(settings) => match perforation::perforate(part, settings, control)? {
                Some(made) => out.pieces = vec![("whole", made.mesh)],
                None => out.notes.push(
                    "No hole fits. Try smaller holes, a smaller least wall or other sides.".into(),
                ),
            },
            Tool::BasePlate(settings) => {
                out.pieces = vec![("whole", base_plate::plate(part, settings, control)?)];
            }
        }
        Ok(out)
    }
}

/// Reports a job's progress to the window, at most once per PROGRESS_INTERVAL and never backwards.
pub(super) fn reporter<'a>(
    job: u64,
    emit: &'a mut dyn FnMut(&ShapeProgress),
) -> impl FnMut(f64) + 'a {
    let mut last = None::<Instant>;
    let mut fraction = 0.0f64;
    move |f| {
        let now = Instant::now();
        if last.is_some_and(|t| now.duration_since(t) < PROGRESS_INTERVAL) {
            return;
        }
        last = Some(now);
        fraction = fraction.max(f.clamp(0.0, 1.0));
        emit(&ShapeProgress { job, fraction });
    }
}

/// Why a part cannot be worked on as a solid; None when it can.
fn not_solid(part: &Mesh, control: &mut Control) -> RepairResult<Option<&'static str>> {
    let found = status::analyze(part, control)?.status;
    Ok(if !found.closed {
        Some("It is not closed. Run Extended repair on it first.")
    } else if !found.oriented || signed_volume(part) <= 0.0 {
        Some("Some of its triangles face the wrong way. Run Extended repair on it first.")
    } else {
        None
    })
}

/// `shape_run`: meta {job, tool: ShapeTool}; the parts, each with its matrix. Answers meta
/// {notes: [{source, text}]} and the pieces in world space, info {source, side, stats} with their problem edges, part
/// after part. A part with no pieces stays as it is. A base plate under all parts takes them as one, source 0. Cancel (`repair_cancel` with the job) fails it with CANCELLED.
pub fn shape_run(
    bundle: Bundle,
    jobs: &RepairJobs,
    emit: &mut dyn FnMut(&ShapeProgress),
) -> Result<Vec<u8>, String> {
    let damaged = || "Could not run the tool: the request from the window is damaged.".to_string();
    let job = bundle
        .meta
        .get("job")
        .and_then(Value::as_u64)
        .ok_or_else(damaged)?;
    let tool: Tool = field(&bundle.meta, "tool").ok_or_else(damaged)?;
    if let Some(problem) = tool.problem() {
        return Err(problem);
    }
    let running = jobs.start(job);
    let full_speed = crate::power::FullSpeed::start();
    let cancel = running.cancel_flag();
    let mut parts = world_meshes_with(bundle, "Could not run the tool", crate::mesh::join_moved)?;
    if matches!(&tool, Tool::BasePlate(s) if s.common) {
        parts = vec![crate::ops::concat(&parts.iter().collect::<Vec<_>>())?];
    }
    let mut control = Control::new(cancel, reporter(job, emit));
    let mut results = Vec::new();
    let mut notes = Vec::new();
    let share = 1.0 / parts.len().max(1) as f64;
    for (i, part) in parts.iter().enumerate() {
        let mut one = control.sub(i as f64 * share, (i + 1) as f64 * share);
        let solid = not_solid(part, &mut one.sub(0.0, 0.05));
        let made = match solid {
            Ok(Some(why)) => Err(RepairError::Failed(why.into())),
            Ok(None) => tool.run(part, &mut one.sub(0.05, 1.0)),
            Err(err) => Err(err),
        };
        match made {
            Ok(made) => {
                notes.extend(
                    made.notes
                        .into_iter()
                        .map(|text| json!({"source": i, "text": text})),
                );
                for (side, piece) in made.pieces {
                    let mut info = source_info(i);
                    info.insert("side".into(), json!(side));
                    results.push((info, piece));
                }
            }
            Err(RepairError::Failed(why)) => notes.push(json!({"source": i, "text": why})),
            Err(RepairError::Cancelled) => return Err(CANCELLED.into()),
        }
    }
    drop(control);
    let mut meta = Map::new();
    meta.insert("notes".into(), json!(notes));
    let answer = encode_results(&meta, &results);
    if cancel.load(Ordering::Relaxed) {
        return Err(CANCELLED.into());
    }
    drop(full_speed);
    drop(running);
    Ok(answer)
}

/// `lighten`: meta {job, target}; one mesh. Answers one mesh with at most `target` triangles to draw the part with, and
/// `extra.origin`, the triangle of the part each of its triangles comes from. Cancel as for `shape_run`.
pub fn lighten(
    bundle: Bundle,
    jobs: &RepairJobs,
    emit: &mut dyn FnMut(&ShapeProgress),
) -> Result<Vec<u8>, String> {
    let damaged =
        || "Could not make the lighter copy: the request from the window is damaged.".to_string();
    let job = bundle
        .meta
        .get("job")
        .and_then(Value::as_u64)
        .ok_or_else(damaged)?;
    let target = bundle
        .meta
        .get("target")
        .and_then(Value::as_u64)
        .ok_or_else(damaged)?;
    let part = bundle.meshes.into_iter().next().ok_or_else(damaged)?.mesh;
    part.check()?;
    let running = jobs.start(job);
    let events = RefCell::new((emit, None::<Instant>));
    let mut control = Control::new(running.cancel_flag(), |fraction| {
        let (emit, last) = &mut *events.borrow_mut();
        let now = Instant::now();
        if last.is_none_or(|t| now.duration_since(t) >= PROGRESS_INTERVAL) {
            *last = Some(now);
            emit(&ShapeProgress { job, fraction });
        }
    });
    let light =
        lighten::lighten(&part, target as usize, &mut control).map_err(|err| match err {
            RepairError::Cancelled => CANCELLED.to_string(),
            RepairError::Failed(why) => why,
        })?;
    let mesh = OutMesh {
        info: Map::new(),
        positions: &light.mesh.positions,
        indices: &light.mesh.indices,
        edges: None,
    };
    Ok(encode_with_extra(
        &Map::new(),
        &[mesh],
        &[vec![("origin", BlobRef::U32(&light.origin))]],
    ))
}
