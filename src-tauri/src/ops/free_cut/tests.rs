use super::*;
use crate::mesh::{make_box, stats};
use crate::ops::{concat, shell, signed_volume};
use crate::repair::silent;

/// Closed, oriented and free of crossings, as the repair checks tell.
fn sound(mesh: &Mesh, what: &str) {
    let v = silent(|c| shell::verify(mesh, 0, c)).unwrap();
    assert!(
        v.closed && v.oriented && v.new_crossings == 0,
        "{what}: {} {} {}",
        v.closed,
        v.oriented,
        v.new_crossings
    );
}

/// A box with a box-shaped cavity `wall` mm in.
fn hollow_box(size: [f32; 3], wall: f32) -> Mesh {
    let inner = make_box([wall; 3], size.map(|x| x - wall));
    concat(&[&make_box([0.0; 3], size), &shell::turned(inner)]).unwrap()
}

/// Looking down: x to the right, y towards the viewer's down, so u × v points to -z.
fn from_above(outline: Vec<[f64; 2]>, depth: Option<f64>, gap: f64) -> FreeCutSettings {
    FreeCutSettings {
        outline,
        at: [0.0, 0.0, 100.0],
        u: [1.0, 0.0, 0.0],
        v: [0.0, -1.0, 0.0],
        depth,
        gap,
    }
}

/// Corners in x and y of the scene.
fn corners(xy: &[[f64; 2]]) -> Vec<[f64; 2]> {
    xy.iter().map(|p| [p[0], -p[1]]).collect()
}

fn run(part: &Mesh, s: &FreeCutSettings) -> FreeCut {
    silent(|c| cut(part, s, c))
        .unwrap()
        .expect("the outline cuts the part")
}

fn volumes(c: &FreeCut) -> [f64; 2] {
    sound(&c.outside, "outside");
    sound(&c.inside, "inside");
    [signed_volume(&c.outside), signed_volume(&c.inside)]
}

fn close(got: f64, want: f64) {
    assert!(
        (got - want).abs() < 1e-4 * want.abs().max(1.0),
        "{got} against {want}"
    );
}

#[test]
fn an_outline_cuts_straight_through_to_a_depth_and_with_a_gap() {
    let part = make_box([0.0; 3], [40.0, 30.0, 20.0]);
    let square = corners(&[[10.0, 10.0], [20.0, 10.0], [20.0, 20.0], [10.0, 20.0]]);
    let [out, inside] = volumes(&run(&part, &from_above(square.clone(), None, 0.0)));
    close(inside, 2000.0);
    close(out, 22_000.0);
    let [out, inside] = volumes(&run(&part, &from_above(square.clone(), Some(5.0), 0.0)));
    close(inside, 500.0);
    close(out, 23_500.0);
    let made = run(&part, &from_above(square, Some(5.0), 0.2));
    let [out, inside] = volumes(&made);
    close(inside, 9.6 * 9.6 * 4.8);
    close(out, 23_500.0);
    // The piece stays where it was cut: 0.2 mm from the hole all round.
    let b = crate::mesh::bounds(&made.inside).unwrap();
    for (got, want) in b.iter().flatten().zip([10.2, 10.2, 15.2, 19.8, 19.8, 20.0]) {
        assert!((got - want).abs() < 1e-4, "{got} against {want}");
    }
}

#[test]
fn a_bent_outline_over_the_edge_and_along_the_parts_own_faces() {
    let part = make_box([0.0; 3], [40.0, 30.0, 20.0]);
    // An L over the corner, drawn either way round.
    let mut l = corners(&[
        [-5.0, -5.0],
        [20.0, -5.0],
        [20.0, 10.0],
        [10.0, 10.0],
        [10.0, 20.0],
        [-5.0, 20.0],
    ]);
    for _ in 0..2 {
        let [out, inside] = volumes(&run(&part, &from_above(l.clone(), None, 0.0)));
        close(inside, 300.0 * 20.0);
        close(out + inside, 24_000.0);
        l.reverse();
    }
    // Sides exactly in the part's faces, and a depth that ends exactly on the far face.
    let flush = corners(&[[0.0, 0.0], [20.0, 0.0], [20.0, 30.0], [0.0, 30.0]]);
    let made = run(&part, &from_above(flush, Some(20.0), 0.0));
    let total: f64 = volumes(&made).iter().sum();
    close(total, 24_000.0);
}

