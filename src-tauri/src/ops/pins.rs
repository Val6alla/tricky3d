//! Plane cut with pins (Modify › Cut): the part cut in two, pins standing on one cut surface and a
//! matching hole in the other for each, so the printed pieces go back together in one way only.
//!
//! A pin only goes where the part has material all round it: neither the pin with its root nor the
//! hole comes nearer to any surface of the part, a cavity's included, than the least wall asked for
//! (`Fit::clear`, exact, since pin and hole are prisms). Where none fits, it is left out and the
//! result says so. `groove` has a ridge and a groove instead.

use crate::texts::Text;
use crate::{msg, text};
use std::sync::atomic::Ordering;

use rayon::prelude::*;
use serde::Deserialize;

use super::cut::{Plane, cut_with};
use super::perforation::walls_on;
use super::solid::{Keep, Solid, basis, box_round, prism, refusal, round, try_cut};
use crate::mesh::Mesh;
use crate::repair::exact::{P3, add, cross, dot, length, scale, sub};
use crate::repair::{Control, RepairError, RepairResult};

pub mod groove;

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
    pub fn problem(&self) -> Option<Text> {
        let within = |x: f64, lo: f64, hi: f64| x.is_finite() && (lo..=hi).contains(&x);
        let text = if self.count.is_some_and(|n| !(1..=MOST_PINS).contains(&n)) {
            text!("Enter from 1 to {most_pins} pins.", most_pins = MOST_PINS)
        } else if self.count.is_none() && !within(self.spacing, 1.0, 10_000.0) {
            text!("Enter a pin spacing from 1 to 10000 mm.")
        } else if !within(self.diameter, 0.5, 100.0) {
            text!("Enter a pin diameter from 0.5 to 100 mm.")
        } else if !within(self.length, 0.5, 200.0) {
            text!("Enter a pin length from 0.5 to 200 mm.")
        } else if !within(self.clearance, 0.0, 5.0) {
            text!("Enter a clearance from 0 to 5 mm.")
        } else if !within(self.wall, 0.2, 100.0) {
            text!("Enter a least wall from 0.2 to 100 mm.")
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
    /// Or ridges.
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

/// A piece of the section's outline, and the way across it into the material.
struct Side {
    ends: [P3; 2],
    inward: P3,
}

/// Spots tried along the longer side of the section when a count is asked for, and along its outline.
const SPOTS: f64 = 64.0;
const WALL_SPOTS: f64 = 1000.0;
/// Heights along a pin and its hole at which the wall round them is measured.
const LEVELS: usize = 5;

/// A spot in the middle of a wall.
#[derive(Clone, Copy)]
struct WallSpot {
    middle: P3,
    /// Across the wall, and how far it goes that way from the middle.
    inward: P3,
    half: f64,
}

/// Points evenly along the outline, moved to the middle of the wall there, so that a wall wide enough
/// for a pin has a spot however large the part is.
fn along_walls(fit: &Fit, sides: &[Side]) -> Vec<WallSpot> {
    let long = |s: &Side| length(sub(s.ends[1], s.ends[0]));
    let step = (sides.iter().map(long).sum::<f64>() / WALL_SPOTS).max(0.05);
    let mut from: Vec<(P3, P3)> = Vec::new();
    let mut next = step / 2.0;
    for s in sides {
        let long = long(s);
        while next < long {
            let along = scale(sub(s.ends[1], s.ends[0]), next / long);
            from.push((add(s.ends[0], along), s.inward));
            next += step;
        }
        next -= long;
    }
    from.par_iter()
        .filter_map(|&(p, inward)| wall_middle(fit, p, inward))
        .collect()
}

/// The middle of the material across the outline at `p`, as far as it goes straight on along the
/// whole pin and hole: a wall that leans has less room than its section shows.
fn wall_middle(fit: &Fit, p: P3, inward: P3) -> Option<WallSpot> {
    let [lo, hi] = fit.solid.tree.bounds()?;
    let across = length(sub(hi, lo)) + 1.0;
    // The walls on the line across the outline `height` mm along the pins, as distances from it.
    let walls = |height: f64| -> Option<Vec<(f64, f64)>> {
        let middle = add(p, scale(fit.axis, height));
        let from = sub(middle, scale(inward, across));
        let found = walls_on(fit.solid, from, scale(inward, 2.0 * across))?;
        let mm = |s: f64| (2.0 * s - 1.0) * across;
        Some(found.into_iter().map(|w| (mm(w.0), mm(w.1))).collect())
    };
    let mut room = walls(0.0)?
        .into_iter()
        .min_by(|a, b| a.0.abs().total_cmp(&b.0.abs()))?;
    let s = fit.settings;
    let (from, to) = (-s.wall, s.length + s.clearance + s.wall);
    for k in 0..LEVELS {
        let height = from + (to - from) * k as f64 / (LEVELS - 1) as f64;
        room = walls(height)?
            .into_iter()
            .map(|w| (w.0.max(room.0), w.1.min(room.1)))
            .max_by(|a, b| (a.1 - a.0).total_cmp(&(b.1 - b.0)))?;
    }
    (room.0 < room.1).then(|| WallSpot {
        middle: add(p, scale(inward, (room.0 + room.1) / 2.0)),
        inward,
        half: (room.1 - room.0) / 2.0,
    })
}

/// The section's outline, and its box in the plane.
fn section(fit: &Fit, plane: &Plane) -> (Vec<Side>, [f64; 2], [f64; 2]) {
    let mut sides: Vec<Side> = Vec::new();
    let (mut lo, mut hi) = ([f64::INFINITY; 2], [f64::NEG_INFINITY; 2]);
    for t in &fit.solid.tris {
        let corners = t.map(|v| fit.solid.points[v as usize]);
        let d = corners.map(|c| dot(c, plane.normal) - plane.offset);
        let mut ends = [[0.0; 3]; 2];
        let mut met = 0;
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
                ends[met] = q;
                met += 1;
            }
        }
        if met == 2 {
            let out = cross(sub(corners[1], corners[0]), sub(corners[2], corners[0]));
            let inward = sub(scale(plane.normal, dot(out, plane.normal)), out);
            let long = length(inward);
            if long > 0.0 {
                sides.push(Side {
                    ends,
                    inward: scale(inward, 1.0 / long),
                });
            }
        }
    }
    (sides, lo, hi)
}

