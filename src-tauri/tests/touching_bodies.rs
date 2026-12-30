//! The tools that cut and join solids on parts of several bodies that touch or overlap: what Merge parts and Extended
//! repair make, and deck houses pushed into a hull.

mod common;

use std::time::Instant;

use common::*;
use tricky3d_lib::mesh::{Mesh, make_box, stats};
use tricky3d_lib::ops::base_plate::{BasePlateSettings, PlateShape, plate};
use tricky3d_lib::ops::concat;
use tricky3d_lib::ops::cut::{Plane, cut};
use tricky3d_lib::ops::free_cut::{self, FreeCutSettings};
use tricky3d_lib::ops::perforation::{PerforationSettings, Shape, perforate};
use tricky3d_lib::ops::pins::{self, PinSettings};
use tricky3d_lib::repair::{RepairError, defaults, silent};

const WALL: f64 = 2.0;
/// Where the hull is cut in two before it is merged again.
const SEAM: Plane = Plane {
    normal: [1.0, 0.0, 0.0],
    offset: 7.013,
};

fn four_pins(plane_wall: f64) -> PinSettings {
    PinSettings {
        count: Some(4),
        spacing: 20.0,
        diameter: 0.8,
        length: 2.0,
        clearance: 0.1,
        square: false,
        wall: plane_wall,
        swap: false,
    }
}

/// The hull and the same hull as each of the four kinds of part with several bodies.
fn parts() -> Vec<(&'static str, Mesh)> {
    let hull = hull(40, 48, WALL);
    let halves = cut(&hull, &SEAM, true);
    let merged = concat(&[&halves.below.unwrap(), &halves.above.unwrap()]).unwrap();
    let pinned = silent(|c| pins::cut(&hull, &SEAM, &four_pins(0.3), c))
        .unwrap()
        .unwrap();
    assert_eq!(pinned.pins, 4);
    let [a, b] = posts();
    let houses = [
        make_box([-20.0, -5.0, 9.0], [-4.0, 5.0, 16.0]),
        make_box([-6.0, -3.0, 11.0], [4.0, 3.0, 18.0]),
        make_box([20.0, -1.0, 9.5], [22.0, 1.0, 20.0]),
    ];
    vec![
        ("hull", hull.clone()),
        ("halves merged", merged),
        (
            "halves with pins merged",
            concat(&[&pinned.below, &pinned.above]).unwrap(),
        ),
        (
            "posts that touch, repaired",
            repaired(&concat(&[&hull, &a, &b]).unwrap(), defaults::EXTENDED_ID),
        ),
        (
            "deck houses",
            concat(&[&hull, &houses[0], &houses[1], &houses[2]]).unwrap(),
        ),
    ]
}

fn closed_volume(m: &Mesh, what: &str) -> f64 {
    let s = stats(m);
    assert_eq!((s.open_edges, s.non_manifold_edges), (0, 0), "{what}");
    s.volume
}

fn why<T>(result: Result<T, RepairError>) -> Result<T, tricky3d_lib::texts::Text> {
    result.map_err(|e| match e {
        RepairError::Failed(why) => why,
        RepairError::Cancelled => "cancelled".into(),
    })
}

fn circle(radius: f64) -> Vec<[f64; 2]> {
    (0..64)
        .map(|i| {
            let (s, c) = (std::f64::consts::TAU * f64::from(i) / 64.0).sin_cos();
            [radius * c, radius * s]
        })
        .collect()
}

fn down(outline: Vec<[f64; 2]>, x: f64, y: f64) -> FreeCutSettings {
    FreeCutSettings {
        outline,
        at: [x, y, 80.0],
        u: [1.0, 0.0, 0.0],
        v: [0.0, -1.0, 0.0],
        depth: None,
        gap: 0.0,
    }
}

/// Twelve places over the hull, on the seam, the posts and the houses too, a circle and a square at each.
#[test]
fn free_cuts_work_on_bodies_that_touch_or_overlap() {
    let xs = [
        -41.0, -20.3, -12.0, -5.0, 0.4, 7.013, 7.4, 12.0, 13.1, 21.0, 30.2, 44.0,
    ];
    let mut refused = Vec::new();
    for (name, part) in parts() {
        let whole = closed_volume(&part, name);
        let mut good = 0;
        for (i, x) in xs.into_iter().enumerate() {
            let y = [0.0, 2.0, -3.1][i % 3];
            let square = vec![[-3.0, -3.0], [3.0, -3.0], [3.0, 3.0], [-3.0, 3.0]];
            for outline in [circle(4.0), square] {
                match why(silent(|c| free_cut::cut(&part, &down(outline, x, y), c))) {
                    Ok(made) => {
                        let made = made.expect("the outline goes through the hull");
                        let what = format!("{name} at {x}");
                        let sum = closed_volume(&made.outside, &what)
                            + closed_volume(&made.inside, &what);
                        assert!(
                            (sum - whole).abs() < 1e-4 * whole,
                            "{what}: {sum} of {whole}"
                        );
                        good += 1;
                    }
                    Err(why) => refused.push(format!("{name} at {x}: {why}")),
                }
            }
        }
        println!("{name}: {good} of 24 free cuts, {whole:.1} mm³");
    }
    assert!(refused.is_empty(), "{refused:#?}");
}