#[test]
fn a_cavity_stays_and_thin_walls_cut_cleanly() {
    for wall in [0.5f32, 2.0] {
        let part = hollow_box([40.0, 30.0, 20.0], wall);
        let circle: Vec<[f64; 2]> = (0..40)
            .map(|i| {
                let a = i as f64 * std::f64::consts::TAU / 40.0;
                [20.0 + 6.0 * a.cos(), -(15.0 + 6.0 * a.sin())]
            })
            .collect();
        let made = run(&part, &from_above(circle.clone(), None, 0.0));
        let [out, inside] = volumes(&made);
        close(out + inside, signed_volume(&part));
        // Two discs, one from each wall.
        close(inside, area(&circle).abs() * 2.0 * wall as f64);
        // To a depth inside the cavity only the near wall's disc comes out.
        let [_, inside] = volumes(&run(&part, &from_above(circle.clone(), Some(5.0), 0.0)));
        close(inside, area(&circle).abs() * wall as f64);
    }
}

#[test]
fn outlines_that_cannot_cut_are_said() {
    let part = make_box([0.0; 3], [40.0, 30.0, 20.0]);
    let bow = corners(&[[5.0, 5.0], [20.0, 20.0], [20.0, 5.0], [5.0, 20.0]]);
    assert!(
        from_above(bow, None, 0.0)
            .problem()
            .unwrap()
            .contains("crosses itself")
    );
    let beside = corners(&[[50.0, 5.0], [60.0, 5.0], [55.0, 20.0]]);
    assert!(
        silent(|c| cut(&part, &from_above(beside, None, 0.0), c))
            .unwrap()
            .is_none()
    );
    let around = corners(&[[-5.0, -5.0], [50.0, -5.0], [50.0, 50.0], [-5.0, 50.0]]);
    assert!(
        silent(|c| cut(&part, &from_above(around, None, 0.0), c))
            .unwrap()
            .is_none()
    );
    let small = corners(&[[5.0, 5.0], [6.0, 5.0], [6.0, 6.0], [5.0, 6.0]]);
    assert!(silent(|c| cut(&part, &from_above(small, None, 0.6), c)).is_err());
    assert!(stats(&part).volume > 0.0);
}

/// A deck with an arm that rises from it, runs over it and dips back into it: one body whose surface
/// crosses itself.
fn arm_into_deck() -> Mesh {
    // Corners in x and z; those of the arm stand further in from the sides than the deck's.
    let deck = [
        [0.0, 0.0],
        [20.0, 0.0],
        [20.0, 2.0],
        [2.0, 2.0],
        [1.0, 2.0],
        [0.0, 2.0],
    ];
    let arm = [
        [2.0, 6.0],
        [1.0, 6.0],
        [1.0, 7.0],
        [12.0, 6.0],
        [13.0, 7.0],
        [12.0, 1.0],
        [13.0, 1.0],
    ];
    let n = (deck.len() + arm.len()) as u32;
    let positions = [0.0, 1.0]
        .iter()
        .flat_map(|side| {
            let at =
                move |p: &[f32; 2], inset: f32| [p[0], inset + side * (10.0 - 2.0 * inset), p[1]];
            deck.iter()
                .map(move |p| at(p, 0.0))
                .chain(arm.iter().map(move |p| at(p, 3.0)))
        })
        .flatten()
        .collect();
    // The flat pieces of the side, and the rim round them.
    let flat: [&[u32]; 5] = [
        &[0, 1, 2, 3, 4, 5],
        &[4, 3, 6, 7],
        &[7, 6, 8],
        &[8, 6, 9, 10],
        &[10, 9, 11, 12],
    ];
    let rim = [0, 1, 2, 3, 6, 9, 11, 12, 10, 8, 7, 4, 5];
    let mut indices = Vec::new();
    for f in flat {
        for k in 1..f.len() - 1 {
            indices.extend([f[0], f[k], f[k + 1]]);
            indices.extend([f[0] + n, f[k + 1] + n, f[k] + n]);
        }
    }
    for k in 0..rim.len() {
        let (a, b) = (rim[k], rim[(k + 1) % rim.len()]);
        indices.extend([b, a, a + n, b, a + n, b + n]);
    }
    Mesh { positions, indices }
}

