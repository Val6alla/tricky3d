//! Repair › Clean jagged seams, and Extended repair after it.

mod common;

use std::f64::consts::TAU;
use std::sync::atomic::AtomicBool;

use common::repaired;
use tricky3d_lib::mesh::{Mesh, MeshStats, Welder, make_box, stats};
use tricky3d_lib::ops::concat;
use tricky3d_lib::repair::defaults::EXTENDED_ID;
use tricky3d_lib::repair::seams::{SeamParams, run};
use tricky3d_lib::repair::{Control, Outcome, shape, tritri};

type P3 = [f64; 3];

fn clean(mesh: &Mesh, limit: f64) -> Outcome {
    let never = AtomicBool::new(false);
    run(
        mesh,
        &SeamParams { limit },
        &mut Control::new(&never, |_| {}),
    )
    .unwrap()
}

fn joined(parts: &[Mesh]) -> Mesh {
    concat(&parts.iter().collect::<Vec<_>>()).unwrap()
}

/// The mesh with every point put through `f`.
fn placed(mut mesh: Mesh, f: impl Fn(P3) -> P3) -> Mesh {
    for p in mesh.positions.as_chunks_mut::<3>().0 {
        *p = f(p.map(f64::from)).map(|x| x as f32);
    }
    mesh
}

/// A box with `n[k]` rows of quads along each axis, facing out.
fn grid_box(lo: P3, hi: P3, n: [usize; 3]) -> Mesh {
    let mut w = Welder::new(0);
    for a in 0..3 {
        let (b, c) = ((a + 1) % 3, (a + 2) % 3);
        for (side, at) in [(false, lo[a]), (true, hi[a])] {
            let point = |i: usize, j: usize| {
                let mut p = [0.0; 3];
                p[a] = at;
                p[b] = lo[b] + (hi[b] - lo[b]) * i as f64 / n[b] as f64;
                p[c] = lo[c] + (hi[c] - lo[c]) * j as f64 / n[c] as f64;
                p.map(|x| x as f32)
            };
            for i in 0..n[b] {
                for j in 0..n[c] {
                    let q = [
                        point(i, j),
                        point(i + 1, j),
                        point(i + 1, j + 1),
                        point(i, j + 1),
                    ];
                    let q = if side { q } else { [q[0], q[3], q[2], q[1]] };
                    w.triangle(q[0], q[1], q[2]);
                    w.triangle(q[0], q[2], q[3]);
                }
            }
        }
    }
    w.finish().unwrap()
}

/// An upright cylinder of `n` sides and `rows` rows round (x, y), facing out.
fn post(x: f64, y: f64, radius: f64, z: [f64; 2], n: usize, rows: usize) -> Mesh {
    let mut w = Welder::new(0);
    let point = |i: usize, j: usize| {
        let a = TAU * (i % n) as f64 / n as f64;
        let h = z[0] + (z[1] - z[0]) * j as f64 / rows as f64;
        [x + radius * a.cos(), y + radius * a.sin(), h].map(|v| v as f32)
    };
    let [bottom, top] = z.map(|h| [x, y, h].map(|v| v as f32));
    for i in 0..n {
        for j in 0..rows {
            let q = [
                point(i, j),
                point(i + 1, j),
                point(i + 1, j + 1),
                point(i, j + 1),
            ];
            w.triangle(q[0], q[1], q[2]);
            w.triangle(q[0], q[2], q[3]);
        }
        w.triangle(bottom, point(i + 1, 0), point(i, 0));
        w.triangle(top, point(i, rows), point(i + 1, rows));
    }
    w.finish().unwrap()
}

/// A wall 60 mm wide, 6 mm thick and 40 mm high, its front at y = 0, slightly bumpy as scans and exports are.
fn wall() -> Mesh {
    let mesh = grid_box([0.0, 0.0, 0.0], [60.0, 6.0, 40.0], [30, 3, 20]);
    placed(mesh, |[x, y, z]| {
        let bump = if y.abs() < 1e-6 {
            0.05 * (x * 0.9).sin() * (z * 0.7).cos()
        } else {
            0.0
        };
        [x, y + bump, z]
    })
}

