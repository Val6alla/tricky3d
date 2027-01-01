//! Grooves for a plane cut, in place of pins: a straight ridge on one cut surface and a groove for it
//! in the other, so long pieces line up and do not turn. A ridge runs in the middle of a wall, along
//! it, as far as the wall goes straight on with the least wall left on every side.

use crate::msg;
use crate::texts::Text;
use rayon::prelude::*;
use serde::Deserialize;

use super::{Fit, PinSettings, PinnedCut, WallSpot, along_walls, clip, fasten, halves_of, section};
use crate::mesh::Mesh;
use crate::ops::cut::Plane;
use crate::ops::solid::{Solid, basis, prism};
use crate::repair::exact::{P3, add, cross, dot, length, scale, sub};
use crate::repair::{Control, RepairError, RepairResult};

/// `GrooveSettings` in src/shape/types.ts, mm.
#[derive(Clone, Copy, Debug, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GrooveSettings {
    pub width: f64,
    /// How far the ridge stands out of the cut surface.
    pub height: f64,
    /// Between the ridge and the groove, on every side, at its ends and at its top.
    pub clearance: f64,
    /// The least material left round the ridge and the groove.
    pub wall: f64,
    /// The ridge on the piece above the plane instead of the one below.
    pub swap: bool,
}

/// At most so many in one part, one to a wall.
const MOST: usize = 4;
/// A ridge is at least this many times as long as wide.
const LEAST_LENGTH: f64 = 3.0;

impl GrooveSettings {
    pub fn problem(&self) -> Option<Text> {
        let within = |x: f64, lo: f64, hi: f64| x.is_finite() && (lo..=hi).contains(&x);
        let text = if !within(self.width, 0.5, 100.0) {
            msg!("Enter a groove width from 0.5 to 100 mm.")
        } else if !within(self.height, 0.5, 200.0) {
            msg!("Enter a groove height from 0.5 to 200 mm.")
        } else if !within(self.clearance, 0.0, 5.0) {
            msg!("Enter a clearance from 0 to 5 mm.")
        } else if !within(self.wall, 0.2, 100.0) {
            msg!("Enter a least wall from 0.2 to 100 mm.")
        } else {
            return None;
        };
        Some(text.into())
    }

    /// A square pin as wide and as high as the ridge: where that has no room, the ridge has none.
    fn pin(&self) -> PinSettings {
        PinSettings {
            count: Some(1),
            spacing: 1.0,
            diameter: self.width,
            length: self.height,
            clearance: self.clearance,
            square: true,
            wall: self.wall,
            swap: self.swap,
        }
    }

    /// Half the groove's width.
    fn half(&self) -> f64 {
        self.width / 2.0 + self.clearance
    }
}

/// A ridge's middle on the plane, the way it runs, and its length.
#[derive(Clone, Copy, Debug)]
pub(super) struct Ridge {
    middle: P3,
    along: P3,
    pub(super) long: f64,
}

/// A place a ridge can lie at: the spot in the wall, the way along the wall there, and how far the
/// room round a ridge goes from the spot, back and on.
struct Run {
    spot: WallSpot,
    along: P3,
    room: [f64; 2],
}

impl Run {
    fn long(&self) -> f64 {
        self.room[0] + self.room[1]
    }
}

impl Fit<'_> {
    /// How far a groove from `p` along `along` can go before a surface of the part comes nearer to it
    /// than the least wall, sideways, above or below. Walks on a piece at a time, so only the
    /// triangles beside the groove are looked at.
    fn room(&self, p: P3, along: P3, half: f64) -> f64 {
        let s = self.settings;
        let across = cross(self.axis, along);
        let (from, to) = (-s.wall, s.length + s.clearance + s.wall);
        let half = half + s.wall;
        let step = 4.0 * half + to - from;
        let Some([lo, hi]) = self.solid.tree.bounds() else {
            return 0.0;
        };
        let farthest = length(sub(hi, lo));
        let mut at = 0.0;
        while at < farthest {
            let mut boxed = [[f64::INFINITY; 3], [f64::NEG_INFINITY; 3]];
            for t in [at, at + step] {
                for side in [-half, half] {
                    for height in [from, to] {
                        let q = add(
                            add(p, scale(along, t)),
                            add(scale(across, side), scale(self.axis, height)),
                        );
                        for k in 0..3 {
                            boxed[0][k] = boxed[0][k].min(q[k]);
                            boxed[1][k] = boxed[1][k].max(q[k]);
                        }
                    }
                }
            }
            let mut met = f64::INFINITY;
            self.solid.tree.query(&boxed, |t| {
                let corners = self.solid.tris[t as usize].map(|v| {
                    let q = sub(self.solid.points[v as usize], p);
                    [dot(q, along), dot(q, across), dot(q, self.axis)]
                });
                let mut polygon = corners.to_vec();
                clip(&mut polygon, 0, 1.0, at + step);
                clip(&mut polygon, 0, -1.0, -at);
                clip(&mut polygon, 1, 1.0, half);
                clip(&mut polygon, 1, -1.0, half);
                clip(&mut polygon, 2, 1.0, to);
                clip(&mut polygon, 2, -1.0, -from);
                met = polygon.iter().fold(met, |m, q| m.min(q[0]));
            });
            if met.is_finite() {
                return met;
            }
            at += step;
        }
        farthest
    }
}

/// The groove's corners round `ridge` on the plane.
fn corners(ridge: &Ridge, axis: P3, s: &GrooveSettings) -> [P3; 4] {
    let across = cross(axis, ridge.along);
    let (l, w) = (ridge.long / 2.0 + s.clearance, s.half());
    [[-l, -w], [l, -w], [l, w], [-l, w]]
        .map(|[x, y]| add(ridge.middle, add(scale(ridge.along, x), scale(across, y))))
}

