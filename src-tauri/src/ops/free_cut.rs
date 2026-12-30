//! Free cut (Modify › Free cut): an outline drawn in the view, cut along the view direction straight
//! through the part or to a depth. What lies inside the outline becomes a part of its own; with a
//! gap it is that much smaller all round (and at its end), so the printed pieces go together.

use crate::texts::Text;
use crate::{msg, text};
use serde::Deserialize;

use super::solid::{Keep, Solid, box_round, prism, refusal, try_cut};
use crate::mesh::Mesh;
use crate::repair::exact::{self, P3, cross, dot, length, sub};
use crate::repair::{Control, RepairError, RepairResult};

/// `FreeCutSettings` in src/shape/types.ts: the outline in the plane of `u` and `v` (unit, square to
/// each other) through `at`, world mm. The cut runs along `u × v`, the way one looks.
#[derive(Clone, Debug, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FreeCutSettings {
    pub outline: Vec<[f64; 2]>,
    pub at: P3,
    pub u: P3,
    pub v: P3,
    /// From the nearest point of the part inside the outline; None cuts through.
    pub depth: Option<f64>,
    pub gap: f64,
}

const MOST_POINTS: usize = 500;

impl FreeCutSettings {
    pub fn problem(&self) -> Option<Text> {
        let finite = |p: &[f64]| p.iter().all(|x| x.is_finite() && x.abs() < 1e6);
        let sound = finite(&self.at)
            && self.outline.iter().all(|p| finite(p))
            && (length(self.u) - 1.0).abs() < 1e-6
            && (length(self.v) - 1.0).abs() < 1e-6
            && dot(self.u, self.v).abs() < 1e-6;
        if !sound || self.outline.len() < 3 {
            return Some(text!("Draw an outline to cut along first."));
        }
        if self.outline.len() > MOST_POINTS {
            return Some(text!(
                "The outline has more than {most_points} points.",
                most_points = MOST_POINTS
            ));
        }
        if self
            .depth
            .is_some_and(|d| !(d.is_finite() && d > self.gap && d <= 10_000.0))
        {
            return Some(text!(
                "Enter a depth greater than the gap and up to 10000 mm."
            ));
        }
        if !(self.gap.is_finite() && (0.0..=20.0).contains(&self.gap)) {
            return Some(text!("Enter a gap from 0 to 20 mm."));
        }
        if crosses_itself(&self.outline) {
            return Some(text!(
                "The outline crosses itself. Draw it again without crossing lines."
            ));
        }
        None
    }
}

fn turn(a: [f64; 2], b: [f64; 2], c: [f64; 2]) -> f64 {
    (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])
}

fn area(outline: &[[f64; 2]]) -> f64 {
    let n = outline.len();
    (0..n)
        .map(|i| turn([0.0; 2], outline[i], outline[(i + 1) % n]))
        .sum::<f64>()
        / 2.0
}

/// True when two sides touch that are not neighbours, or neighbours fold back on each other.
fn crosses_itself(outline: &[[f64; 2]]) -> bool {
    let n = outline.len();
    let side = |i: usize| (outline[i], outline[(i + 1) % n]);
    let within = |a: [f64; 2], b: [f64; 2], p: [f64; 2]| {
        (0..2).all(|k| p[k] >= a[k].min(b[k]) && p[k] <= a[k].max(b[k]))
    };
    for i in 0..n {
        let (a, b) = side(i);
        if a == b {
            return true;
        }
        for j in i + 1..n {
            let (c, d) = side(j);
            if j == i + 1 || (i == 0 && j == n - 1) {
                // Neighbours share a corner; the other two ends must not lie on each other's side.
                let (p, q, r) = if j == i + 1 { (a, b, d) } else { (b, a, c) };
                let back = (0..2).map(|k| (p[k] - q[k]) * (r[k] - q[k])).sum::<f64>() > 0.0;
                if turn(p, q, r) == 0.0 && back {
                    return true;
                }
                continue;
            }
            let t = [turn(a, b, c), turn(a, b, d), turn(c, d, a), turn(c, d, b)];
            if t[0] * t[1] < 0.0 && t[2] * t[3] < 0.0 {
                return true;
            }
            if (t[0] == 0.0 && within(a, b, c))
                || (t[1] == 0.0 && within(a, b, d))
                || (t[2] == 0.0 && within(c, d, a))
                || (t[3] == 0.0 && within(c, d, b))
            {
                return true;
            }
        }
    }
    false
}

