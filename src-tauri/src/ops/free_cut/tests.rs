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
