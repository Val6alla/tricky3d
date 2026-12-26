//! The three repairs on hollow parts whose outside is damaged or meets itself: the hollow stays.

mod common;

use common::*;
use tricky3d_lib::mesh::{Mesh, bounds, make_box, stats, weld_indexed};
use tricky3d_lib::ops::{concat, cut};
use tricky3d_lib::repair::{defaults, doubles, shape, silent};

const REPAIRS: [&str; 3] = [
    defaults::SIMPLE_ID,
    defaults::DEFAULT_ID,
    defaults::EXTENDED_ID,
];

/// A hollow 20 mm box, 2 mm walls, with two blocks on its lid that touch along one upright edge.
fn box_with_blocks() -> Mesh {
    concat(&[
        &make_box([0.0; 3], [20.0; 3]),
        &inside_out(make_box([2.0; 3], [18.0; 3])),
        &make_box([4.0, 4.0, 19.0], [8.0, 8.0, 21.0]),
        &make_box([8.0, 8.0, 19.0], [12.0, 12.0, 21.0]),
    ])
    .unwrap()
}

/// About every thousandth triangle gone and two in a thousand turned over, always the same ones.
fn damaged(mesh: &Mesh) -> Mesh {
    let mut indices = Vec::new();
    for (t, c) in mesh.indices.as_chunks::<3>().0.iter().enumerate() {
        match (t * 7919 + 13) % 1000 {
            0 => {}
            1 | 2 => indices.extend([c[0], c[2], c[1]]),
            _ => indices.extend(c),
        }
    }
    Mesh {
        positions: mesh.positions.clone(),
        indices,
    }
}

/// `sum`: the volume with each piece counted by itself, as the repairs that join nothing leave it;
/// `joined`: of all of them as one.
fn check(name: &str, part: &Mesh, sum: f64, joined: f64) {
    for id in REPAIRS {
        let want = if id == defaults::EXTENDED_ID {
            joined
        } else {
            sum
        };
        let made = repaired(part, id);
        let volume = stats(&made).volume;
        let told = silent(|c| shape::check(part, &made, c)).unwrap();
        println!(
            "{name}, {id}: {volume:.1} of {want:.1} mm³; {}",
            told.summary[0]
        );
        assert!(
            (volume - want).abs() < 1e-3 * want,
            "{name}, {id}: {volume} of {want}"
        );
        assert!(
            !told.summary[0].contains("hollow"),
            "{name}, {id}: {:?}",
            told.summary
        );
    }
}

#[test]
fn a_hollow_box_with_touching_blocks_stays_hollow() {
    // The box's walls, and the blocks: 1 mm of each is above the lid.
    check("box", &box_with_blocks(), 3904.0 + 64.0, 3904.0 + 32.0);
}

#[test]
fn a_hollow_ship_with_touching_posts_stays_hollow() {
    let hull = hull(60, 74, 2.0);
    let [a, b] = posts();
    let ship = concat(&[&hull, &a, &b]).unwrap();
    let sum = stats(&ship).volume;
    let bare = stats(&hull).volume;
    // The posts' feet in the wall count once when they are joined to it.
    let joined = stats(&repaired(&ship, defaults::EXTENDED_ID)).volume;
    assert!(joined > bare + 40.0 && joined < sum, "{joined} of {sum}");
    check("ship", &ship, sum, joined);
    check("damaged ship", &damaged(&ship), sum, joined);
}

#[test]
fn a_filled_hollow_is_told_in_every_case() {
    let part = box_with_blocks();
    let solid = concat(&[
        &make_box([0.0; 3], [20.0; 3]),
        &make_box([4.0, 4.0, 19.0], [8.0, 8.0, 21.0]),
    ])
    .unwrap();
    for before in [
        part.clone(),
        concat(&[&hull(20, 24, 2.0), &posts()[0]]).unwrap(),
    ] {
        let filled = if before.triangle_count() == part.triangle_count() {
            solid.clone()
        } else {
            ellipsoid([60.0, 15.0, 12.0], 20, 24)
        };
        let told = silent(|c| shape::check(&before, &filled, c)).unwrap();
        assert!(told.alarming);
        assert!(told.summary[0].contains("hollow"), "{:?}", told.summary);
        assert!(!told.summary[0].contains("was kept"), "{:?}", told.summary);
        assert!((told.volume[0] - stats(&before).volume).abs() < 1e-6);
    }
}

#[test]
fn a_shell_inside_out_is_turned_alone_or_beside_another() {
    let cube = make_box([0.0; 3], [20.0; 3]);
    let far = make_box([30.0; 3], [40.0; 3]);
    let beside = concat(&[&cube, &inside_out(far)]).unwrap();
    for (part, want) in [(inside_out(cube), 8000.0), (beside, 9000.0)] {
        for id in REPAIRS {
            let made = repaired(&part, id);
            assert_close(stats(&made).volume, want, 0.01, id);
            let told = silent(|c| shape::check(&part, &made, c)).unwrap();
            assert!(!told.alarming, "{:?}", told.summary);
        }
    }
}