#[test]
fn holes_plates_and_pins_work_on_bodies_that_touch_or_overlap() {
    let holes = PerforationSettings {
        shape: Shape::Round,
        size: 2.0,
        spacing: 5.0,
        staggered: true,
        wall: 0.5,
        sides: vec![(2, -1.0)],
        through: false,
    };
    let under = BasePlateSettings {
        shape: PlateShape::Rectangle,
        thickness: 2.0,
        margin: 3.0,
        join: true,
        common: true,
        raise: false,
    };
    let across = Plane {
        normal: [1.0, 0.0, 0.0],
        offset: -12.313,
    };
    let round = |r: f64| 24.0 * r * r * (std::f64::consts::TAU / 48.0).sin();
    let half_step = std::f64::consts::PI / 48.0;
    let each = 2.0 * round(0.4) - 2.1 * round(0.4 + 0.1 / half_step.cos());
    let mut refused = Vec::new();
    let mut in_hull = 0;
    for (name, part) in parts() {
        let whole = closed_volume(&part, name);
        match why(silent(|c| perforate(&part, &holes, c))) {
            Ok(made) => {
                let made = made.expect("the hull has room for holes");
                let lost = whole - closed_volume(&made.mesh, name);
                println!("{name}: {} holes", made.holes);
                if in_hull == 0 {
                    in_hull = made.holes;
                }
                // The bottom is the same wall in all of them; a pin's gap in it can take a hole's place.
                let less = usize::from(name.contains("pins"));
                assert!(
                    made.holes <= in_hull && made.holes + less >= in_hull,
                    "{name}"
                );
                assert!(lost > made.holes as f64 * 0.9 * round(1.0) * WALL, "{name}");
            }
            Err(why) => refused.push(format!("{name}, holes: {why}")),
        }
        match why(silent(|c| plate(&part, &under, c))) {
            Ok(made) => {
                let added = closed_volume(&made, name) - whole;
                println!("{name}: a plate of {added:.0} mm³ joined");
                let plate = 126.0 * 36.0 * 2.0;
                assert!(
                    added > plate && added < 1.12 * plate,
                    "{name}: {added} of {plate}"
                );
            }
            Err(why) => refused.push(format!("{name}, plate: {why}")),
        }
        match why(silent(|c| pins::cut(&part, &across, &four_pins(0.3), c))) {
            Ok(made) => {
                let made = made.expect("the plane goes through the hull");
                assert_eq!(made.pins, 4, "{name}");
                let sum = closed_volume(&made.below, name) + closed_volume(&made.above, name);
                let want = whole + 4.0 * each;
                println!("{name}: 4 of 4 pins, {sum:.1} of {want:.1} mm³");
                assert!((sum - want).abs() < 1e-4 * want, "{name}: {sum} of {want}");
            }
            Err(why) => refused.push(format!("{name}, pins: {why}")),
        }
    }
    assert!(refused.is_empty(), "{refused:#?}");
}

/// Bodies the outline does not meet are in the result triangle for triangle, all in their places.
#[test]
fn bodies_beside_the_cut_stay_as_they_were() {
    let far = make_box([20.0, 0.0, 0.0], [30.0, 10.0, 10.0]);
    let near = make_box([0.0; 3], [10.0; 3]);
    let touching = make_box([10.0, 0.0, 0.0], [20.0, 10.0, 10.0]);
    let part = concat(&[&near, &touching, &far]).unwrap();
    let made = silent(|c| free_cut::cut(&part, &down(circle(3.0), 5.0, 5.0), c))
        .unwrap()
        .unwrap();
    let points = |m: &Mesh| -> Vec<[u32; 3]> {
        let p = m.positions.as_chunks::<3>().0;
        m.indices
            .iter()
            .map(|&v| p[v as usize].map(f32::to_bits))
            .collect()
    };
    let all = points(&made.outside);
    for body in [touching, far] {
        let own = points(&body);
        assert!(all.windows(own.len()).any(|w| w == own));
    }
    assert_eq!(stats(&made.outside).shells, 3);
}

