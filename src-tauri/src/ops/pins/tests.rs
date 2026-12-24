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

const PINS: PinSettings = PinSettings {
    count: Some(2),
    spacing: 20.0,
    diameter: 4.0,
    length: 6.0,
    clearance: 0.15,
    square: false,
    wall: 1.0,
    swap: false,
};

const MID: Plane = Plane {
    normal: [0.0, 0.0, 1.0],
    offset: 15.0,
};

fn run(part: &Mesh, plane: &Plane, s: &PinSettings) -> PinnedCut {
    silent(|c| cut(part, plane, s, c))
        .unwrap()
        .expect("the plane crosses the part")
}

/// The area of the pin's outline, or its hole's.
fn outline_area(s: &PinSettings, hole: bool) -> f64 {
    let o = s.outline(hole, 0.0);
    (0..o.len())
        .map(|i| {
            let (a, b) = (o[i], o[(i + 1) % o.len()]);
            a[0] * b[1] - a[1] * b[0]
        })
        .sum::<f64>()
        / 2.0
}

/// The pieces hold the part's volume, plus the pins, less the holes.
fn adds_up(part: &Mesh, made: &PinnedCut, s: &PinSettings) {
    let n = made.pins as f64;
    let want = signed_volume(part) + n * outline_area(s, false) * s.length
        - n * outline_area(s, true) * (s.length + s.clearance);
    let got = signed_volume(&made.below) + signed_volume(&made.above);
    assert!((got - want).abs() < 1e-4 * want, "{got} against {want}");
}

#[test]
fn pins_and_holes_match_and_the_volume_adds_up() {
    let part = make_box([10.0, 20.0, 0.0], [60.0, 50.0, 30.0]);
    let slant = {
        let n = [0.2f64, -0.3, 1.0];
        let l = (n[0] * n[0] + n[1] * n[1] + n[2] * n[2]).sqrt();
        n.map(|x| x / l)
    };
    let through = dot(slant, [35.0, 35.0, 15.0]);
    for plane in [
        MID,
        Plane {
            normal: slant,
            offset: through,
        },
    ] {
        for square in [false, true] {
            for swap in [false, true] {
                for count in [Some(1), Some(4), None] {
                    let s = PinSettings {
                        square,
                        swap,
                        count,
                        ..PINS
                    };
                    let made = run(&part, &plane, &s);
                    assert!(made.pins >= count.unwrap_or(2), "{} pins", made.pins);
                    sound(&made.below, "below");
                    sound(&made.above, "above");
                    adds_up(&part, &made, &s);
                    // The pins stand out of the piece they are on, by their length.
                    let reach = |m: &Mesh, way: f64| {
                        m.positions
                            .as_chunks::<3>()
                            .0
                            .iter()
                            .map(|p| way * (dot(p.map(|x| x as f64), plane.normal) - plane.offset))
                            .fold(f64::NEG_INFINITY, f64::max)
                    };
                    let out = if swap {
                        reach(&made.above, -1.0)
                    } else {
                        reach(&made.below, 1.0)
                    };
                    assert!((out - s.length).abs() < 1e-4, "{out}");
                }
            }
        }
    }
}