/// The part cut across at `at` of its length and put together again, as a saved STL file gives it back.
fn halves_saved(part: &Mesh, at: f64) -> Mesh {
    let [lo, hi] = bounds(part).unwrap();
    let plane = cut::Plane {
        normal: [1.0, 0.0, 0.0],
        offset: f64::from(lo[0]) + at * f64::from(hi[0] - lo[0]),
    };
    let made = cut::cut(part, &plane, true);
    let both = concat(&[&made.below.unwrap(), &made.above.unwrap()]).unwrap();
    weld_indexed(&both.positions, &both.indices).unwrap()
}

/// Every thousandth triangle gone, from `start` on.
fn with_gaps(mesh: &Mesh, start: usize) -> Mesh {
    let kept = (mesh.indices.as_chunks::<3>().0.iter().enumerate())
        .filter(|(t, _)| t % 1000 != start)
        .flat_map(|(_, c)| *c);
    Mesh {
        positions: mesh.positions.clone(),
        indices: kept.collect(),
    }
}

fn hollow_box() -> Mesh {
    concat(&[
        &make_box([0.0; 3], [20.0; 3]),
        &inside_out(make_box([2.0; 3], [18.0; 3])),
    ])
    .unwrap()
}

#[test]
fn merged_halves_of_a_hollow_part_saved_as_stl_stay_hollow() {
    for (name, part) in [("box", hollow_box()), ("ship", hull(60, 74, 2.0))] {
        let want = stats(&part).volume;
        for at in [0.31, 0.5] {
            let halves = halves_saved(&part, at);
            check(&format!("{name} cut at {at}"), &halves, want, want);
        }
    }
}

#[test]
fn merged_halves_with_triangles_missing_stay_hollow() {
    let part = hull(60, 74, 2.0);
    let want = stats(&part).volume;
    for at in [0.31, 0.5] {
        for start in [13, 500] {
            let halves = with_gaps(&halves_saved(&part, at), start);
            check(
                &format!("ship cut at {at}, gaps from {start}"),
                &halves,
                want,
                want,
            );
        }
    }
}

/// The mesh with its triangles `list` a second time, turned over when `turn` is set.
fn with_copies(mut mesh: Mesh, list: std::ops::Range<usize>, turn: bool) -> Mesh {
    for t in list {
        let [a, b, c] = mesh.indices.as_chunks::<3>().0[t];
        mesh.indices
            .extend(if turn { [a, c, b] } else { [a, b, c] });
    }
    mesh
}

#[test]
fn copies_that_are_no_wall_inside_keep_one() {
    let cube = make_box([0.0; 3], [20.0; 3]);
    // A pane of two triangles across x.
    let pane = |x: f32| Mesh {
        positions: vec![x, 5., 5., x, 14., 5., x, 14., 14., x, 5., 14.],
        indices: vec![0, 1, 2, 0, 2, 3],
    };
    let with_pane = |part: &Mesh, x: f32| concat(&[&pane(x), part]).unwrap();
    // The first box reaches into the cube: its first face lies in the material.
    let overlapping = concat(&[&make_box([15.0; 3], [25.0; 3]), &cube]).unwrap();
    for (name, part, copied) in [
        ("pane beside", with_pane(&cube, 30.0), 0..2),
        ("pane in the hollow", with_pane(&hollow_box(), 10.0), 0..2),
        ("faces", cube.clone(), 0..5),
        ("cavity faces", hollow_box(), 12..17),
        ("a face inside another body", overlapping, 0..2),
    ] {
        for turn in [true, false] {
            let doubled = with_copies(part.clone(), copied.clone(), turn);
            let made = silent(|c| doubles::run(&doubled, &[], c)).unwrap().mesh;
            assert_eq!(made, part, "{name}, turned {turn}");
            assert_eq!(doubles::remove_doubles(&doubled).0, part, "{name}, {turn}");
        }
    }
}

#[test]
fn double_triangles_that_stay_give_no_alarm() {
    let cube = make_box([0.0; 3], [20.0; 3]);
    let halves = halves_saved(&hull(20, 24, 2.0), 0.5);
    for part in [with_copies(cube, 0..6, false), halves] {
        let told = silent(|c| shape::check(&part, &part, c)).unwrap();
        println!("{:?}", told.summary);
        assert!(!told.alarming, "{:?}", told.summary);
        assert_close(told.volume[1], told.volume[0], 1e-6, "volume");
        assert_close(told.area[1], told.area[0], 1e-6, "area");
        assert_eq!(told.shells[1], told.shells[0]);
        assert_eq!(told.codes.len(), part.triangle_count());
    }
}

#[test]
fn a_wall_goes_when_all_of_it_is_selected() {
    let halves = halves_saved(&hollow_box(), 0.5);
    let run = |selection: &[u32]| silent(|c| doubles::run(&halves, selection, c)).unwrap();
    let all: Vec<u32> = (0..halves.triangle_count() as u32).collect();
    let made = run(&[]);
    let s = stats(&made.mesh);
    assert_eq!((s.open_edges, s.non_manifold_edges), (0, 0));
    assert_close(s.volume, 3904.0, 1e-3, "volume");
    assert_eq!(run(&all).mesh, made.mesh);
    // Selected on one side only, that side goes.
    let first = doubles::remove_doubles(&halves).1;
    let one = all.iter().find(|&t| !first.contains(t)).unwrap();
    assert_eq!(run(&[*one]).mesh.triangle_count(), all.len() - 1);
}