/// Where the pins go (points on the plane), and how many had no room.
fn places(fit: &Fit, plane: &Plane, control: &Control) -> RepairResult<(Vec<P3>, usize)> {
    let s = fit.settings;
    let base = scale(plane.normal, plane.offset);
    let (sides, lo, hi) = section(fit, plane);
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
    // The spots with room for a pin, and those without.
    let cancel = control.cancel_flag();
    let sorted = |spots: Vec<P3>, wall: f64| -> RepairResult<(Vec<P3>, Vec<P3>)> {
        let (good, bad) = spots
            .into_par_iter()
            .partition(|&p| !cancel.load(Ordering::Relaxed) && fit.clear(p, wall));
        control.check()?;
        Ok((good, bad))
    };
    let in_walls = || -> Vec<P3> {
        let spots = along_walls(fit, &sides);
        spots.into_iter().map(|w| w.middle).collect()
    };
    let apart = 2.0 * s.reach() + s.wall;
    let Some(count) = s.count else {
        let step = s.spacing.max(apart);
        if (size[0] / step + 1.0) * (size[1] / step + 1.0) > 40_000.0 {
            return Err(RepairError::Failed(text!(
                "The spacing makes too many pins for this part. Enter a wider one."
            )));
        }
        let (mut good, bad) = sorted(grid(step), s.wall)?;
        // Then along the walls, where the grid put none.
        let free = |good: &[P3], p: P3| good.iter().all(|&q| length(sub(p, q)) >= step);
        for p in sorted(in_walls(), s.wall)?.0 {
            if free(&good, p) {
                good.push(p);
            }
        }
        if good.len() > MOST_PINS {
            return Err(RepairError::Failed(text!(
                "The spacing makes {n} pins in one part, more than {most}. Enter a wider one.",
                n = good.len(),
                most = MOST_PINS
            )));
        }
        let left_out = bad
            .into_iter()
            .filter(|&p| free(&good, p) && fit.solid.inside(p))
            .count();
        return Ok((good, left_out));
    };
    let step = (size[0].max(size[1]) / SPOTS).max(0.05);
    let mut spots = grid(step);
    spots.extend(in_walls());
    let spots = sorted(spots, s.wall)?.0;
    // Well inside the part where there is room for all, up to the least wall where there is not.
    let roomy = sorted(spots.clone(), s.wall.max(s.diameter / 2.0))?.0;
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
    let Some(halves) = halves_of(part, plane, control)? else {
        return Ok(None);
    };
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
    control.stage(msg!("Finding room for the pins"));
    let (spots, left_out) = places(&fit, plane, control)?;
    control.stage(msg!("Making the pins"));
    // Pins and holes turn together, or their flat sides would not face each other.
    let tools = |attempt: usize, hole: bool| -> Option<Vec<Mesh>> {
        let outline = settings.outline(hole, attempt as f64 * 0.0484);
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
    let made = fasten(
        part,
        halves,
        settings.swap,
        spots.len(),
        tools,
        [
            msg!("The pins could not be joined cleanly"),
            msg!("Move the plane a little or change the pins' size."),
        ],
        control,
    )?;
    Ok(Some(PinnedCut { left_out, ..made }))
}

/// Both pieces of the plain cut, closed; None when the plane misses the part.
fn halves_of(
    part: &Mesh,
    plane: &Plane,
    control: &mut Control,
) -> RepairResult<Option<(Mesh, Mesh)>> {
    control.stage(msg!("Cutting the part"));
    let halves = cut_with(part, plane, true, &mut control.sub(0.0, 0.1))?;
    Ok(halves.below.zip(halves.above))
}

/// Joins `count` pins to one of the `halves` of `part` and cuts their holes in the other: the solids
/// `tools(attempt, hole)` makes, a little different each attempt. `words`: what to say when no
/// attempt works, and what to do then.
fn fasten(
    part: &Mesh,
    (below, above): (Mesh, Mesh),
    swap: bool,
    count: usize,
    tools: impl Fn(usize, bool) -> Option<Vec<Mesh>>,
    [refused, advice]: [&'static str; 2],
    control: &mut Control,
) -> RepairResult<PinnedCut> {
    let mut out = PinnedCut {
        below,
        above,
        pins: 0,
        left_out: 0,
    };
    if count == 0 {
        return Ok(out);
    }
    control.progress(0.3);
    let (pinned, holed) = if swap {
        (&out.above, &out.below)
    } else {
        (&out.below, &out.above)
    };
    let solids = [Solid::new(pinned), Solid::new(holed)];
    let mut last = Text::default();
    let mut around = crate::repair::bvh::EMPTY;
    for attempt in 0..3 {
        let from = 0.3 + 0.23 * attempt as f64;
        let (Some(pins), Some(holes)) = (tools(attempt, false), tools(attempt, true)) else {
            break;
        };
        around = box_round(pins.iter().chain(&holes));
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
                (out.below, out.above) = if swap { (two, one) } else { (one, two) };
                out.pins = count;
                control.progress(1.0);
                return Ok(out);
            }
            (Err(why), _) | (_, Err(why)) => last = why,
        }
    }
    Err(refusal(part, &around, refused, &last, advice, control)?)
}

#[cfg(test)]
mod tests;
