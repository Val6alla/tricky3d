//! The tools that cut and join solids on a hollow curved hull of many thin triangles.

mod common;

use std::collections::HashSet;
use std::time::Instant;

use common::*;
use tricky3d_lib::mesh::{Mesh, bake, stats};
use tricky3d_lib::ops::base_plate::{BasePlateSettings, PlateShape, plate};
use tricky3d_lib::ops::cut::Plane;
use tricky3d_lib::ops::free_cut::{self, FreeCutSettings};
use tricky3d_lib::ops::perforation::{PerforationSettings, Shape, perforate};
use tricky3d_lib::ops::pins::{self, PinSettings};
use tricky3d_lib::repair::{RepairError, silent};

const MIDDLE: [f64; 3] = [13.37, -4.2, 21.7];

/// The hull in one of its four places.
fn placed(rings: usize, segments: usize, wall: f64, k: usize) -> Mesh {
    let m = trs(MIDDLE, 17.3 * k as f64, 11.1 * k as f64, [1.0; 3]);
    bake(&hull(rings, segments, wall), &m)
}

/// Straight down through the middle of the hull, without gap.
fn straight_down(outline: Vec<[f64; 2]>) -> FreeCutSettings {
    FreeCutSettings {
        outline,
        at: [MIDDLE[0], MIDDLE[1], 80.0],
        u: [1.0, 0.0, 0.0],
        v: [0.0, -1.0, 0.0],
        depth: None,
        gap: 0.0,
    }
}

fn circle(radius: f64) -> Vec<[f64; 2]> {
    (0..64)
        .map(|i| {
            let (s, c) = (std::f64::consts::TAU * i as f64 / 64.0).sin_cos();
            [radius * c, radius * s]
        })
        .collect()
}

/// Holes from the lower side only.
fn holes(shape: Shape, size: f64, spacing: f64) -> PerforationSettings {
    PerforationSettings {
        shape,
        size,
        spacing,
        staggered: shape == Shape::Round,
        wall: 0.5,
        sides: vec![(2, -1.0)],
        through: false,
    }
}

fn closed_volume(m: &Mesh, what: &str) -> f64 {
    let s = stats(m);
    assert_eq!((s.open_edges, s.non_manifold_edges), (0, 0), "{what}");
    s.volume
}

fn point(m: &Mesh, v: u32) -> [f32; 3] {
    m.positions.as_chunks::<3>().0[v as usize]
}

/// The part's triangles beside the outline's box, 0.1 mm or more from it, are in `outside` as they were.
fn rest_is_untouched(part: &Mesh, outside: &Mesh, half: [f64; 2], what: &str) {
    let corners = |m: &Mesh, t: &[u32; 3]| t.map(|v| point(m, v).map(f32::to_bits));
    let kept: HashSet<_> = outside
        .indices
        .as_chunks::<3>()
        .0
        .iter()
        .map(|t| corners(outside, t))
        .collect();
    let mut beside = 0;
    for t in part.indices.as_chunks::<3>().0 {
        let from = |k: usize| t.map(|v| f64::from(point(part, v)[k]) - MIDDLE[k]);
        let clear = (0..2).any(|k| {
            let d = from(k);
            d.iter().all(|x| *x > half[k] + 0.1) || d.iter().all(|x| *x < -half[k] - 0.1)
        });
        if clear {
            beside += 1;
            assert!(
                kept.contains(&corners(part, t)),
                "{what}: a triangle changed"
            );
        }
    }
    assert!(beside > 100, "{what}");
}

fn why<T>(result: Result<T, RepairError>) -> Result<T, tricky3d_lib::texts::Text> {
    result.map_err(|e| match e {
        RepairError::Failed(why) => why,
        RepairError::Cancelled => "cancelled".into(),
    })
}

/// The five tools on one hull: how many ran, and what the refused ones said.
fn every_tool(part: &Mesh, name: &str) -> (usize, Vec<String>) {
    let whole = closed_volume(part, name);
    let mut refused = Vec::new();
    let mut no =
        |tool: &str, why: tricky3d_lib::texts::Text| refused.push(format!("{name}, {tool}: {why}"));
    for (tool, outline) in [
        ("round free cut", circle(5.0)),
        (
            "square free cut",
            vec![[-5.0, -4.0], [5.0, -4.0], [5.0, 4.0], [-5.0, 4.0]],
        ),
    ] {
        match why(silent(|c| free_cut::cut(part, &straight_down(outline), c))) {
            Ok(made) => {
                let made = made.expect("the outline goes through the hull");
                let what = format!("{name}, {tool}");
                let sum = closed_volume(&made.outside, &what) + closed_volume(&made.inside, &what);
                assert!(
                    (sum - whole).abs() < 1e-4 * whole,
                    "{what}: {sum} of {whole}"
                );
                // The piece is the plug out of the top and the one out of the bottom: the cavity
                // stays open between them.
                assert_eq!(stats(&made.inside).shells, 2, "{what}");
                rest_is_untouched(part, &made.outside, [5.0; 2], &what);
            }
            Err(why) => no(tool, why),
        }
    }
    for (tool, s) in [
        ("round holes", holes(Shape::Round, 3.0, 8.0)),
        ("square holes", holes(Shape::Square, 2.0, 5.0)),
    ] {
        match why(silent(|c| perforate(part, &s, c))) {
            Ok(made) => {
                let made = made.expect("the hull has room for holes");
                let left = closed_volume(&made.mesh, name);
                assert!(made.holes > 5 && left < whole, "{name}, {tool}");
            }
            Err(why) => no(tool, why),
        }
    }
    let s = BasePlateSettings {
        shape: PlateShape::Rectangle,
        thickness: 2.0,
        margin: 3.0,
        join: true,
        common: true,
        raise: false,
    };
    match why(silent(|c| plate(part, &s, c))) {
        Ok(made) => {
            assert!(closed_volume(&made, name) > whole, "{name}, plate");
            assert_eq!(stats(&made).shells, 2, "{name}: the cavity stays");
        }
        Err(why) => no("plate", why),
    }
    (5, refused)
}

