//! Perforation (Modify › Add perforation): a pattern of straight holes through a part's walls, from the sides picked.
//!
//! A hole only goes where the wall is whole all round it: rays round its rim, `wall` further out, must go through the
//! same walls as one down its middle, and the walls must lie apart. Others are left out, so no hole breaks out at an
//! edge or runs along a side wall.

use crate::texts::Text;
use crate::{msg, text};
use serde::Deserialize;

use super::solid::{Keep, Solid, basis, box_round, prism, refusal, round, sound_cut};
use crate::mesh::Mesh;
use crate::repair::exact::{P3, add, cross, dot, scale, sub};
use crate::repair::{Control, RepairError, RepairResult, levelset::segment_hit};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Shape {
    Round,
    Square,
    Hexagon,
}

/// `PerforationSettings` in src/shape/types.ts, mm.
#[derive(Clone, Debug, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PerforationSettings {
    pub shape: Shape,
    /// Across the hole; a hexagon's between two flat sides.
    pub size: f64,
    /// Between the middles of neighbouring holes.
    pub spacing: f64,
    /// Every other row half a step along.
    pub staggered: bool,
    /// The least material between a hole and the wall's edges.
    pub wall: f64,
    /// The sides the holes come from, by the axis each faces (0 to 2) and which way (1 or -1).
    pub sides: Vec<(usize, f64)>,
    /// On through every wall; else only the first one, into the cavity.
    pub through: bool,
}

const MOST_HOLES: usize = 2000;
const MOST_SPOTS: f64 = 100_000.0;
const RIM: usize = 24;

impl PerforationSettings {
    pub fn problem(&self) -> Option<Text> {
        let within = |x: f64, lo: f64, hi: f64| x.is_finite() && (lo..=hi).contains(&x);
        let text = if !within(self.size, 0.3, 200.0) {
            text!("Enter a hole size from 0.3 to 200 mm.")
        } else if !within(self.wall, 0.1, 100.0) {
            text!("Enter a least wall from 0.1 to 100 mm.")
        } else if !within(self.spacing, 2.0 * self.reach() + 0.1, 1000.0) {
            text!(
                "The holes would run into each other. Enter a spacing from {least} to 1000 mm.",
                least = format!("{:.1}", 2.0 * self.reach() + 0.15)
            )
        } else if self.sides.is_empty()
            || self
                .sides
                .iter()
                .any(|&(axis, way)| axis > 2 || way.abs() != 1.0)
        {
            text!("Pick at least one side for the holes.")
        } else {
            return None;
        };
        Some(text)
    }

    /// Half the hole's width, corners included.
    fn reach(&self) -> f64 {
        self.size / 2.0
            * match self.shape {
                Shape::Round => 1.0,
                Shape::Square => std::f64::consts::SQRT_2,
                Shape::Hexagon => 2.0 / 3f64.sqrt(),
            }
    }

    fn outline(&self, turn: f64) -> Vec<[f64; 2]> {
        let corners = |n: usize, first: f64| {
            (0..n)
                .map(|k| {
                    let a = turn + first + std::f64::consts::TAU * k as f64 / n as f64;
                    [self.reach() * a.cos(), self.reach() * a.sin()]
                })
                .collect()
        };
        match self.shape {
            Shape::Round => round(self.reach(), turn),
            Shape::Square => corners(4, std::f64::consts::FRAC_PI_4),
            Shape::Hexagon => corners(6, 0.0),
        }
    }
}

/// A part with its holes.
#[derive(Debug)]
pub struct Perforated {
    pub mesh: Mesh,
    pub holes: usize,
}

/// Two walls or two hits this near (as part of the ray's length) are one.
const SAME: f64 = 1e-9;

/// Where a ray from `from` along `dir` goes into the part and out of it, as distances over `dir`'s length: how many
/// shells deep it is counts, so shells that touch or overlap are one wall. None when the walls it meets do not add up
/// (it runs along one).
pub(super) fn walls_on(solid: &Solid, from: P3, dir: P3) -> Option<Vec<(f64, f64)>> {
    let mut hits: Vec<(f64, bool, [u32; 3])> = Vec::new();
    solid.tree.segment(from, add(from, dir), |t| {
        let tri = solid.tris[t as usize];
        let [a, b, c] = tri.map(|v| solid.points[v as usize]);
        if let Some(s) = segment_hit(from, dir, a, b, c) {
            hits.push((s, dot(cross(sub(b, a), sub(c, a)), dir) < 0.0, tri));
        }
    });
    hits.sort_by(|a, b| a.0.total_cmp(&b.0));
    let mut walls: Vec<(f64, f64)> = Vec::new();
    let mut deep = 0;
    for (i, &(s, enters, tri)) in hits.iter().enumerate() {
        // A ray through an edge meets both its triangles, and one through a corner all round it.
        let again = (hits[..i].iter().rev())
            .take_while(|h| s - h.0 < SAME)
            .any(|h| h.1 == enters && h.2.iter().any(|v| tri.contains(v)));
        if again {
            continue;
        }
        if enters {
            if deep == 0 {
                walls.push((s, s));
            }
            deep += 1;
        } else {
            deep -= 1;
            if deep < 0 {
                return None;
            }
            if deep == 0 {
                walls.last_mut()?.1 = s;
            }
        }
    }
    // Shells face to face are one wall.
    walls.dedup_by(|b, a| {
        let one = b.0 - a.1 < SAME;
        if one {
            a.1 = b.1;
        }
        one
    });
    (deep == 0).then_some(walls)
}

