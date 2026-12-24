//! Plane cut with pins (Modify › Cut): the part cut in two, pins standing on one cut surface and a
//! matching hole in the other for each, so the printed pieces go back together in one way only.
//!
//! A pin only goes where the part has material all round it: neither the pin with its root nor the
//! hole comes nearer to any surface of the part, a cavity's included, than the least wall asked for
//! (`Fit::clear`, exact, since pin and hole are prisms). Where none fits, it is left out and the
//! result says so.

use serde::Deserialize;

use super::cut::{Plane, cut as plane_cut};
use super::solid::{Keep, Solid, basis, prism, round, try_cut};
use crate::mesh::Mesh;
use crate::repair::exact::{P3, add, dot, length, scale, sub};
use crate::repair::{Control, RepairError, RepairResult};

/// `PinSettings` in src/shape/types.ts, mm.
#[derive(Clone, Copy, Debug, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PinSettings {
    /// So many pins per part; None spreads them `spacing` apart.
    pub count: Option<usize>,
    pub spacing: f64,
    /// Across the pin: between opposite corners of its 48-sided outline, or the side of a square.
    pub diameter: f64,
    /// How far a pin stands out of the cut surface.
    pub length: f64,
    /// Between the pin and the hole, on every side and at its end.
    pub clearance: f64,
    pub square: bool,
    /// The least material left round pins and holes.
    pub wall: f64,
    /// Pins on the piece above the plane instead of the one below.
    pub swap: bool,
}

const MOST_PINS: usize = 200;

impl PinSettings {
    pub fn problem(&self) -> Option<String> {
        let within = |x: f64, lo: f64, hi: f64| x.is_finite() && (lo..=hi).contains(&x);
        let text = if self.count.is_some_and(|n| !(1..=MOST_PINS).contains(&n)) {
            format!("Enter from 1 to {MOST_PINS} pins.")
        } else if self.count.is_none() && !within(self.spacing, 1.0, 10_000.0) {
            "Enter a pin spacing from 1 to 10000 mm.".into()
        } else if !within(self.diameter, 0.5, 100.0) {
            "Enter a pin diameter from 0.5 to 100 mm.".into()
        } else if !within(self.length, 0.5, 200.0) {
            "Enter a pin length from 0.5 to 200 mm.".into()
        } else if !within(self.clearance, 0.0, 5.0) {
            "Enter a clearance from 0 to 5 mm.".into()
        } else if !within(self.wall, 0.2, 100.0) {
            "Enter a least wall from 0.2 to 100 mm.".into()
        } else {
            return None;
        };
        Some(text)
    }

    /// The pin's outline, or with `hole` its hole's: every side `clearance` further out.
    fn outline(&self, hole: bool, turn: f64) -> Vec<[f64; 2]> {
        let c = if hole { self.clearance } else { 0.0 };
        if self.square {
            let h = self.diameter / 2.0 + c;
            return vec![[-h, -h], [h, -h], [h, h], [-h, h]];
        }
        let half_step = std::f64::consts::PI / super::hollow::SEGMENTS as f64;
        round(self.diameter / 2.0 + c / half_step.cos(), turn)
    }

    /// Half the hole's width, corners included.
    fn reach(&self) -> f64 {
        self.outline(true, 0.0)
            .iter()
            .map(|p| p[0].hypot(p[1]))
            .fold(0.0, f64::max)
    }
}

/// A part cut with pins.
#[derive(Debug)]
pub struct PinnedCut {
    pub below: Mesh,
    pub above: Mesh,
    pub pins: usize,
    /// Pins asked for that did not fit.
    pub left_out: usize,
}

/// Where pins may stand on one cut.
struct Fit<'a> {
    solid: &'a Solid,
    settings: &'a PinSettings,
    /// The plane's axes, and the way the pins point.
    u: P3,
    v: P3,
    axis: P3,
}

impl Fit<'_> {
    /// True when the part is solid within `wall` mm of a pin at `p` (on the plane) and of its hole.
    fn clear(&self, p: P3, wall: f64) -> bool {
        let s = self.settings;
        let (from, to) = (-wall, s.length + s.clearance + wall);
        let r = self.settings.reach() + wall;
        let ends = [from, to].map(|t| add(p, scale(self.axis, t)));
        let spread = [0, 1, 2].map(|k| r * (self.u[k].abs() + self.v[k].abs()));
        let boxed = [
            [0, 1, 2].map(|k| ends[0][k].min(ends[1][k]) - spread[k]),
            [0, 1, 2].map(|k| ends[0][k].max(ends[1][k]) + spread[k]),
        ];
        let half = s.diameter / 2.0 + s.clearance + wall;
        let mut met = false;
        self.solid.tree.query(&boxed, |t| {
            if met {
                return;
            }
            let corners = self.solid.tris[t as usize].map(|v| {
                let q = sub(self.solid.points[v as usize], p);
                [dot(q, self.u), dot(q, self.v), dot(q, self.axis)]
            });
            let mut polygon = corners.to_vec();
            clip(&mut polygon, 2, 1.0, to);
            clip(&mut polygon, 2, -1.0, -from);
            if s.square {
                for k in 0..2 {
                    clip(&mut polygon, k, 1.0, half);
                    clip(&mut polygon, k, -1.0, half);
                }
                met = !polygon.is_empty();
            } else {
                met = !polygon.is_empty() && distance_from_axis(&polygon) < r;
            }
        });
        !met && self.solid.inside(p)
    }
}