fn check(meshes: &[(usize, usize)], walls: &[f64], places: &[usize]) -> Vec<String> {
    let mut all = 0;
    let mut refused = Vec::new();
    for &(rings, segments) in meshes {
        for &wall in walls {
            let start = Instant::now();
            for &k in places {
                let name = format!("{rings} x {segments}, {wall} mm, place {k}");
                let (ran, no) = every_tool(&placed(rings, segments, wall, k), &name);
                all += ran;
                refused.extend(no);
            }
            println!("{rings} x {segments}, {wall} mm: {:.1?}", start.elapsed());
        }
    }
    println!("{} of {all} refused", refused.len());
    for r in &refused {
        println!("  {r}");
    }
    assert!(
        refused
            .iter()
            .all(|r| r.contains("plate") || !r.contains("not closed")),
        "some results were not closed"
    );
    refused
}

#[test]
fn curved_hulls_are_cut_perforated_and_put_on_a_plate() {
    let refused = check(&[(40, 48)], &[1.0], &[1, 3]);
    assert!(refused.is_empty(), "{refused:#?}");
}

/// All 180 runs: `cargo test --profile quick --test curved_hulls -- --ignored --nocapture every_`.
#[test]
#[ignore = "takes minutes; run through scripts/corpus/capped.ps1"]
fn every_curved_hull_is_cut_perforated_and_put_on_a_plate() {
    let meshes = [(40, 48), (120, 120), (300, 240)];
    let refused = check(&meshes, &[0.5, 1.0, 2.0], &[0, 1, 2, 3]);
    assert!(refused.len() <= 3);
}

/// A hull of 5 million triangles, tilted, with 2 mm walls.
fn big_hull() -> Mesh {
    let part = placed(1000, 1250, 2.0, 1);
    assert!(part.triangle_count() > 4_990_000);
    part
}

#[test]
#[ignore = "5 million triangles; run through scripts/corpus/capped.ps1"]
fn a_big_hull_is_free_cut() {
    let part = big_hull();
    let square = vec![[-20.0, -20.0], [20.0, -20.0], [20.0, 20.0], [-20.0, 20.0]];
    let start = Instant::now();
    let made = silent(|c| free_cut::cut(&part, &straight_down(square), c))
        .unwrap()
        .unwrap();
    println!("free cut: {:.1?}", start.elapsed());
    let whole = closed_volume(&part, "part");
    let sum = closed_volume(&made.outside, "outside") + closed_volume(&made.inside, "inside");
    assert!((sum - whole).abs() < 1e-4 * whole, "{sum} of {whole}");
    rest_is_untouched(&part, &made.outside, [20.0; 2], "big hull");
}

#[test]
#[ignore = "5 million triangles; run through scripts/corpus/capped.ps1"]
fn a_big_hull_gets_holes() {
    let part = big_hull();
    let start = Instant::now();
    let made = silent(|c| perforate(&part, &holes(Shape::Round, 3.0, 8.0), c))
        .unwrap()
        .unwrap();
    println!("{} holes: {:.1?}", made.holes, start.elapsed());
    assert!(closed_volume(&made.mesh, "holes") < closed_volume(&part, "part"));
}

#[test]
#[ignore = "5 million triangles; run through scripts/corpus/capped.ps1"]
fn a_big_hull_takes_pins() {
    let part = placed(1000, 1250, 3.0, 0);
    let plane = Plane {
        normal: [0.0, 0.0, 1.0],
        offset: MIDDLE[2] + 0.013,
    };
    for count in [Some(4), None] {
        let s = PinSettings {
            count,
            spacing: 20.0,
            diameter: 1.0,
            length: 3.0,
            clearance: 0.1,
            square: false,
            wall: 0.4,
            swap: false,
        };
        let start = Instant::now();
        let made = silent(|c| pins::cut(&part, &plane, &s, c))
            .unwrap()
            .unwrap();
        println!("{count:?}: {} pins, {:.1?}", made.pins, start.elapsed());
    }
}