/// How far a hole at `from` goes along `dir` (as part of its length); None when it has no room.
fn depth(solid: &Solid, s: &PerforationSettings, from: P3, dir: P3, u: P3, v: P3) -> Option<f64> {
    let r = s.reach() + s.wall;
    // A ray that runs along a wall, such as a post's edge right over the hole, is tried again beside it.
    let walls = |p: P3| -> Option<Vec<(f64, f64)>> {
        let at = |mm: f64| add(p, add(scale(u, mm), scale(v, 0.61 * mm)));
        [0.0, 7.3e-4, -7.3e-4]
            .iter()
            .find_map(|&mm| walls_on(solid, at(mm), dir))
            .filter(|w| !w.is_empty())
    };
    let mut rays = vec![walls(from)?];
    for k in 0..RIM {
        let a = std::f64::consts::TAU * (k as f64 + 0.31) / RIM as f64;
        let p = add(from, add(scale(u, r * a.cos()), scale(v, r * a.sin())));
        rays.push(walls(p)?);
    }
    // Where the last ray leaves wall `i`, and where the first one meets the wall after it.
    let left = |i: usize| {
        rays.iter()
            .map(|w| w[i].1)
            .fold(f64::NEG_INFINITY, f64::max)
    };
    let next = |i: usize| {
        rays.iter()
            .filter_map(|w| w.get(i + 1))
            .map(|w| w.0)
            .fold(f64::INFINITY, f64::min)
    };
    if s.through {
        let count = rays[0].len();
        let sound = rays.iter().all(|w| w.len() == count) && (0..count).all(|i| left(i) < next(i));
        return sound.then_some(1.0);
    }
    // Only the first wall counts: those behind it may have holes already.
    let (left, next) = (left(0), next(0));
    (left < next).then_some(if next.is_finite() {
        (left + next) / 2.0
    } else {
        1.0
    })
}