/// Cuts off what lies past `side · p[k] = limit`.
fn clip(polygon: &mut Vec<P3>, k: usize, side: f64, limit: f64) {
    let from = std::mem::take(polygon);
    for (i, &a) in from.iter().enumerate() {
        let b = from[(i + 1) % from.len()];
        let (da, db) = (limit - side * a[k], limit - side * b[k]);
        if da >= 0.0 {
            polygon.push(a);
        }
        if (da > 0.0 && db < 0.0) || (da < 0.0 && db > 0.0) {
            polygon.push(add(a, scale(sub(b, a), da / (da - db))));
        }
    }
}

/// The distance of a flat convex polygon from the third axis, seen along it.
fn distance_from_axis(polygon: &[P3]) -> f64 {
    let n = polygon.len();
    let turn = |i: usize| {
        let (a, b) = (polygon[i], polygon[(i + 1) % n]);
        a[0] * b[1] - a[1] * b[0]
    };
    let area: f64 = (0..n).map(turn).sum();
    if area.abs() > 1e-12 && (0..n).all(|i| turn(i) * area > 0.0) {
        return 0.0;
    }
    (0..n)
        .map(|i| {
            let (a, b) = (polygon[i], polygon[(i + 1) % n]);
            let d = [b[0] - a[0], b[1] - a[1]];
            let l = d[0] * d[0] + d[1] * d[1];
            let t = if l > 0.0 {
                (-(a[0] * d[0] + a[1] * d[1]) / l).clamp(0.0, 1.0)
            } else {
                0.0
            };
            (a[0] + t * d[0]).hypot(a[1] + t * d[1])
        })
        .fold(f64::INFINITY, f64::min)
}

/// Spots tried along the longer side of the section when a count is asked for.
const SPOTS: f64 = 64.0;

/// Where the pins go (points on the plane), and how many had no room.
fn places(fit: &Fit, plane: &Plane, control: &Control) -> RepairResult<(Vec<P3>, usize)> {
    let s = fit.settings;
    let base = scale(plane.normal, plane.offset);
    // The section's box in the plane.
    let (mut lo, mut hi) = ([f64::INFINITY; 2], [f64::NEG_INFINITY; 2]);
    for t in &fit.solid.tris {
        let corners = t.map(|v| fit.solid.points[v as usize]);
        let d = corners.map(|c| dot(c, plane.normal) - plane.offset);
        for i in 0..3 {
            let j = (i + 1) % 3;
            if (d[i] < 0.0) != (d[j] < 0.0) {
                let q = add(
                    corners[i],
                    scale(sub(corners[j], corners[i]), d[i] / (d[i] - d[j])),
                );
                for (k, axis) in [fit.u, fit.v].iter().enumerate() {
                    lo[k] = lo[k].min(dot(q, *axis));
                    hi[k] = hi[k].max(dot(q, *axis));
                }
            }
        }
    }
    if lo[0] > hi[0] {
        return Ok((Vec::new(), 0));
    }
    let size = [hi[0] - lo[0], hi[1] - lo[1]];
    let at = |x: f64, y: f64| add(base, add(scale(fit.u, x), scale(fit.v, y)));
    // Points `step` apart, centred on the box.
    let row = |k: usize, step: f64| -> Vec<f64> {
        let n = (size[k] / step).floor();
        let first = (lo[k] + hi[k] - n * step) / 2.0;
        (0..=n as usize).map(|i| first + i as f64 * step).collect()
    };
    let grid = |step: f64| -> Vec<P3> {
        let ys = row(1, step);
        row(0, step)
            .into_iter()
            .flat_map(|x| ys.iter().map(move |&y| (x, y)))
            .map(|(x, y)| at(x, y))
            .collect()
    };
    let apart = 2.0 * s.reach() + s.wall;
    let Some(count) = s.count else {
        let step = s.spacing.max(apart);
        if (size[0] / step + 1.0) * (size[1] / step + 1.0) > 40_000.0 {
            return Err(RepairError::Failed(
                "The spacing makes too many pins for this part. Enter a wider one.".into(),
            ));
        }
        let spots = grid(step);
        let mut good = Vec::new();
        let mut left_out = 0;
        for p in spots {
            control.check()?;
            if fit.clear(p, s.wall) {
                good.push(p);
            } else if fit.solid.inside(p) {
                left_out += 1;
            }
        }
        if good.len() > MOST_PINS {
            return Err(RepairError::Failed(format!(
                "The spacing makes {} pins in one part, more than {MOST_PINS}. Enter a wider one.",
                good.len()
            )));
        }
        return Ok((good, left_out));
    };
    let step = (size[0].max(size[1]) / SPOTS).max(0.05);
    let mut spots = Vec::new();
    for p in grid(step) {
        control.check()?;
        if fit.clear(p, s.wall) {
            spots.push(p);
        }
    }
    // Well inside the part where there is room for all, up to the least wall where there is not.
    let roomy: Vec<P3> = spots
        .iter()
        .copied()
        .filter(|&p| fit.clear(p, s.wall.max(s.diameter / 2.0)))
        .collect();
    let mut best = spread(&roomy, count, apart);
    if best.len() < count {
        let all = spread(&spots, count, apart);
        if all.len() > best.len() {
            best = all;
        }
    }
    let left_out = count - best.len();
    Ok((best, left_out))
}