fn circle(at: [f64; 2], radius: f64) -> Vec<[f64; 2]> {
    let corner = |k: usize| {
        let a = std::f64::consts::TAU * k as f64 / 64.0;
        [at[0] + radius * a.cos(), at[1] + radius * a.sin()]
    };
    corners(&(0..64).map(corner).collect::<Vec<_>>())
}

#[test]
fn a_part_that_crosses_itself_is_cut_there_too() {
    let part = arm_into_deck();
    let own = silent(|c| crate::repair::tritri::intersecting_pairs(&part, c)).unwrap();
    assert!(!own.is_empty() && stats(&part).open_edges == 0 && signed_volume(&part) > 0.0);
    // Round the arm's end, across its side, across the deck only and through the arm above it.
    for at in [
        [12.5, 5.0],
        [12.1, 4.3],
        [13.2, 6.9],
        [17.0, 5.0],
        [6.0, 5.0],
        [1.6, 5.2],
    ] {
        let made = run(&part, &from_above(circle(at, 1.0), None, 0.0));
        for piece in [&made.outside, &made.inside] {
            let found = silent(|c| crate::repair::status::analyze(piece, c))
                .unwrap()
                .status;
            assert!(found.closed && found.oriented, "{at:?}");
        }
        let sum = signed_volume(&made.outside) + signed_volume(&made.inside);
        assert!((sum - signed_volume(&part)).abs() < 1e-4, "{at:?}: {sum}");
    }
}

#[test]
fn a_cut_through_long_triangles_moves_no_corner_of_the_part() {
    // A deck of long triangles far from the origin, turned, and circles seen a little from the side:
    // rounding the cut's points turns slivers over beside it.
    let mut part = make_box([-110.0, -17.0, 0.0], [110.0, 17.0, 1.2]);
    let (sin, cos) = 1.46f32.sin_cos();
    for p in part.positions.as_chunks_mut::<3>().0 {
        *p = [
            p[0] * cos - p[1] * sin + 101.37,
            p[0] * sin + p[1] * cos + 158.21,
            p[2] + 4.13,
        ];
    }
    let whole = signed_volume(&part);
    let unit = |p: [f64; 3]| {
        let l = p.iter().map(|x| x * x).sum::<f64>().sqrt();
        p.map(|x| x / l)
    };
    for i in 0..40 {
        let (t, side) = (-0.85 + 1.7 * i as f64 / 39.0, 14.0 * (i as f64 * 2.4).sin());
        let (x, y, sin, cos) = (110.0 * t, side, sin as f64, cos as f64);
        let at = [x * cos - y * sin + 101.37, x * sin + y * cos + 158.21, 4.7];
        // Looking down along d.
        let d = unit([0.3 * (i as f64).cos(), 0.3 * (i as f64 * 1.7).sin(), -1.0]);
        let u = unit([d[2], 0.0, -d[0]]);
        let v = crate::repair::exact::cross(d, u);
        let settings = FreeCutSettings {
            outline: circle([0.0; 2], 1.0),
            at: [0, 1, 2].map(|k| at[k] - 100.0 * d[k]),
            u,
            v,
            depth: None,
            gap: 0.0,
        };
        let made = run(&part, &settings);
        let [out, inside] = volumes(&made);
        let off = out + inside - whole;
        assert!(off.abs() < 1e-5, "{i}: {off}");
        let kept = made.outside.positions.as_chunks::<3>().0;
        for corner in part.positions.as_chunks::<3>().0 {
            assert!(kept.contains(corner), "{i}: {corner:?} moved");
        }
    }
}