/// The outline (counter-clockwise) with every side moved in by `gap`; None when it has no room.
fn inset(outline: &[[f64; 2]], gap: f64) -> Option<Vec<[f64; 2]>> {
    if gap == 0.0 {
        return Some(outline.to_vec());
    }
    let n = outline.len();
    let along = |i: usize| -> [f64; 2] {
        let (a, b) = (outline[i], outline[(i + 1) % n]);
        let d = [b[0] - a[0], b[1] - a[1]];
        let l = d[0].hypot(d[1]);
        [d[0] / l, d[1] / l]
    };
    let out: Vec<[f64; 2]> = (0..n)
        .map(|i| {
            let (d, e) = (along((i + n - 1) % n), along(i));
            // Where the two moved sides meet: along the sum of their normals.
            let normal = [-(d[1] + e[1]), d[0] + e[0]];
            let k = gap / (1.0 + d[0] * e[0] + d[1] * e[1]).max(1e-6);
            [outline[i][0] + k * normal[0], outline[i][1] + k * normal[1]]
        })
        .collect();
    let turned = (0..n).any(|i| {
        let (a, b, d) = (out[i], out[(i + 1) % n], along(i));
        (b[0] - a[0]) * d[0] + (b[1] - a[1]) * d[1] <= 0.0
    });
    (!turned && area(&out) > 0.0 && !crosses_itself(&out)).then_some(out)
}

fn contains(outline: &[[f64; 2]], p: [f64; 2]) -> bool {
    let n = outline.len();
    (0..n)
        .filter(|&i| {
            let (a, b) = (outline[i], outline[(i + 1) % n]);
            (a[1] > p[1]) != (b[1] > p[1]) && (turn(a, b, p) > 0.0) == (b[1] > a[1])
        })
        .count()
        % 2
        == 1
}

/// The part's nearest and farthest points along the cut, and its nearest one inside the outline.
fn reach(points: &[P3], tris: &[[u32; 3]], outline: &[[f64; 2]]) -> Option<(f64, f64, f64)> {
    let (mut near, mut far) = (f64::INFINITY, f64::NEG_INFINITY);
    for p in points {
        near = near.min(p[2]);
        far = far.max(p[2]);
    }
    let flat = |p: P3| [p[0], p[1]];
    let low = [0, 1].map(|k| outline.iter().map(|p| p[k]).fold(f64::INFINITY, f64::min));
    let high = [0, 1].map(|k| {
        outline
            .iter()
            .map(|p| p[k])
            .fold(f64::NEG_INFINITY, f64::max)
    });
    let mut first = f64::INFINITY;
    let n = outline.len();
    for t in tris {
        let c = t.map(|v| points[v as usize]);
        // A triangle's nearest point inside the outline is a corner of it, a place where their
        // sides cross, or a corner of the outline.
        if (0..3).all(|i| c[i][2] >= first)
            || [0, 1]
                .iter()
                .any(|&k| c.iter().all(|p| p[k] < low[k]) || c.iter().all(|p| p[k] > high[k]))
        {
            continue;
        }
        for i in 0..3 {
            let (a, b) = (c[i], c[(i + 1) % 3]);
            if contains(outline, flat(a)) {
                first = first.min(a[2]);
            }
            for j in 0..n {
                let (p, q) = (outline[j], outline[(j + 1) % n]);
                let (s, e) = (turn(p, q, flat(a)), turn(p, q, flat(b)));
                if s * e < 0.0 && turn(flat(a), flat(b), p) * turn(flat(a), flat(b), q) <= 0.0 {
                    first = first.min(a[2] + (b[2] - a[2]) * s / (s - e));
                }
            }
        }
        let whole = turn(flat(c[0]), flat(c[1]), flat(c[2]));
        if whole != 0.0 {
            for &p in outline {
                let w = [
                    turn(flat(c[1]), flat(c[2]), p) / whole,
                    turn(flat(c[2]), flat(c[0]), p) / whole,
                    turn(flat(c[0]), flat(c[1]), p) / whole,
                ];
                if w.iter().all(|&x| x >= 0.0) {
                    first = first.min((0..3).map(|i| w[i] * c[i][2]).sum());
                }
            }
        }
    }
    first.is_finite().then_some((near, far, first))
}