/// The part of the outer surface's facets that lean against `wall`'s front by more than 5 degrees within its face,
/// where the post stands: the teeth.
fn teeth(mesh: &Mesh, x: [f64; 2], z: [f64; 2]) -> f64 {
    let mut worst = 0.0f64;
    for t in mesh.indices.as_chunks::<3>().0 {
        let p = t.map(|v| {
            let at = 3 * v as usize;
            [0, 1, 2].map(|k| f64::from(mesh.positions[at + k]))
        });
        let middle = [0, 1, 2].map(|k| p.iter().map(|q| q[k]).sum::<f64>() / 3.0);
        if middle[1].abs() > 0.09
            || middle[0] < x[0]
            || middle[0] > x[1]
            || middle[2] < z[0]
            || middle[2] > z[1]
        {
            continue;
        }
        let e = [1, 2].map(|i| [0, 1, 2].map(|k| p[i][k] - p[0][k]));
        let n = [
            e[0][1] * e[1][2] - e[0][2] * e[1][1],
            e[0][2] * e[1][0] - e[0][0] * e[1][2],
            e[0][0] * e[1][1] - e[0][1] * e[1][0],
        ];
        let l = n.iter().map(|v| v * v).sum::<f64>().sqrt();
        if l > 1e-6 {
            worst = worst.max((-n[1] / l).clamp(-1.0, 1.0).acos().to_degrees());
        }
    }
    worst
}

/// The area of the triangles the cleaning marked.
fn marked_area(mesh: &Mesh, marked: &[u32]) -> f64 {
    let mut some = mesh.clone();
    some.indices = marked
        .iter()
        .flat_map(|&t| mesh.indices.as_chunks::<3>().0[t as usize])
        .collect();
    stats(&some).area
}

/// Cleans at 0.1 mm and repairs: one closed body whose volume is the plain repair's within moved area × limit, with
/// nothing loose. Answers (what was cleaned, the repaired part with and without cleaning).
fn cleaned_and_repaired(parts: &[Mesh]) -> (Outcome, Mesh, Mesh) {
    let input = joined(parts);
    let out = clean(&input, 0.1);
    assert!(out.changed, "{}", out.message);
    let (after, plain) = (
        repaired(&out.mesh, EXTENDED_ID),
        repaired(&input, EXTENDED_ID),
    );
    let never = AtomicBool::new(false);
    let crossing = tritri::intersecting_pairs(&after, &mut Control::new(&never, |_| {})).unwrap();
    let (s, p): (MeshStats, MeshStats) = (stats(&after), stats(&plain));
    assert_eq!(
        (s.open_edges, s.non_manifold_edges, crossing.len(), s.shells),
        (0, 0, 0, 1)
    );
    let most = marked_area(&input, out.select.as_ref().unwrap()) * 0.1;
    assert!(
        (s.volume - p.volume).abs() < most,
        "volume {} against {}, more than {most}",
        s.volume,
        p.volume
    );
    let check = shape::check(&input, &after, &mut Control::new(&never, |_| {})).unwrap();
    assert!(check.loose.is_empty(), "{:?}", check.summary);
    (out, after, plain)
}

#[test]
fn a_flat_post_in_a_wall_leaves_no_teeth() {
    let flat = grid_box([20.0, 0.03, 5.0], [30.0, 4.0, 45.0], [7, 3, 25]);
    let (out, after, plain) = cleaned_and_repaired(&[wall(), flat]);
    assert!(
        out.message.starts_with("Moved ") && out.message.contains(" by at most 0."),
        "{}",
        out.message
    );
    let (x, z) = ([19.5, 30.5], [4.5, 38.0]);
    let (clean, jagged) = (teeth(&after, x, z), teeth(&plain, x, z));
    println!("worst facet {jagged:.1}° without, {clean:.1}° with");
    assert!(
        clean < 3.0 && jagged > 2.0 * clean,
        "{clean} against {jagged}"
    );
}

/// The next row of points on the post's sides lies nearer than its rim sinks, so the sides fold over in the wall.
#[test]
fn a_post_with_fine_sides_leaves_no_ridge_along_its_rim() {
    let fine = grid_box([20.0, 0.03, 5.0], [30.0, 4.0, 45.0], [20, 80, 80]);
    let (_, after, _) = cleaned_and_repaired(&[wall(), fine]);
    let worst = teeth(&after, [19.5, 30.5], [4.5, 38.0]);
    assert!(worst < 3.0, "{worst}");
}