/// Unit cubes, each side in eight triangles. Where two cubes only touch along an edge their surfaces are
/// joined round the empty places beside it, with points of their own at one position: one shell, as Extended
/// repair can leave it.
fn touching_cubes(cubes: &[[i32; 3]]) -> Mesh {
    // Corners in half steps, and the empty cube each triangle faces.
    let mut tris: Vec<([[i32; 3]; 3], [i32; 3])> = Vec::new();
    for c in cubes {
        for (axis, side) in (0..3).flat_map(|a| [(a, -1), (a, 1)]) {
            let mut empty = *c;
            empty[axis] += side;
            if cubes.contains(&empty) {
                continue;
            }
            let at = |a: i32, b: i32| {
                let mut p = c.map(|x| 2 * x + 1);
                p[axis] += side;
                p[(axis + 1) % 3] += a;
                p[(axis + 2) % 3] += b;
                p
            };
            let round = [
                (-1, -1),
                (0, -1),
                (1, -1),
                (1, 0),
                (1, 1),
                (0, 1),
                (-1, 1),
                (-1, 0),
            ];
            for k in 0..8 {
                let [mut p, mut q] = [round[k], round[(k + 1) % 8]].map(|(a, b)| at(a, b));
                if side < 0 {
                    std::mem::swap(&mut p, &mut q);
                }
                tris.push(([at(0, 0), p, q], empty));
            }
        }
    }
    // Corners joined across each edge, between the two triangles that face the same empty cube there.
    let mut id: Vec<u32> = (0..3 * tris.len() as u32).collect();
    let sides = |t: usize| (0..3).map(move |k| (3 * t + k, 3 * t + (k + 1) % 3));
    let place = |corner: usize| tris[corner / 3].0[corner % 3];
    let mut join = |a: usize, b: usize| {
        let (from, to) = (id[a].max(id[b]), id[a].min(id[b]));
        id.iter_mut().filter(|x| **x == from).for_each(|x| *x = to);
    };
    for t in 0..tris.len() {
        for (a, b) in sides(t) {
            let on: Vec<(usize, usize)> = (0..tris.len())
                .flat_map(sides)
                .filter(|&(c, d)| place(c) == place(b) && place(d) == place(a))
                .collect();
            let (c, d) = *(on.iter())
                .find(|s| on.len() == 1 || tris[s.0 / 3].1 == tris[t].1)
                .unwrap();
            join(a, d);
            join(b, c);
        }
    }
    let positions: Vec<f32> = (0..3 * tris.len())
        .flat_map(|c| place(c).map(|x| x as f32 / 2.0))
        .collect();
    crate::ops::compact(&positions, id)
}

#[test]
fn a_cut_leaves_pieces_that_touch_elsewhere_as_they_are() {
    // A row of cubes, and one more that touches its end along an upright edge only.
    let mut cubes: Vec<[i32; 3]> = (0..8).map(|x| [x, 0, 0]).collect();
    cubes.push([8, 1, 0]);
    let part = touching_cubes(&cubes);
    let before = stats(&part);
    assert_eq!(
        (before.shells, before.open_edges, before.non_manifold_edges),
        (1, 0, 0)
    );
    assert_eq!(before.volume, 9.0);
    // Joined by position it would have edges with four triangles.
    assert!(stats(&crate::mesh::join_coincident(&part).unwrap()).non_manifold_edges > 0);

    // Far from the touching edge: it stays joined as it was. Through it: both pieces are sound.
    for (at, radius) in [([2.03, 0.52], 0.3), ([8.02, 0.97], 0.4)] {
        let made = run(&part, &from_above(circle(at, radius), None, 0.0));
        for piece in [&made.outside, &made.inside] {
            let found = silent(|c| crate::repair::status::analyze(piece, c))
                .unwrap()
                .status;
            assert!(found.closed && found.oriented, "{at:?}");
        }
        let sum: f64 = volumes(&made).iter().sum();
        assert!((sum - 9.0).abs() < 1e-5, "{at:?}: {sum}");
        if at[0] < 8.0 {
            assert_eq!(stats(&made.outside).shells, 1, "{at:?}");
        }
    }
}