/// A part whose own surface crosses itself is cut like any other, there too: its pieces overlap themselves
/// where it did, and a repair afterwards makes the same of them as of the part.
#[test]
fn a_surface_that_crosses_itself_is_cut() {
    // A bar whose end is bent back through its middle: one shell.
    let ring = [
        [0.0, 0.0],
        [30.0, 0.0],
        [30.0, 20.0],
        [10.0, 20.0],
        [10.0, -10.0],
        [14.0, -10.0],
        [14.0, 16.0],
        [26.0, 16.0],
        [26.0, 4.0],
        [0.0, 4.0],
    ];
    let n = ring.len();
    let mut positions: Vec<f32> = Vec::new();
    for z in [0.0, 10.0] {
        positions.extend(ring.iter().flat_map(|p| [p[0], p[1], z]));
    }
    let mut indices: Vec<u32> = Vec::new();
    for [a, b, c, d] in [[0usize, 1, 8, 9], [1, 2, 7, 8], [2, 3, 6, 7], [3, 4, 5, 6]] {
        for t in [[a, b, c], [a, c, d]] {
            indices.extend(t.map(|v| (v + n) as u32));
            indices.extend([t[0], t[2], t[1]].map(|v| v as u32));
        }
    }
    for i in 0..n {
        let j = (i + 1) % n;
        indices.extend([i, j, j + n, i, j + n, i + n].map(|v| v as u32));
    }
    let part = Mesh { positions, indices };
    let whole = closed_volume(&part, "bar");
    let united = closed_volume(&repaired(&part, defaults::EXTENDED_ID), "bar, repaired");
    // Across the crossing, within the overlap, beside it and away from it.
    // The second cut runs over the edge of the first.
    for (radius, [x, y], next) in [
        (3.0, [12.0, 2.0], [9.0, 2.2]),
        (1.0, [12.1, 2.1], [13.1, 2.3]),
        (3.0, [24.0, 2.0], [21.0, 2.2]),
        (3.0, [28.0, 12.0], [28.0, 9.0]),
    ] {
        let at = format!("{x}, {y}");
        let made = why(silent(|c| {
            free_cut::cut(&part, &down(circle(radius), x, y), c)
        }))
        .unwrap()
        .unwrap();
        let sum = closed_volume(&made.outside, &at) + closed_volume(&made.inside, &at);
        assert!((sum - whole).abs() < 1e-3, "{at}: {sum} of {whole}");
        let sum = [&made.outside, &made.inside]
            .map(|m| closed_volume(&repaired(m, defaults::EXTENDED_ID), &at))
            .iter()
            .sum::<f64>();
        assert!(
            (sum - united).abs() < 0.1,
            "{at}, repaired: {sum} of {united}"
        );
        let outside = closed_volume(&made.outside, &at);
        let again = why(silent(|c| {
            free_cut::cut(&made.outside, &down(circle(1.3), next[0], next[1]), c)
        }))
        .unwrap()
        .unwrap();
        let sum = closed_volume(&again.outside, &at) + closed_volume(&again.inside, &at);
        assert!(
            (sum - outside).abs() < 1e-3,
            "{at}, again: {sum} of {outside}"
        );
    }
}

/// `cargo test --profile quick --test touching_bodies -- --ignored --nocapture`.
#[test]
#[ignore = "4 million triangles; run through scripts/corpus/capped.ps1"]
fn a_big_ship_is_free_cut_after_extended_repair() {
    let [a, b] = posts();
    let ship = concat(&[&hull(900, 1110, WALL), &a, &b]).unwrap();
    assert!(ship.triangle_count() > 3_900_000);
    let start = Instant::now();
    let ship = repaired(&ship, defaults::EXTENDED_ID);
    let whole = closed_volume(&ship, "ship");
    println!(
        "repair: {:.1?}, {} triangles",
        start.elapsed(),
        ship.triangle_count()
    );
    for (x, y) in [(12.0, 2.0), (-30.0, 0.0), (0.3, -4.0), (41.0, 1.0)] {
        let start = Instant::now();
        let made = silent(|c| free_cut::cut(&ship, &down(circle(4.0), x, y), c))
            .unwrap()
            .unwrap();
        println!("free cut at {x}, {y}: {:.1?}", start.elapsed());
        let sum = closed_volume(&made.outside, "outside") + closed_volume(&made.inside, "inside");
        assert!((sum - whole).abs() < 1e-4 * whole, "{sum} of {whole}");
    }
}