#[test]
fn a_round_post_and_a_tilted_one_join_the_wall_closed() {
    // Its front line runs 0.03 mm in front of the wall.
    let round = post(30.0, 2.97, 3.0, [5.0, 45.0], 48, 20);
    cleaned_and_repaired(&[wall(), round]);
    let (s, c) = 0.3f64.to_radians().sin_cos();
    let tilted = placed(
        grid_box([20.0, 0.0, 5.0], [30.0, 4.0, 45.0], [7, 3, 25]),
        |[x, y, z]| [x, y * c - (z - 25.0) * s, y * s + (z - 25.0) * c + 25.0],
    );
    cleaned_and_repaired(&[wall(), tilted]);
}

#[test]
fn a_body_with_a_hole_is_cleaned_too() {
    let mut open = grid_box([20.0, 0.03, 5.0], [30.0, 4.0, 45.0], [7, 3, 25]);
    // Two triangles gone from its buried back.
    let back = open
        .indices
        .as_chunks::<3>()
        .0
        .iter()
        .position(|t| t.iter().all(|&v| open.positions[3 * v as usize + 1] == 4.0))
        .unwrap();
    open.indices.drain(3 * back..3 * back + 6);
    assert!(stats(&open).open_edges > 0);
    let input = joined(&[wall(), open]);
    let out = clean(&input, 0.1);
    assert!(out.changed);
    assert_eq!(out.mesh.indices, input.indices);
    let s = stats(&repaired(&out.mesh, EXTENDED_ID));
    assert_eq!((s.open_edges, s.non_manifold_edges, s.shells), (0, 0, 1));
}

#[test]
fn nothing_moves_where_nothing_nearly_coincides() {
    let flat = |y: f64| grid_box([20.0, y, 5.0], [30.0, y + 4.0, 45.0], [7, 3, 25]);
    // One body; a repaired part.
    for one in [
        wall(),
        repaired(&joined(&[wall(), flat(0.03)]), EXTENDED_ID),
    ] {
        let out = clean(&one, 0.1);
        assert!(!out.changed && out.mesh == one);
        assert!(
            out.message.contains("Use this before the repair"),
            "{}",
            out.message
        );
    }
    // Far apart, a plate too thin to sink into, and a letter raised by more than the limit.
    let thin = grid_box([0.0, 0.0, 0.0], [60.0, 0.25, 40.0], [30, 1, 20]);
    let letter = grid_box([20.0, -0.3, 10.0], [30.0, 1.0, 20.0], [5, 2, 5]);
    for parts in [[wall(), flat(20.0)], [thin, flat(0.03)], [wall(), letter]] {
        let input = joined(&parts);
        let out = clean(&input, 0.1);
        assert!(
            !out.changed && out.mesh == input && out.select.is_none(),
            "{}",
            out.message
        );
    }
}

/// Each of these came loose, folded over or got a groove when every close point sank.
#[test]
fn nothing_moves_where_sinking_would_do_harm() {
    let limit = 0.1;
    // Two boxes side by side with level tops: only the rim of the small one is near the large one.
    let level = [
        grid_box([0.0, 0.0, 0.0], [60.0, 6.0, 40.0], [30, 3, 20]),
        grid_box([60.0, 0.0, 0.0], [80.0, 6.0, 40.0], [1, 1, 1]),
    ];
    // A plate thinner than the push, on the wall's front: it would come out behind itself.
    let plate = [
        wall(),
        grid_box([20.0, 0.03, 5.0], [30.0, 0.13, 45.0], [7, 1, 25]),
    ];
    // Under the surface of a wall that is inside out is outside it.
    let turned = [
        common::inside_out(wall()),
        common::inside_out(grid_box([20.0, 0.03, 5.0], [30.0, 4.0, 45.0], [7, 3, 25])),
    ];
    for parts in [&level[..], &plate, &turned] {
        let input = joined(parts);
        let out = clean(&input, limit);
        assert!(!out.changed && out.mesh == input, "{}", out.message);
    }
}