/// Where the ridges go: the longest first, then others in walls that have none yet.
fn places(
    fit: &Fit,
    plane: &Plane,
    s: &GrooveSettings,
    control: &Control,
) -> RepairResult<Vec<Ridge>> {
    let least = LEAST_LENGTH * s.width;
    let ends = 2.0 * (s.clearance + s.wall);
    let cancel = control.cancel_flag();
    let sides = section(fit, plane).0;
    let mut runs: Vec<Run> = along_walls(fit, &sides)
        .into_par_iter()
        .filter_map(|spot| {
            if cancel.load(std::sync::atomic::Ordering::Relaxed) {
                return None;
            }
            let along = cross(fit.axis, spot.inward);
            let here = Fit {
                u: along,
                v: cross(fit.axis, along),
                ..*fit
            };
            if !here.clear(spot.middle, s.wall) {
                return None;
            }
            let room = [scale(along, -1.0), along].map(|way| fit.room(spot.middle, way, s.half()));
            let run = Run { spot, along, room };
            (run.long() >= least + ends).then_some(run)
        })
        .collect();
    control.check()?;
    let mut out: Vec<Ridge> = Vec::new();
    while out.len() < MOST {
        // Of runs as long as each other the first: those along one wall differ by rounding only.
        let Some(best) = runs
            .iter()
            .reduce(|a, b| if b.long() > a.long() + 1e-6 { b } else { a })
        else {
            break;
        };
        let ridge = Ridge {
            middle: add(
                best.spot.middle,
                scale(best.along, (best.room[1] - best.room[0]) / 2.0),
            ),
            along: best.along,
            long: best.long() - ends,
        };
        let taken = corners(&ridge, fit.axis, s);
        let (wall, beside_ridge) = (best.spot.half + 1e-6, cross(fit.axis, ridge.along));
        out.push(ridge);
        runs.retain_mut(|run| {
            // In the wall the ridge lies in, beside it: a run the other way through a solid part.
            let q = sub(run.spot.middle, ridge.middle);
            if dot(q, ridge.along).abs() <= ridge.long / 2.0 && dot(q, beside_ridge).abs() <= wall {
                return false;
            }
            let across = cross(fit.axis, run.along);
            let seen = taken.map(|c| {
                let q = sub(c, run.spot.middle);
                [dot(q, run.along), dot(q, across), 0.0]
            });
            let part_of = |limits: [(usize, f64, f64); 2]| {
                let mut polygon = seen.to_vec();
                for (k, side, limit) in limits {
                    clip(&mut polygon, k, side, limit);
                }
                polygon
            };
            // The wall this run lies in has its ridge.
            let mut over = part_of([(1, 1.0, run.spot.half), (1, -1.0, run.spot.half)]);
            clip(&mut over, 0, 1.0, 1e-6);
            clip(&mut over, 0, -1.0, 1e-6);
            if !over.is_empty() {
                return false;
            }
            let half = s.half() + s.wall;
            let beside = part_of([(1, 1.0, half), (1, -1.0, half)]);
            let (lo, hi) = beside
                .iter()
                .fold((f64::INFINITY, f64::NEG_INFINITY), |m, q| {
                    (m.0.min(q[0]), m.1.max(q[0]))
                });
            if lo > 0.0 {
                run.room[1] = run.room[1].min(lo);
            } else if hi < 0.0 {
                run.room[0] = run.room[0].min(-hi);
            } else if lo <= hi {
                return false;
            }
            run.long() >= least + ends
        });
    }
    Ok(out)
}

/// Cuts a closed `part` in two along `plane` with a ridge on one piece and its groove in the other;
/// None when the plane misses it. `pins` counts the ridges: none where no wall has room for one.
pub fn cut(
    part: &Mesh,
    plane: &Plane,
    settings: &GrooveSettings,
    control: &mut Control,
) -> RepairResult<Option<PinnedCut>> {
    if let Some(problem) = settings.problem() {
        return Err(RepairError::Failed(problem));
    }
    let Some(halves) = halves_of(part, plane, control)? else {
        return Ok(None);
    };
    let solid = Solid::new(part);
    let axis = scale(plane.normal, if settings.swap { -1.0 } else { 1.0 });
    let (u, v) = basis(axis);
    let pin = settings.pin();
    let fit = Fit {
        solid: &solid,
        settings: &pin,
        u,
        v,
        axis,
    };
    control.stage(msg!("Finding room for the groove"));
    let ridges = places(&fit, plane, settings, control)?;
    control.stage(msg!("Making the groove"));
    let tools = |attempt: usize, hole: bool| -> Option<Vec<Mesh>> {
        // A little shorter each time, for other points to work out the cut with.
        let less = 0.0137 * attempt as f64 * settings.width;
        let c = if hole { settings.clearance } else { 0.0 };
        let (back, end) = if hole {
            (-0.5, settings.height + settings.clearance)
        } else {
            (-settings.wall / 2.0, settings.height)
        };
        ridges
            .iter()
            .map(|r| {
                let (l, w) = ((r.long - less) / 2.0 + c, settings.width / 2.0 + c);
                let outline = [[-l, -w], [l, -w], [l, w], [-l, w]];
                prism(&outline, r.middle, r.along, cross(axis, r.along), back, end)
            })
            .collect()
    };
    fasten(
        part,
        halves,
        settings.swap,
        ridges.len(),
        tools,
        [
            msg!("The groove could not be joined cleanly"),
            msg!("Move the plane a little or change the groove's size."),
        ],
        control,
    )
    .map(Some)
}

#[cfg(test)]
mod tests;