/// The least distance between the pin's side and the hole's, measured on the meshes made: from each
/// corner of either to the other's sides, seen along the axis.
#[test]
fn a_pin_has_exactly_the_clearance_asked_for() {
    let part = make_box([0.0; 3], [30.0, 30.0, 30.0]);
    for square in [false, true] {
        for clearance in [0.05, 0.2, 0.35] {
            let s = PinSettings {
                square,
                clearance,
                count: Some(1),
                ..PINS
            };
            let made = run(&part, &MID, &s);
            let ring = |m: &Mesh, at: f64| -> Vec<[f64; 2]> {
                let mut ps: Vec<[f64; 2]> = m
                    .positions
                    .as_chunks::<3>()
                    .0
                    .iter()
                    .filter(|p| (p[2] as f64 - at).abs() < 1e-4)
                    .map(|p| [p[0] as f64, p[1] as f64])
                    .collect();
                let n = ps.len() as f64;
                let c = ps
                    .iter()
                    .fold([0.0; 2], |c, p| [c[0] + p[0] / n, c[1] + p[1] / n]);
                ps.sort_by(|a, b| {
                    (a[1] - c[1])
                        .atan2(a[0] - c[0])
                        .total_cmp(&(b[1] - c[1]).atan2(b[0] - c[0]))
                });
                ps
            };
            let pin = ring(&made.below, 15.0 + s.length);
            let hole = ring(&made.above, 15.0 + s.length + clearance);
            assert_eq!(pin.len(), if square { 4 } else { 48 });
            assert_eq!(hole.len(), pin.len());
            let gap = |from: &[[f64; 2]], to: &[[f64; 2]]| {
                from.iter()
                    .map(|p| distance_from_axis_to(to, *p))
                    .fold(f64::INFINITY, f64::min)
            };
            let least = gap(&pin, &hole).min(gap(&hole, &pin));
            assert!(
                (least - clearance).abs() < 1e-5,
                "{least} against {clearance}"
            );
        }
    }
}

fn distance_from_axis_to(ring: &[[f64; 2]], p: [f64; 2]) -> f64 {
    (0..ring.len())
        .map(|i| {
            let (a, b) = (ring[i], ring[(i + 1) % ring.len()]);
            distance_from_axis(&[
                [a[0] - p[0], a[1] - p[1], 0.0],
                [b[0] - p[0], b[1] - p[1], 0.0],
            ])
        })
        .fold(f64::INFINITY, f64::min)
}

#[test]
fn a_pin_that_would_break_a_wall_is_left_out() {
    // Walls of 0.5 mm: nothing fits, and the pieces are the plain cut.
    let thin = hollow_box([40.0, 40.0, 30.0], 0.5);
    let made = run(&thin, &MID, &PINS);
    assert_eq!((made.pins, made.left_out), (0, 2));
    sound(&made.below, "thin below");
    sound(&made.above, "thin above");
    adds_up(&thin, &made, &PINS);
    // Walls of 8 mm: the pins go in the walls, never into the cavity.
    let thick = hollow_box([60.0, 60.0, 30.0], 8.0);
    let s = PinSettings {
        count: Some(4),
        ..PINS
    };
    let made = run(&thick, &MID, &s);
    assert_eq!((made.pins, made.left_out), (4, 0));
    sound(&made.below, "thick below");
    sound(&made.above, "thick above");
    adds_up(&thick, &made, &s);
    // A part too low for the hole, though wide enough.
    let low = make_box([0.0; 3], [40.0, 40.0, 20.0]);
    let made = run(&low, &MID, &PINS);
    assert_eq!((made.pins, made.left_out), (0, 2));
    // Turned round, the pins point into the deep side.
    assert_eq!(run(&low, &MID, &PinSettings { swap: true, ..PINS }).pins, 2);
    // More than the section has room for.
    let made = run(
        &make_box([0.0; 3], [14.0, 7.0, 30.0]),
        &MID,
        &PinSettings {
            count: Some(5),
            ..PINS
        },
    );
    assert_eq!(made.pins + made.left_out, 5);
    assert!((1..5).contains(&made.pins));
}

#[test]
fn a_plane_beside_the_part_and_wrong_settings_are_said() {
    let part = make_box([0.0; 3], [30.0; 3]);
    let beside = Plane {
        normal: [0.0, 0.0, 1.0],
        offset: 40.0,
    };
    assert!(silent(|c| cut(&part, &beside, &PINS, c)).unwrap().is_none());
    for bad in [
        PinSettings {
            count: Some(0),
            ..PINS
        },
        PinSettings {
            diameter: f64::NAN,
            ..PINS
        },
        PinSettings {
            clearance: -1.0,
            ..PINS
        },
    ] {
        assert!(silent(|c| cut(&part, &MID, &bad, c)).is_err());
    }
    assert!(stats(&part).volume > 0.0);
}