/// A knob that stands on the post's front only just reaches into it: with the post sunk it would hang in the air.
#[test]
fn a_body_that_stands_on_a_sunk_one_stays_held() {
    let post = grid_box([20.0, 0.0, 5.0], [30.0, 4.0, 38.0], [7, 3, 16]);
    let front = grid_box([0.0, 0.06, 0.0], [60.0, 6.0, 40.0], [30, 3, 20]);
    let knob = grid_box([24.0, -2.0, 20.0], [26.0, 0.04, 22.0], [2, 2, 2]);
    let out = clean(&joined(&[front, post, knob]), 0.1);
    let s = stats(&repaired(&out.mesh, EXTENDED_ID));
    assert_eq!(
        (s.open_edges, s.non_manifold_edges, s.shells),
        (0, 0, 1),
        "{}",
        out.message
    );
}

#[test]
fn a_letter_lower_than_the_limit_sinks() {
    let letter = make_box([20.0, -0.05, 10.0], [30.0, 1.0, 20.0]);
    let input = joined(&[
        grid_box([0.0, 0.0, 0.0], [60.0, 6.0, 40.0], [1, 1, 1]),
        letter,
    ]);
    let out = clean(&input, 0.1);
    assert!(out.changed);
    let s = stats(&repaired(&out.mesh, EXTENDED_ID));
    assert!((s.volume - 60.0 * 6.0 * 40.0).abs() < 0.01, "{}", s.volume);
}

#[test]
fn cancel_stops_it() {
    let input = joined(&[
        wall(),
        grid_box([20.0, 0.03, 5.0], [30.0, 4.0, 45.0], [7, 3, 25]),
    ]);
    let now = AtomicBool::new(true);
    assert!(
        run(
            &input,
            &SeamParams { limit: 0.1 },
            &mut Control::new(&now, |_| {})
        )
        .is_err()
    );
}

/// TRICKY3D_MODEL: what cleaning at TRICKY3D_LIMIT (0.1) moves, and Extended repair with and without it, as one JSON
/// line in TRICKY3D_REPORT.
#[test]
#[ignore]
fn seams_on_a_model() {
    let (Ok(path), Ok(report)) = (
        std::env::var("TRICKY3D_MODEL"),
        std::env::var("TRICKY3D_REPORT"),
    ) else {
        return;
    };
    let limit = std::env::var("TRICKY3D_LIMIT").map_or(0.1, |s| s.parse().unwrap());
    let never = AtomicBool::new(false);
    let imported = tricky3d_lib::formats::import_file(
        std::path::Path::new(&path),
        false,
        &mut tricky3d_lib::progress::Progress::silent(),
    )
    .unwrap();
    let parts: Vec<Mesh> = imported
        .parts
        .into_iter()
        .map(|p| {
            p.matrix
                .map_or(p.mesh.clone(), |m| tricky3d_lib::mesh::bake(&p.mesh, &m))
        })
        .collect();
    let input = joined(&parts);
    let clock = std::time::Instant::now();
    let out = clean(&input, limit);
    let ms = clock.elapsed().as_millis();
    let tell = |from: &Mesh, m: &Mesh| {
        let s = stats(m);
        let c = shape::check(from, m, &mut Control::new(&never, |_| {})).unwrap();
        let crossings = tritri::intersecting_pairs(m, &mut Control::new(&never, |_| {}))
            .unwrap()
            .len();
        serde_json::json!({ "triangles": m.triangle_count(), "shells": s.shells, "open": s.open_edges, "nonManifold": s.non_manifold_edges,
            "crossings": crossings, "volume": s.volume, "area": s.area, "alarm": c.alarming,
            "loose": c.loose.iter().map(|l| serde_json::json!({ "volume": l.volume, "bounds": l.bounds })).collect::<Vec<_>>(), "summary": c.summary })
    };
    let marked = out.select.as_ref().map_or(0.0, |s| marked_area(&input, s));
    let mut line = serde_json::json!({ "message": out.message, "ms": ms, "triangles": input.triangle_count(), "markedArea": marked });
    if std::env::var("TRICKY3D_ONLY_CLEAN").is_err() && out.changed {
        if std::env::var("TRICKY3D_ONLY_WITH").is_err() {
            line["without"] = tell(&input, &repaired(&input, EXTENDED_ID));
        }
        line["with"] = tell(&input, &repaired(&out.mesh, EXTENDED_ID));
        line["withFromCleaned"] =
            tell(&out.mesh, &repaired(&out.mesh, EXTENDED_ID))["loose"].clone();
    }
    std::fs::write(report, line.to_string()).unwrap();
}
