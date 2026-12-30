//! Base plate (Modify and Arrange › Generate base plate): a flat plate under parts, as a part of its own or joined to
//! them. The parts stay where they are and the plate goes under their lowest point, unless they are to be raised so
//! the plate stands where they stood.

use crate::texts::Text;
use crate::{msg, text};
use serde::Deserialize;

use super::solid::{Keep, Solid, box_round, prism, refusal, round, sound_cut};
use super::translate;
use crate::mesh::{Mesh, bounds};
use crate::repair::{Control, RepairError, RepairResult};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum PlateShape {
    Rectangle,
    Round,
    /// The parts' shadow without its hollows (the convex hull), grown by the margin.
    Outline,
}

/// `BasePlateSettings` in src/shape/types.ts, mm.
#[derive(Clone, Debug, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BasePlateSettings {
    pub shape: PlateShape,
    pub thickness: f64,
    /// How far the plate reaches past the parts.
    pub margin: f64,
    /// One solid with the parts; else a part of its own.
    pub join: bool,
    /// One plate under all the parts.
    pub common: bool,
    pub raise: bool,
}

/// How far a joined plate reaches up into the parts, so they grow together.
const SINK: f64 = 0.2;

impl BasePlateSettings {
    pub fn problem(&self) -> Option<Text> {
        let within = |x: f64, lo: f64, hi: f64| x.is_finite() && (lo..=hi).contains(&x);
        if !within(self.thickness, 0.2, 100.0) {
            Some(text!("Enter a thickness from 0.2 to 100 mm."))
        } else if !within(self.margin, 0.1, 500.0) {
            Some(text!("Enter a margin from 0.1 to 500 mm."))
        } else {
            None
        }
    }
}

/// The corners of the convex hull, counter-clockwise.
fn hull(mut points: Vec<[f64; 2]>) -> Vec<[f64; 2]> {
    points.sort_by(|a, b| a[0].total_cmp(&b[0]).then(a[1].total_cmp(&b[1])));
    points.dedup();
    let turn = |a: [f64; 2], b: [f64; 2], c: [f64; 2]| {
        (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])
    };
    let half = |points: &mut dyn Iterator<Item = [f64; 2]>| {
        let mut out: Vec<[f64; 2]> = Vec::new();
        for p in points {
            while out.len() >= 2 && turn(out[out.len() - 2], out[out.len() - 1], p) <= 0.0 {
                out.pop();
            }
            out.push(p);
        }
        out.pop();
        out
    };
    let mut out = half(&mut points.iter().copied());
    out.extend(half(&mut points.iter().rev().copied()));
    out
}

/// The plate's outline from above.
fn outline(part: &Mesh, s: &BasePlateSettings) -> Vec<[f64; 2]> {
    let flat = hull(
        part.positions
            .as_chunks::<3>()
            .0
            .iter()
            .map(|p| [f64::from(p[0]), f64::from(p[1])])
            .collect(),
    );
    let ends = |k: usize| {
        flat.iter()
            .fold((f64::INFINITY, f64::NEG_INFINITY), |(lo, hi), p| {
                (lo.min(p[k]), hi.max(p[k]))
            })
    };
    let (x, y) = (ends(0), ends(1));
    match s.shape {
        PlateShape::Rectangle => vec![
            [x.0 - s.margin, y.0 - s.margin],
            [x.1 + s.margin, y.0 - s.margin],
            [x.1 + s.margin, y.1 + s.margin],
            [x.0 - s.margin, y.1 + s.margin],
        ],
        PlateShape::Round => {
            let c = [(x.0 + x.1) / 2.0, (y.0 + y.1) / 2.0];
            let r = flat
                .iter()
                .map(|p| (p[0] - c[0]).hypot(p[1] - c[1]))
                .fold(0.0, f64::max);
            // The flat sides of the outline, not only its corners, stay clear of the parts.
            let r = (r + s.margin) / (std::f64::consts::PI / super::hollow::SEGMENTS as f64).cos();
            round(r, 0.0)
                .iter()
                .map(|p| [c[0] + p[0], c[1] + p[1]])
                .collect()
        }
        PlateShape::Outline => {
            let rim = round(s.margin, 0.0);
            hull(
                flat.iter()
                    .flat_map(|p| rim.iter().map(move |q| [p[0] + q[0], p[1] + q[1]]))
                    .collect(),
            )
        }
    }
}

