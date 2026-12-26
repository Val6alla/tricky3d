//! The three repairs on hollow parts whose outside is damaged or meets itself: the hollow stays.

mod common;

use common::*;
use tricky3d_lib::mesh::{Mesh, make_box, stats};
use tricky3d_lib::ops::concat;
use tricky3d_lib::repair::{defaults, shape, silent};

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