/// A part cut along an outline.
#[derive(Debug)]
pub struct FreeCut {
    pub outside: Mesh,
    pub inside: Mesh,
}

/// Cuts a closed `part` along the outline; None when it does not go through the part, or takes in
/// all of it.
pub fn cut(
    part: &Mesh,
    settings: &FreeCutSettings,
    control: &mut Control,
) -> RepairResult<Option<FreeCut>> {
    if let Some(problem) = settings.problem() {
        return Err(RepairError::Failed(problem));
    }
    let FreeCutSettings {
        at,
        u,
        v,
        depth,
        gap,
        ..
    } = *settings;
    let axis = cross(u, v);
    let mut outline = settings.outline.clone();
    if area(&outline) < 0.0 {
        outline.reverse();
    }
    let Some(inner) = inset(&outline, gap) else {
        return Err(RepairError::Failed(text!(
            "The gap leaves nothing of the piece inside the outline. Enter a smaller gap, or draw a \
             larger or simpler outline."
        )));
    };
    control.stage(msg!("Cutting along the outline"));
    let solid = Solid::new(part);
    let local: Vec<P3> = solid
        .points
        .iter()
        .map(|&p| {
            let q = sub(p, at);
            [dot(q, u), dot(q, v), dot(q, axis)]
        })
        .collect();
    let Some((near, far, first)) = reach(&local, &solid.tris, &outline) else {
        return Ok(None);
    };
    let before = near - 1.0;
    // A little past the depth or short of it, and to the side, when the drawn place happens to lie
    // in the part's own faces.
    let mut last = Text::default();
    let mut around = crate::repair::bvh::EMPTY;
    for attempt in 0..4 {
        let nudge = attempt as f64 * 7.3e-4;
        let from = 0.25 * attempt as f64;
        let place = exact::add(
            at,
            exact::add(exact::scale(u, nudge), exact::scale(v, 0.61 * nudge)),
        );
        let end = |less: f64| depth.map_or(far + 1.0, |d| first + d - less + nudge);
        let tools = (
            prism(&outline, place, u, v, before, end(0.0)),
            prism(&inner, place, u, v, before, end(gap)),
        );
        let (Some(hole), Some(plug)) = tools else {
            last = text!("not filled");
            break;
        };
        around = box_round([&hole]);
        let outside = try_cut(
            part,
            &solid,
            &[hole],
            Keep::Difference,
            true,
            &mut control.sub(from, from + 0.12),
        )?;
        let inside = try_cut(
            part,
            &solid,
            &[plug],
            Keep::Intersection,
            false,
            &mut control.sub(from + 0.12, from + 0.24),
        )?;
        match (outside, inside) {
            (Ok(outside), Ok(inside)) => {
                if outside.triangle_count() == 0 || inside.triangle_count() == 0 {
                    return Ok(None);
                }
                // Nothing may be lost or made up: with no gap the pieces are the part.
                let v = |m: &Mesh| super::signed_volume(m);
                let whole = v(part);
                // Measured by the smaller piece, or a small cut in a big part could go wrong unseen.
                let least = v(&outside).abs().min(v(&inside).abs());
                let off = (v(&outside) + v(&inside) - whole).abs();
                if gap == 0.0 && off > 1e-3 * least + 1e-8 * whole.abs() {
                    last = text!("not the whole part");
                    continue;
                }
                control.progress(1.0);
                return Ok(Some(FreeCut { outside, inside }));
            }
            (Err(why), _) | (_, Err(why)) => last = why,
        }
    }
    Err(refusal(
        part,
        &around,
        msg!("The part could not be cut cleanly along this outline"),
        &last,
        msg!("Move the outline a little and try again."),
        control,
    )?)
}

#[cfg(test)]
mod tests;