/// The plate under `part`, or with `join` the part and its plate as one.
pub fn plate(part: &Mesh, s: &BasePlateSettings, control: &mut Control) -> RepairResult<Mesh> {
    if let Some(problem) = s.problem() {
        return Err(RepairError::Failed(problem));
    }
    let failed = |why: &'static str| RepairError::Failed(why.into());
    let floor = f64::from(bounds(part).ok_or_else(|| failed(msg!("It is empty.")))?[0][2]);
    let outline = outline(part, s);
    let make = |top: f64| {
        prism(
            &outline,
            [0.0; 3],
            [1.0, 0.0, 0.0],
            [0.0, 1.0, 0.0],
            floor - s.thickness,
            top,
        )
    };
    let mut made = if s.join {
        // Each try reaches in a little further, in case the part has a level face at that height.
        let tools = |turn: f64| make(floor + SINK + 0.31 * turn).into_iter().collect();
        match sound_cut(part, &Solid::new(part), tools, Keep::Union, true, control)? {
            Ok(joined) => joined,
            Err(why) => {
                return Err(refusal(
                    part,
                    &box_round(&make(floor + 2.0 * SINK)),
                    msg!("The plate could not be joined cleanly"),
                    &why,
                    msg!("Change its thickness or margin a little."),
                    control,
                )?);
            }
        }
    } else {
        make(floor).ok_or_else(|| failed(msg!("It is too thin to stand on a plate.")))?
    };
    if s.raise {
        translate(&mut made, [0.0, 0.0, s.thickness]);
    }
    Ok(made)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::mesh::{make_box, stats};
    use crate::ops::concat;
    use crate::repair::silent;

    fn settings(shape: PlateShape, join: bool) -> BasePlateSettings {
        BasePlateSettings {
            shape,
            thickness: 2.0,
            margin: 3.0,
            join,
            common: true,
            raise: false,
        }
    }

    #[test]
    fn a_joined_plate_grows_together_with_every_part_and_keeps_cavities() {
        let mut cavity = make_box([0.5; 3], [9.5; 3]);
        for t in cavity.indices.as_chunks_mut::<3>().0 {
            t.swap(1, 2);
        }
        let parts = concat(&[
            &make_box([0.0; 3], [10.0; 3]),
            &cavity,
            &make_box([20.0, 0.0, 0.0], [30.0, 10.0, 5.0]),
        ])
        .unwrap();
        let area = [36.0 * 16.0, 0.0, 30.0 * 10.0 + 80.0 * 3.0];
        for (i, shape) in [
            PlateShape::Rectangle,
            PlateShape::Round,
            PlateShape::Outline,
        ]
        .into_iter()
        .enumerate()
        {
            let got = silent(|c| plate(&parts, &settings(shape, true), c)).unwrap();
            let s = stats(&got);
            assert_eq!((s.open_edges, s.non_manifold_edges), (0, 0), "{shape:?}");
            // The two solids are one now; the cavity is the other shell.
            assert_eq!(s.shells, 2, "{shape:?}");
            assert_eq!(bounds(&got).unwrap()[0][2], -2.0);
            assert_eq!(bounds(&got).unwrap()[1][2], 10.0);
            let whole = 1000.0 - 729.0 + 500.0;
            if shape == PlateShape::Rectangle {
                // 2 mm of plate, and 0.2 mm round the parts' feet.
                let want = whole + 2.0 * area[i] + 0.2 * (area[i] - 200.0);
                assert!((s.volume - want).abs() < 1e-2, "{} for {want}", s.volume);
            }
        }
    }

    #[test]
    fn a_plate_of_its_own_ends_where_the_parts_start() {
        let part = make_box([0.0, 0.0, 4.0], [30.0, 10.0, 9.0]);
        let mut s = settings(PlateShape::Outline, false);
        let got = silent(|c| plate(&part, &s, c)).unwrap();
        let found = stats(&got);
        assert_eq!(found.open_edges, 0);
        // The sides, and the quarter circles (24 corners each) at the corners.
        let rim = 9.0 * 24.0 * (std::f64::consts::TAU / 48.0).sin();
        assert!((found.volume - 2.0 * (300.0 + 80.0 * 3.0 + rim)).abs() < 1e-2);
        assert_eq!(
            [bounds(&got).unwrap()[0][2], bounds(&got).unwrap()[1][2]],
            [2.0, 4.0]
        );
        s.raise = true;
        assert_eq!(
            bounds(&silent(|c| plate(&part, &s, c)).unwrap()).unwrap()[0][2],
            4.0
        );
        s.margin = 0.0;
        assert!(s.problem().is_some());
    }
}