/// A bar along y with this outline in x and z, each corner with a point of its own. The outline may cross
/// itself: then so does the bar.
fn bar(outline: &[[f32; 2]]) -> Mesh {
    let n = outline.len() as u32;
    let positions = (outline.iter().map(|p| [p[0], 0.0, p[1]]))
        .chain(outline.iter().map(|p| [p[0], 10.0, p[1]]))
        .flatten()
        .collect();
    let mut indices = Vec::new();
    for k in 1..n - 1 {
        indices.extend([0, k, k + 1, n, n + k + 1, n + k]);
    }
    for k in 0..n {
        let next = (k + 1) % n;
        indices.extend([next, k, k + n, next, k + n, next + n]);
    }
    Mesh { positions, indices }
}

/// Cuts `part` with `settings`: both pieces closed and facing outward, their volumes add up.
fn sound_run(part: &Mesh, settings: &FreeCutSettings, note: &str) -> FreeCut {
    let made = run(part, settings);
    for piece in [&made.outside, &made.inside] {
        let found = silent(|c| crate::repair::status::analyze(piece, c))
            .unwrap()
            .status;
        assert!(found.closed && found.oriented, "{note}");
    }
    let off = signed_volume(&made.outside) + signed_volume(&made.inside) - signed_volume(part);
    assert!(off.abs() < 1e-3, "{note}: {off}");
    made
}

#[test]
fn an_inside_out_fold_that_the_wall_parts_is_left_out() {
    // The arm's under side runs past its upper side just before its end, so the end is inside out. The
    // circle takes in only that end, and a disc of the deck below.
    let part = bar(&[
        [0.0, 0.0],
        [20.0, 0.0],
        [20.0, 1.0],
        [2.0, 1.0],
        [2.0, 4.0],
        [12.0, 4.01],
        [12.0, 4.0],
        [2.0, 5.0],
        [0.0, 5.0],
    ]);
    let made = sound_run(&part, &from_above(circle([12.3, 5.0], 0.35), None, 0.0), "");
    assert_eq!(stats(&made.inside).shells, 1);
}

#[test]
fn layers_nearer_than_rounding_are_cut_in_a_part_that_crosses_itself() {
    // Thin leaves that start at one line of the upright, over two arms that cross each other. By the
    // circle's near side the leaves lie nearer to each other than f32 can tell: rounding makes layers cross
    // that did not, and with two leaves more than two layers share an edge of the wall and both its ends.
    for leaves in [1, 2] {
        let mut outline = vec![[0.0, 0.0], [20.0, 0.0], [20.0, 1.0], [2.0, 1.0]];
        for k in 0..leaves {
            let z = 4.0 + 2e-5 * k as f32;
            outline.extend([[2.0, 4.0], [12.0, z], [12.0, z + 1e-5]]);
        }
        outline.extend([[2.0, 4.0], [12.0, 3.0], [12.5, 3.5], [2.0, 4.5]]);
        outline.extend([[2.0, 4.6], [12.0, 2.0], [13.0, 2.0], [2.0, 5.0], [0.0, 5.0]]);
        let mut part = bar(&outline);
        for p in part.positions.as_chunks_mut::<3>().0 {
            *p = [p[0] + 101.37, p[1] + 158.21, p[2] + 30.0];
        }
        for x in [2.5, 3.5, 7.0] {
            let at = [x + 101.37, 5.0 + 158.21];
            let settings = from_above(circle(at, 0.4), None, 0.0);
            sound_run(&part, &settings, &format!("{leaves} leaves, {x}"));
        }
    }
}
