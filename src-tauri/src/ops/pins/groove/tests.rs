use super::*;
use crate::mesh::{bounds, make_box, stats};
use crate::ops::{concat, shell, signed_volume};
use crate::repair::silent;

const GROOVE: GrooveSettings = GrooveSettings {
    width: 2.0,
    height: 1.5,
    clearance: 0.1,
    wall: 0.8,
    swap: false,
};

fn level(offset: f64) -> Plane {
    Plane {
        normal: [0.0, 0.0, 1.0],
        offset,
    }
}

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

fn hollow_box(size: [f32; 3], wall: f32) -> Mesh {
    let inner = make_box([wall; 3], size.map(|x| x - wall));
    concat(&[&make_box([0.0; 3], size), &shell::turned(inner)]).unwrap()
}

/// The ridges in a cut of `part`, longest first.
fn ridges(part: &Mesh, plane: &Plane, s: &GrooveSettings) -> Vec<Ridge> {
    let solid = Solid::new(part);
    let axis = scale(plane.normal, if s.swap { -1.0 } else { 1.0 });
    let (u, v) = basis(axis);
    let fit = Fit {
        solid: &solid,
        settings: &s.pin(),
        u,
        v,
        axis,
    };
    silent(|c| places(&fit, plane, s, c)).unwrap()
}

/// Cuts and checks what holds for every groove: closed pieces, only the clearance missing between
/// them, and no place that both fill.
fn checked(part: &Mesh, plane: &Plane, s: &GrooveSettings) -> PinnedCut {
    let made = silent(|c| cut(part, plane, s, c)).unwrap().unwrap();
    sound(&made.below, "below");
    sound(&made.above, "above");
    let found = ridges(part, plane, s);
    assert_eq!(found.len(), made.pins);
    let c = s.clearance;
    let missing: f64 = (found.iter())
        .map(|r| {
            (r.long + 2.0 * c) * (s.width + 2.0 * c) * (s.height + c) - r.long * s.width * s.height
        })
        .sum();
    let whole = signed_volume(part);
    let got = signed_volume(&made.below) + signed_volume(&made.above);
    assert!(
        (got - (whole - missing)).abs() < 1e-5 * whole,
        "{got} of {whole}, {missing} missing"
    );
    let (below, above) = (Solid::new(&made.below), Solid::new(&made.above));
    let axis = scale(plane.normal, if s.swap { -1.0 } else { 1.0 });
    let (ridged, grooved) = if s.swap {
        (&above, &below)
    } else {
        (&below, &above)
    };
    for r in &found {
        let across = cross(axis, r.along);
        let at = |x: f64, y: f64, z: f64| {
            add(
                add(r.middle, scale(r.along, x)),
                add(scale(across, y), scale(axis, z)),
            )
        };
        let e = c / 2.0;
        let (l, w, h) = (r.long / 2.0, s.width / 2.0, s.height);
        for (x, y, z, in_ridge, in_groove) in [
            (0.0, 0.0, h / 2.0, true, false),
            (l - e, w - e, h - e, true, false),
            (-l + e, -w + e, h - e, true, false),
            // In the clearance: at the end, beside, above.
            (l + e, 0.0, h / 2.0, false, false),
            (0.0, w + e, h / 2.0, false, false),
            (0.0, 0.0, h + e, false, false),
            // In the material round it.
            (l + c + e, 0.0, h / 2.0, false, true),
            (0.0, -w - c - e, h / 2.0, false, true),
            (0.0, 0.0, h + c + e, false, true),
        ] {
            let p = at(x, y, z);
            assert_eq!(
                (ridged.inside(p), grooved.inside(p)),
                (in_ridge, in_groove),
                "{x} {y} {z} of {r:?}"
            );
        }
        // Nowhere nearer to a surface of the part than the least wall.
        let solid = Solid::new(part);
        let m = s.wall - 0.01;
        for i in 0..=20 {
            let x = (l + c + m) * (f64::from(i) / 10.0 - 1.0);
            for y in [-w - c - m, 0.0, w + c + m] {
                for z in [-m, 0.0, h + c + m] {
                    assert!(solid.inside(at(x, y, z)), "{x} {y} {z} of {r:?}");
                }
            }
        }
    }
    made
}