/// Puts the holes into a closed `part`; None when none fits.
pub fn perforate(
    part: &Mesh,
    s: &PerforationSettings,
    control: &mut Control,
) -> RepairResult<Option<Perforated>> {
    if let Some(problem) = s.problem() {
        return Err(RepairError::Failed(problem));
    }
    let mut out = Perforated {
        mesh: part.clone(),
        holes: 0,
    };
    let share = 1.0 / s.sides.len() as f64;
    for (i, &(axis, way)) in s.sides.iter().enumerate() {
        // Each side on what the last one left, so holes from two sides never run into each other.
        let mut control = control.sub(i as f64 * share, (i + 1) as f64 * share);
        let solid = Solid::new(&out.mesh);
        let Some([lo, hi]) = solid.tree.bounds() else {
            continue;
        };
        let mut n = [0.0; 3];
        n[axis] = way;
        let (u, v) = basis(n);
        let middle = scale(add(lo, hi), 0.5);
        let half = |a: P3| {
            (0..3)
                .map(|k| a[k].abs() * (hi[k] - lo[k]) / 2.0)
                .sum::<f64>()
        };
        // From 1 mm before the part to 1 mm past it.
        let (width, height, deep) = (half(u), half(v), half(n) + 1.0);
        let dir = scale(n, -2.0 * deep);
        let row = if s.staggered {
            s.spacing * 0.75f64.sqrt()
        } else {
            s.spacing
        };
        if (2.0 * width / s.spacing + 1.0) * (2.0 * height / row + 1.0) > MOST_SPOTS {
            return Err(RepairError::Failed(text!(
                "The holes are too small and close for this part. Enter a wider spacing."
            )));
        }
        let rows = (height / row).floor() as i64;
        let columns = (width / s.spacing).floor() as i64 + 1;
        let mut holes: Vec<(P3, f64)> = Vec::new();
        for y in -rows..=rows {
            control.check()?;
            let shift = if s.staggered && y % 2 != 0 { 0.5 } else { 0.0 };
            for x in -columns..=columns {
                let x = (x as f64 + shift) * s.spacing;
                let from = add(
                    add(middle, scale(n, deep)),
                    add(scale(u, x), scale(v, y as f64 * row)),
                );
                if let Some(end) = depth(&solid, s, from, dir, u, v) {
                    holes.push((from, end * 2.0 * deep));
                }
            }
        }
        if holes.is_empty() {
            continue;
        }
        if out.holes + holes.len() > MOST_HOLES {
            return Err(RepairError::Failed(text!(
                "That makes more than {most_holes} holes in one part. Enter a wider spacing.",
                most_holes = MOST_HOLES
            )));
        }
        control.progress(0.2);
        // `basis` gives u × v = n, and the holes run the other way.
        let tools = |turn: f64| -> Vec<Mesh> {
            let outline = s.outline(turn);
            holes
                .iter()
                .filter_map(|&(from, end)| prism(&outline, from, u, v, -end, 0.0))
                .collect()
        };
        let made = sound_cut(
            &out.mesh,
            &solid,
            tools,
            Keep::Difference,
            true,
            &mut control.sub(0.2, 1.0),
        )?;
        match made {
            Ok(made) => out.mesh = made,
            Err(why) => {
                return Err(refusal(
                    &out.mesh,
                    &box_round(&tools(0.0)),
                    msg!("The holes could not be cut cleanly"),
                    &why,
                    msg!("Change their size or spacing a little."),
                    &mut control,
                )?);
            }
        }
        out.holes += holes.len();
    }
    Ok((out.holes > 0).then_some(out))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::mesh::{bounds, make_box, stats};
    use crate::ops::concat;
    use crate::repair::silent;

    fn hollow(size: f32, wall: f32) -> Mesh {
        let mut cavity = make_box([wall; 3], [size - wall; 3]);
        for t in cavity.indices.as_chunks_mut::<3>().0 {
            t.swap(1, 2);
        }
        concat(&[&make_box([0.0; 3], [size; 3]), &cavity]).unwrap()
    }

    fn settings(sides: Vec<(usize, f64)>, through: bool) -> PerforationSettings {
        PerforationSettings {
            shape: Shape::Square,
            size: 2.0,
            spacing: 5.0,
            staggered: false,
            wall: 0.5,
            sides,
            through,
        }
    }

    fn made(part: &Mesh, s: &PerforationSettings) -> Perforated {
        silent(|c| perforate(part, s, c)).unwrap().unwrap()
    }

    #[test]
    fn holes_go_through_one_wall_or_all_of_them() {
        for wall in [0.5f32, 2.0] {
            let part = hollow(30.0, wall);
            let whole = stats(&part).volume;
            // Along 30 mm there is room for 5 holes 5 mm apart in the cavity's shadow.
            let one = made(&part, &settings(vec![(2, 1.0)], false));
            assert_eq!(one.holes, 25);
            let s = stats(&one.mesh);
            assert_eq!((s.open_edges, s.non_manifold_edges), (0, 0));
            let lost = 25.0 * 4.0 * f64::from(wall);
            assert!(
                (whole - s.volume - lost).abs() < 1e-3,
                "{}",
                whole - s.volume
            );
            let all = made(&part, &settings(vec![(2, 1.0)], true));
            assert!((whole - stats(&all.mesh).volume - 2.0 * lost).abs() < 1e-3);
            // From four sides, 25 each.
            let round = made(
                &part,
                &settings(vec![(0, 1.0), (0, -1.0), (1, 1.0), (1, -1.0)], false),
            );
            assert_eq!(round.holes, 100);
            assert!((whole - stats(&round.mesh).volume - 4.0 * lost).abs() < 1e-3);
        }
    }

    #[test]
    fn every_shape_and_pattern_is_closed_and_leaves_the_edges_whole() {
        let part = make_box([0.0; 3], [30.0, 20.0, 3.0]);
        for (shape, area) in [
            (
                Shape::Round,
                1.5 * 1.5 * 24.0 * (std::f64::consts::TAU / 48.0).sin(),
            ),
            (Shape::Hexagon, 9.0 * 0.75f64.sqrt()),
            (Shape::Square, 9.0),
        ] {
            for staggered in [false, true] {
                let mut s = settings(vec![(2, 1.0)], false);
                (s.shape, s.size, s.staggered) = (shape, 3.0, staggered);
                let got = made(&part, &s);
                let found = stats(&got.mesh);
                assert_eq!((found.open_edges, found.non_manifold_edges), (0, 0));
                let lost = 1800.0 - found.volume;
                assert!(
                    (lost - got.holes as f64 * 3.0 * area).abs() < 1e-2,
                    "{shape:?}: {lost} for {} holes",
                    got.holes
                );
                assert_eq!(bounds(&got.mesh).unwrap()[0], [0.0; 3]);
            }
        }
    }

    #[test]
    fn nothing_fits_a_part_smaller_than_the_hole_and_bad_settings_say_so() {
        let part = make_box([0.0; 3], [2.0; 3]);
        let s = settings(vec![(2, 1.0)], false);
        assert!(silent(|c| perforate(&part, &s, c)).unwrap().is_none());
        for bad in [
            PerforationSettings {
                size: 0.0,
                ..s.clone()
            },
            PerforationSettings {
                spacing: 2.5,
                ..s.clone()
            },
            PerforationSettings {
                wall: f64::NAN,
                ..s.clone()
            },
            PerforationSettings {
                sides: vec![],
                ..s.clone()
            },
            PerforationSettings {
                sides: vec![(3, 1.0)],
                ..s.clone()
            },
        ] {
            assert!(bad.problem().is_some());
        }
        assert_eq!(s.problem(), None);
    }
}