/// Up to `count` of the spots, as far from each other as they get, never nearer than `apart`.
fn spread(spots: &[P3], count: usize, apart: f64) -> Vec<P3> {
    if spots.is_empty() {
        return Vec::new();
    }
    let n = spots.len() as f64;
    let middle = spots
        .iter()
        .fold([0.0; 3], |m, &p| add(m, scale(p, 1.0 / n)));
    let far = |p: P3, q: P3| length(sub(p, q));
    let by = |f: &dyn Fn(P3) -> f64| {
        spots
            .iter()
            .copied()
            .max_by(|&a, &b| f(a).total_cmp(&f(b)))
            .unwrap_or(spots[0])
    };
    if count == 1 {
        return vec![by(&|p| -far(p, middle))];
    }
    let mut out = vec![by(&|p| far(p, middle))];
    while out.len() < count {
        let room = |p: P3| out.iter().map(|&q| far(p, q)).fold(f64::INFINITY, f64::min);
        let next = by(&room);
        if room(next) < apart {
            break;
        }
        out.push(next);
    }
    out
}

/// Cuts a closed `part` in two along `plane` and pins the pieces; None when the plane misses it.
pub fn cut(
    part: &Mesh,
    plane: &Plane,
    settings: &PinSettings,
    control: &mut Control,
) -> RepairResult<Option<PinnedCut>> {
    if let Some(problem) = settings.problem() {
        return Err(RepairError::Failed(problem));
    }
    control.stage("Cutting the part");
    let halves = plane_cut(part, plane, true);
    let (Some(below), Some(above)) = (halves.below, halves.above) else {
        return Ok(None);
    };
    control.progress(0.1);
    control.check()?;
    let solid = Solid::new(part);
    let axis = scale(plane.normal, if settings.swap { -1.0 } else { 1.0 });
    let (u, v) = basis(axis);
    let fit = Fit {
        solid: &solid,
        settings,
        u,
        v,
        axis,
    };
    control.stage("Finding room for the pins");
    let (spots, left_out) = places(&fit, plane, control)?;
    let mut out = PinnedCut {
        below,
        above,
        pins: 0,
        left_out,
    };
    if spots.is_empty() {
        return Ok(Some(out));
    }
    control.progress(0.3);
    control.stage("Making the pins");
    let (pinned, holed) = if settings.swap {
        (&out.above, &out.below)
    } else {
        (&out.below, &out.above)
    };
    let solids = [Solid::new(pinned), Solid::new(holed)];
    let mut last = String::new();
    for attempt in 0..3 {
        let from = 0.3 + 0.23 * attempt as f64;
        // Pins and holes turn together, or their flat sides would not face each other.
        let turn = attempt as f64 * 0.0484;
        let tools = |hole: bool| -> Option<Vec<Mesh>> {
            let outline = settings.outline(hole, turn);
            let (back, end) = if hole {
                (-0.5, settings.length + settings.clearance)
            } else {
                (-settings.wall / 2.0, settings.length)
            };
            spots
                .iter()
                .map(|&p| prism(&outline, p, u, v, back, end))
                .collect()
        };
        let (Some(pins), Some(holes)) = (tools(false), tools(true)) else {
            break;
        };
        let one = try_cut(
            pinned,
            &solids[0],
            &pins,
            Keep::Union,
            true,
            &mut control.sub(from, from + 0.11),
        )?;
        let two = try_cut(
            holed,
            &solids[1],
            &holes,
            Keep::Difference,
            true,
            &mut control.sub(from + 0.11, from + 0.23),
        )?;
        match (one, two) {
            (Ok(one), Ok(two)) => {
                (out.below, out.above) = if settings.swap {
                    (two, one)
                } else {
                    (one, two)
                };
                out.pins = spots.len();
                control.progress(1.0);
                return Ok(Some(out));
            }
            (Err(why), _) | (_, Err(why)) => last = why,
        }
    }
    Err(RepairError::Failed(format!(
        "The pins could not be joined cleanly (the result was {last}). Move the plane a little or \
         change the pins' size."
    )))
}

#[cfg(test)]
mod tests;