#[test]
fn a_solid_part_gets_one_groove_along_its_longest_side() {
    let part = make_box([10.0, 20.0, 0.0], [70.0, 50.0, 30.0]);
    for swap in [false, true] {
        let s = GrooveSettings { swap, ..GROOVE };
        let made = checked(&part, &level(15.0), &s);
        assert_eq!(made.pins, 1);
        let ridge = ridges(&part, &level(15.0), &s)[0];
        // 60 mm less the least wall and the clearance at both ends, in the middle across.
        assert!((ridge.long - (60.0 - 1.8)).abs() < 1e-6, "{ridge:?}");
        assert!((ridge.middle[0] - 40.0).abs() < 1e-6 && (ridge.middle[1] - 35.0).abs() < 1e-6);
        let (below, above) = (bounds(&made.below).unwrap(), bounds(&made.above).unwrap());
        if swap {
            assert_eq!((above[0][2], below[1][2]), (13.5, 15.0));
        } else {
            assert_eq!((below[1][2], above[0][2]), (16.5, 15.0));
        }
        // Each piece stays where it was.
        assert_eq!(
            (below[0], above[1]),
            ([10.0, 20.0, 0.0], [70.0, 50.0, 30.0])
        );
    }
    // A slanted cut.
    let n = [0.2f64, -0.3, 1.0];
    let l = dot(n, n).sqrt();
    let normal = n.map(|x| x / l);
    let offset = dot(normal, [40.0, 35.0, 15.0]);
    assert_eq!(checked(&part, &Plane { normal, offset }, &GROOVE).pins, 1);
}

#[test]
fn a_hollow_box_gets_one_groove_in_each_long_wall() {
    let long = hollow_box([120.0, 60.0, 30.0], 5.0);
    let made = checked(&long, &level(15.0), &GROOVE);
    assert_eq!(made.pins, 4);
    let found = ridges(&long, &level(15.0), &GROOVE);
    // The long walls first, in the middle of the 5 mm.
    for r in &found[..2] {
        assert!((r.long - (120.0 - 1.8)).abs() < 1e-6, "{r:?}");
        let y = r.middle[1].min(60.0 - r.middle[1]);
        assert!((y - 2.5).abs() < 1e-6, "{r:?}");
    }
    // Walls too short for a ridge three times as long as wide get none.
    let narrow = hollow_box([120.0, 11.0, 30.0], 4.0);
    let wide = GrooveSettings {
        clearance: 0.05,
        wall: 0.4,
        width: 3.0,
        ..GROOVE
    };
    assert_eq!(checked(&narrow, &level(15.0), &wide).pins, 2);
}

#[test]
fn a_part_too_thin_for_a_groove_is_cut_without() {
    for part in [
        hollow_box([60.0, 40.0, 30.0], 2.0),
        // Thick, but too low above the cut.
        make_box([0.0; 3], [60.0, 40.0, 17.0]),
        // Room for the width, not for three times that along it.
        make_box([0.0; 3], [5.0, 5.0, 30.0]),
    ] {
        let made = checked(&part, &level(15.0), &GROOVE);
        assert_eq!(made.pins, 0);
        assert_eq!(stats(&made.above).open_edges, 0);
    }
}

#[test]
fn a_plane_beside_the_part_and_wrong_groove_settings_are_said() {
    let part = make_box([0.0; 3], [30.0; 3]);
    assert!(
        silent(|c| cut(&part, &level(40.0), &GROOVE, c))
            .unwrap()
            .is_none()
    );
    for bad in [
        GrooveSettings {
            width: 0.0,
            ..GROOVE
        },
        GrooveSettings {
            height: f64::NAN,
            ..GROOVE
        },
        GrooveSettings {
            clearance: -1.0,
            ..GROOVE
        },
        GrooveSettings {
            wall: 0.0,
            ..GROOVE
        },
    ] {
        assert!(silent(|c| cut(&part, &level(15.0), &bad, c)).is_err());
    }
}
