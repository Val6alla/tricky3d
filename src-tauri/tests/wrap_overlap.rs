//! Extended repair on one part made of many closed, outward-facing shells that overlap heavily,
//! like a CAD model whose parts were joined with Merge parts: cylinders through boxes, angled
//! plates through cylinders, coaxial cylinders of the same radius over the same length, and caps
//! lying in one plane. Wrap part surface must turn it into one closed shell.

mod common;

use std::f64::consts::TAU;
use std::time::{Duration, Instant};

use serde_json::{Map, Value, json};
use tricky3d_lib::bundle::{BlobRef, Bundle, OutMesh, decode, encode_with_extra};
use tricky3d_lib::jobs::{self, RepairJobs};
use tricky3d_lib::mesh::{Mesh, Welder, stats};
use tricky3d_lib::ops::concat;
use tricky3d_lib::repair::ActionId;
use tricky3d_lib::repair::defaults::{EXTENDED_ID, builtin_script};

type P3 = [f64; 3];

fn sub(a: P3, b: P3) -> P3 {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

fn cross(a: P3, b: P3) -> P3 {
    [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ]
}

fn unit(a: P3) -> P3 {
    let n = (a[0] * a[0] + a[1] * a[1] + a[2] * a[2]).sqrt();
    a.map(|x| x / n)
}

fn f32s(p: P3) -> [f32; 3] {
    p.map(|x| x as f32)
}

/// A closed cylinder from `a` to `b` facing out: `segments` round, `rows` along, the caps fanned
/// from their centres, the ring starting at angle `phase`.
fn cylinder(a: P3, b: P3, radius: f64, segments: usize, rows: usize, phase: f64) -> Mesh {
    let d = sub(b, a);
    let axis = unit(d);
    let helper = if axis[0].abs() < 0.9 {
        [1.0, 0.0, 0.0]
    } else {
        [0.0, 1.0, 0.0]
    };
    let u = unit(cross(axis, helper));
    let v = cross(axis, u);
    let point = |i: usize, j: usize| -> [f32; 3] {
        let t = i as f64 / rows as f64;
        let angle = phase + TAU * (j % segments) as f64 / segments as f64;
        let (s, c) = angle.sin_cos();
        f32s([0, 1, 2].map(|k| a[k] + d[k] * t + radius * (c * u[k] + s * v[k])))
    };
    let mut w = Welder::new(0);
    for i in 0..rows {
        for j in 0..segments {
            let (p, q, r, s) = (
                point(i, j),
                point(i, j + 1),
                point(i + 1, j + 1),
                point(i + 1, j),
            );
            w.triangle(p, q, r);
            w.triangle(p, r, s);
        }
    }
    let (bottom, top) = (f32s(a), f32s(b));
    for j in 0..segments {
        w.triangle(bottom, point(0, j + 1), point(0, j));
        w.triangle(top, point(rows, j), point(rows, j + 1));
    }
    w.finish().unwrap()
}

/// A closed box with half-sizes `half` and `n` × `n` quads per face, turned by `degrees` about
/// `axis` and centred at `center`, facing out.
fn slab(center: P3, half: P3, axis: P3, degrees: f64, n: usize) -> Mesh {
    let k = unit(axis);
    let (s, c) = degrees.to_radians().sin_cos();
    // Rodrigues' rotation: proper, so the faces keep facing out.
    let turn = |p: P3| -> P3 {
        let kxp = cross(k, p);
        let kdp = k[0] * p[0] + k[1] * p[1] + k[2] * p[2];
        [0, 1, 2].map(|i| p[i] * c + kxp[i] * s + k[i] * kdp * (1.0 - c))
    };
    let place = |p: P3| {
        let r = turn([p[0] * half[0], p[1] * half[1], p[2] * half[2]]);
        f32s([r[0] + center[0], r[1] + center[1], r[2] + center[2]])
    };
    let lerp = |i: usize| -1.0 + 2.0 * i as f64 / n as f64;
    let mut w = Welder::new(0);
    for a in 0..3 {
        let (b, cc) = ((a + 1) % 3, (a + 2) % 3);
        for side in [-1.0, 1.0] {
            for i in 0..n {
                for j in 0..n {
                    let corner = |di: usize, dj: usize| -> [f32; 3] {
                        let mut p = [0.0; 3];
                        p[a] = side;
                        p[b] = lerp(i + di);
                        p[cc] = lerp(j + dj);
                        place(p)
                    };
                    let (p, q, r, t) = (corner(0, 0), corner(1, 0), corner(1, 1), corner(0, 1));
                    if side > 0.0 {
                        w.triangle(p, q, r);
                        w.triangle(p, r, t);
                    } else {
                        w.triangle(p, r, q);
                        w.triangle(p, t, r);
                    }
                }
            }
        }
    }
    w.finish().unwrap()
}

/// A made-up machine on a pedestal, built from cylinders and slabs: 25 closed shells that overlap
/// each other.
/// `detail` scales every segment and row count (1.0: about 560k triangles).
fn synthetic_gun(detail: f64) -> Vec<Mesh> {
    let n = |count: usize| ((count as f64 * detail).round() as usize).max(3);
    let rows = |count: usize| ((count as f64 * detail).round() as usize).max(1);
    let x = [1.0, 0.0, 0.0];
    let y = [0.0, 1.0, 0.0];
    let z = [0.0, 0.0, 1.0];
    let mut parts = vec![
        // Pedestal: the column and its flange share the bottom plane.
        cylinder(
            [0.0, 0.0, 0.0],
            [0.0, 0.0, 40.0],
            6.0,
            n(720),
            rows(40),
            0.0,
        ),
        cylinder([0.0, 0.0, 0.0], [0.0, 0.0, 3.0], 14.0, n(720), rows(2), 0.0),
        // Column head and the trunnion tube through it, with a cap over each tube end.
        cylinder(
            [0.0, 0.0, 38.0],
            [0.0, 0.0, 44.0],
            7.0,
            n(720),
            rows(6),
            0.01,
        ),
        cylinder(
            [-12.0, 0.0, 41.0],
            [12.0, 0.0, 41.0],
            3.0,
            n(512),
            rows(48),
            0.0,
        ),
        cylinder(
            [-13.0, 0.0, 41.0],
            [-10.0, 0.0, 41.0],
            3.5,
            n(512),
            rows(4),
            0.0,
        ),
        cylinder(
            [10.0, 0.0, 41.0],
            [13.0, 0.0, 41.0],
            3.5,
            n(512),
            rows(4),
            0.0,
        ),
        // Cradle.
        slab([0.0, 0.0, 44.5], [5.0, 4.0, 3.0], z, 0.0, n(40)),
        // Barrel, jacket, and a spring sleeve of the jacket's radius over part of its length:
        // their round faces lie exactly on each other there.
        cylinder(
            [-40.0, 0.0, 46.0],
            [50.0, 0.0, 46.0],
            1.2,
            n(256),
            rows(300),
            0.0,
        ),
        cylinder(
            [-8.0, 0.0, 46.0],
            [25.0, 0.0, 46.0],
            2.0,
            n(256),
            rows(80),
            0.0,
        ),
        cylinder(
            [-8.0, 0.0, 46.0],
            [10.0, 0.0, 46.0],
            2.0,
            n(256),
            rows(40),
            0.0,
        ),
        cylinder(
            [48.0, 0.0, 46.0],
            [54.0, 0.0, 46.0],
            1.8,
            n(256),
            rows(12),
            0.0,
        ),
        // Ammo drum, slightly tilted, through the jacket and the cradle, with its hub.
        cylinder(
            [0.5, 0.0, 47.0],
            [0.0, 0.3, 51.5],
            7.0,
            n(720),
            rows(8),
            0.0,
        ),
        cylinder(
            [0.45, 0.0, 46.5],
            [-0.05, 0.33, 52.5],
            2.0,
            n(128),
            rows(6),
            0.0,
        ),
        // Shield: a tilted main plate the barrel passes through, two wings and a top lip.
        slab([-6.0, 0.0, 52.0], [0.4, 20.0, 14.0], y, 8.0, n(60)),
        slab([-3.0, 21.0, 52.0], [0.4, 6.0, 14.0], z, 30.0, n(40)),
        slab([-3.0, -21.0, 52.0], [0.4, 6.0, 14.0], z, -30.0, n(40)),
        slab([-4.5, 0.0, 65.5], [2.0, 20.5, 0.4], x, 0.0, n(40)),
        // Shoulder rest arms and pads, and a handle through each pad.
        cylinder(
            [-4.0, 3.0, 44.0],
            [-18.0, 7.0, 40.0],
            0.8,
            n(96),
            rows(30),
            0.0,
        ),
        cylinder(
            [-4.0, -3.0, 44.0],
            [-18.0, -7.0, 40.0],
            0.8,
            n(96),
            rows(30),
            0.0,
        ),
        slab([-18.0, 7.0, 40.0], [1.0, 2.5, 3.0], z, 20.0, n(20)),
        slab([-18.0, -7.0, 40.0], [1.0, 2.5, 3.0], z, -20.0, n(20)),
        cylinder(
            [-18.0, 4.0, 37.0],
            [-18.0, 4.0, 43.0],
            0.5,
            n(64),
            rows(10),
            0.0,
        ),
        cylinder(
            [-18.0, -4.0, 37.0],
            [-18.0, -4.0, 43.0],
            0.5,
            n(64),
            rows(10),
            0.0,
        ),
        // Sight bar on the jacket, and the elevation arc on the column head.
        slab([8.0, 0.0, 48.2], [6.0, 0.3, 0.6], z, 0.0, n(30)),
        slab([0.0, -6.5, 41.0], [4.0, 0.5, 4.0], y, 15.0, n(30)),
    ];
    parts.shrink_to_fit();
    parts
}

fn joined(parts: &[Mesh]) -> Mesh {
    let refs: Vec<&Mesh> = parts.iter().collect();
    concat(&refs).unwrap()
}

/// A repair_run request as the window sends it: run `actions` on `mesh`, nothing selected.
fn run_request(job: u64, label: &str, actions: Value, mesh: &Mesh) -> Bundle {
    let mut meta = Map::new();
    meta.insert("job".into(), json!(job));
    meta.insert("label".into(), json!(label));
    meta.insert("actions".into(), actions);
    meta.insert("withStatus".into(), json!(true));
    let out = [OutMesh {
        info: Map::new(),
        positions: &mesh.positions,
        indices: &mesh.indices,
        edges: None,
    }];
    decode(&encode_with_extra(
        &meta,
        &out,
        &[vec![("selection", BlobRef::U32(&[]))]],
    ))
    .unwrap()
}

/// Runs Extended repair on `mesh` through repair_run, as the window sends it: the result mesh,
/// each action's report, and whether the run changed anything.
fn extended_repair(mesh: &Mesh) -> (Mesh, Vec<Value>, bool) {
    let script = builtin_script(EXTENDED_ID).unwrap();
    let request = run_request(1, &script.name, json!(script.actions), mesh);
    let bytes = jobs::repair_run(request, &RepairJobs::default(), &mut |_| {}).unwrap();
    let mut answer = decode(&bytes).unwrap();
    let changed = answer.meta["changed"] == true;
    let reports = answer.meta["reports"].as_array().unwrap().clone();
    let result = answer.meshes.remove(0).mesh;
    (
        if changed { result } else { mesh.clone() },
        reports,
        changed,
    )
}

fn report<'a>(reports: &'a [Value], action: &str) -> &'a Value {
    reports.iter().find(|r| r["action"] == action).unwrap()
}

fn assert_parts_are_closed_and_outward(parts: &[Mesh]) {
    for (i, part) in parts.iter().enumerate() {
        let s = stats(part);
        assert_eq!(
            (s.shells, s.open_edges, s.non_manifold_edges),
            (1, 0, 0),
            "part {i}"
        );
        assert!(s.volume > 0.0, "part {i} faces in: {}", s.volume);
    }
}

fn assert_wrapped_into_one_shell(parts: &[Mesh]) -> (Mesh, Vec<Value>) {
    assert_parts_are_closed_and_outward(parts);
    let input = joined(parts);
    assert_eq!(stats(&input).shells as usize, parts.len());
    let (out, reports, changed) = extended_repair(&input);
    let wrap = report(&reports, "wrap_part_surface");
    assert_eq!(
        wrap["warnings"],
        json!([]),
        "Wrap part surface: {}",
        wrap["message"]
    );
    assert!(changed);
    let s = stats(&out);
    assert_eq!(
        (s.shells, s.open_edges, s.non_manifold_edges),
        (1, 0, 0),
        "{reports:#?}"
    );
    let largest = parts.iter().map(|p| stats(p).volume).fold(0.0, f64::max);
    let sum: f64 = parts.iter().map(|p| stats(p).volume).sum();
    assert!(
        s.volume > largest && s.volume < sum,
        "volume {} not in {largest}..{sum}",
        s.volume
    );
    (out, reports)
}

#[test]
fn overlapping_closed_shells_in_one_part_wrap_into_one_shell() {
    let parts = synthetic_gun(0.1);
    assert_eq!(parts.len(), 25);
    assert_wrapped_into_one_shell(&parts);
}

/// Cancel in the middle of Wrap part surface, at several of its steps: the run fails with exactly
/// "cancelled" (the window then keeps its working copy as it was), stops within a second in a
/// release build, and leaves nothing registered. Each step reports its name, so the progress
/// dialog can show it.
#[test]
fn cancelling_in_the_middle_of_wrap_stops_within_a_second() {
    let input = joined(&synthetic_gun(0.1));
    let wrap = json!([{ "type": "wrap_part_surface", "enabled": true, "params": {} }]);
    // Debug builds run the same checks some tens of times slower.
    let limit = if cfg!(debug_assertions) {
        Duration::from_secs(20)
    } else {
        Duration::from_secs(1)
    };
    let mut seen: Vec<String> = Vec::new();
    for (job, stage) in [
        "Splitting the triangles where they cross",
        "Telling inside from outside",
        "Building the outer surface",
        "Rounding to the grid",
        "Wrapping the crossings left again",
    ]
    .into_iter()
    .enumerate()
    {
        let jobs = RepairJobs::default();
        let job = job as u64 + 1;
        let mut pressed: Option<Instant> = None;
        let result = jobs::repair_run(
            run_request(job, "Wrap part surface", wrap.clone(), &input),
            &jobs,
            &mut |p| {
                if let Some(d) = &p.detail
                    && !seen.contains(d)
                {
                    seen.push(d.clone());
                }
                if pressed.is_none() && p.detail.as_deref() == Some(stage) {
                    pressed = Some(Instant::now());
                    jobs.cancel(job);
                }
            },
        );
        let stopped = pressed.expect(stage).elapsed();
        assert_eq!(result.err().as_deref(), Some("cancelled"), "{stage}");
        assert!(stopped < limit, "{stage}: stopped after {stopped:?}");
        assert!(jobs.is_idle());
    }
    assert!(
        seen.iter().any(|d| d == "Closing and orienting the shells"),
        "{seen:?}"
    );
    // Not cancelled, the same run finishes and changes the part.
    let jobs = RepairJobs::default();
    let bytes = jobs::repair_run(
        run_request(9, "Wrap part surface", wrap, &input),
        &jobs,
        &mut |_| {},
    )
    .unwrap();
    assert_eq!(decode(&bytes).unwrap().meta["changed"], true);
}

/// The full-size model (25 shells, about 560k triangles), with timings:
/// `cargo test --release --test wrap_overlap -- --ignored --nocapture`. Set
/// TRICKY3D_SYNTHETIC_OUT to a .stl path to also write the model there, for trying it in the app.
#[test]
#[ignore]
fn overlapping_closed_shells_full_size() {
    let parts = synthetic_gun(1.0);
    let input = joined(&parts);
    let triangles = input.triangle_count();
    eprintln!("{} shells, {triangles} triangles", parts.len());
    assert!(triangles >= 500_000);
    if let Ok(path) = std::env::var("TRICKY3D_SYNTHETIC_OUT") {
        let named = [tricky3d_lib::formats::NamedMesh {
            name: "synthetic gun",
            mesh: &input,
        }];
        tricky3d_lib::formats::export_file(
            std::path::Path::new(&path),
            tricky3d_lib::formats::ExportFormat::StlBinary,
            &named,
        )
        .unwrap();
        eprintln!("wrote {path}");
    }
    let started = Instant::now();
    let (out, reports) = assert_wrapped_into_one_shell(&parts);
    eprintln!(
        "took {:.2?}, {} triangles",
        started.elapsed(),
        out.triangle_count()
    );
    for r in &reports {
        eprintln!(
            "  {} ({} ms): {} {}",
            r["label"], r["millis"], r["message"], r["warnings"]
        );
    }
}

/// The smallest part of the model that failed: a tube whose top line lies 2.4e-16 mm from the
/// jacket's bottom line, a sleeve lying exactly on the jacket, and a tilted plate through all of
/// them. The plate is cut into slivers too thin for an exact probe point between the jacket and
/// the sleeve; their winding numbers came from a guessed point and left the surface open.
#[test]
fn slivers_between_coincident_layers_get_exact_winding_numbers() {
    let y = [0.0, 1.0, 0.0];
    let parts = [
        cylinder([-12.0, 0.0, 41.0], [12.0, 0.0, 41.0], 3.0, 51, 5, 0.0),
        cylinder([-8.0, 0.0, 46.0], [25.0, 0.0, 46.0], 2.0, 26, 8, 0.0),
        cylinder([-8.0, 0.0, 46.0], [10.0, 0.0, 46.0], 2.0, 26, 4, 0.0),
        slab([-6.0, 0.0, 52.0], [0.4, 20.0, 14.0], y, 8.0, 6),
    ];
    assert_wrapped_into_one_shell(&parts);
}

/// Extended repair on the model files listed in TRICKY3D_MODELS (paths separated by '|'), each part
/// baked into one mesh as Merge parts would, with how long each action and each step of Wrap part
/// surface took (the steps the progress dialog shows):
/// `TRICKY3D_MODELS="a.stl|b.3mf" cargo test --release --test wrap_overlap -- --ignored
/// --nocapture extended_repair_on_model_files`. The files are only read.
/// A block standing on a plate on five tiny feet, one closed shell: each foot narrows to `neck` mm
/// (its length and width) where it meets the plate.
fn block_on_feet(neck: [f32; 2]) -> Mesh {
    const FEET: [[usize; 2]; 5] = [[4, 4], [6, 4], [5, 5], [4, 6], [6, 6]];
    const FAT: [f32; 2] = [0.3, 0.3];
    // A level rectangle round the middle of square (i, j), counter-clockwise from above.
    let ring = |i: usize, j: usize, [a, b]: [f32; 2], z: f32| {
        [[-a, -b], [a, -b], [a, b], [-a, b]]
            .map(|d| [i as f32 + d[0] / 2.0, j as f32 + d[1] / 2.0, z])
    };
    // The faces between two rings: facing out when `to` is above `from`, up when it is inside it on
    // the same level, down when it is round it.
    let between = |from: [[f32; 3]; 4], to: [[f32; 3]; 4]| {
        [0, 1, 2, 3].map(|k| [from[k], from[(k + 1) % 4], to[(k + 1) % 4], to[k]])
    };
    let squares =
        |lo: usize, hi: usize| (lo..=hi).flat_map(move |i| (lo..=hi).map(move |j| (i, j)));
    let mut quads: Vec<[[f32; 3]; 4]> = Vec::new();
    for (i, j) in squares(1, 9) {
        let top = ring(i, j, [1.0; 2], 2.0);
        if FEET.contains(&[i, j]) {
            quads.extend(between(top, ring(i, j, neck, 2.0)));
            quads.extend(between(ring(i, j, neck, 2.0), ring(i, j, FAT, 2.5)));
        } else {
            quads.push(top);
        }
        let [a, b, c, d] = ring(i, j, [1.0; 2], 0.0);
        quads.push([a, d, c, b]);
    }
    for (i, j) in squares(4, 6) {
        let [a, b, c, d] = ring(i, j, [1.0; 2], 2.5);
        if FEET.contains(&[i, j]) {
            quads.extend(between(ring(i, j, FAT, 2.5), [a, b, c, d]));
        } else {
            quads.push([a, d, c, b]);
        }
        quads.push(ring(i, j, [1.0; 2], 4.0));
    }
    for (lo, hi, low, high) in [(1, 9, 0.0, 2.0), (4, 6, 2.5, 4.0)] {
        for k in lo..=hi {
            for (i, j, side) in [(k, lo, 0), (hi, k, 1), (k, hi, 2), (lo, k, 3)] {
                quads.push(between(ring(i, j, [1.0; 2], low), ring(i, j, [1.0; 2], high))[side]);
            }
        }
    }
    let mut weld = Welder::new(quads.len() * 4);
    let mut mesh = Mesh {
        positions: Vec::new(),
        indices: Vec::new(),
    };
    for q in quads {
        let v = q.map(|p| {
            let v = weld.vertex(p);
            if v as usize == mesh.vertex_count() {
                mesh.positions.extend(p);
            }
            v
        });
        mesh.indices.extend([v[0], v[1], v[2], v[0], v[2], v[3]]);
    }
    mesh
}

/// Extended repair on a block on tiny feet: a clean result with `shells` shells, as many as when
/// its points are joined again the way a saved file is read, the shape kept, and the shape check.
fn repaired_block(neck: [f32; 2], shells: u64) -> Value {
    let part = block_on_feet(neck);
    assert_parts_are_closed_and_outward(std::slice::from_ref(&part));
    // A post through the plate, so there is something to wrap.
    let post = tricky3d_lib::mesh::make_box([1.2, 1.2, -1.0], [2.3, 2.3, 3.0]);
    let whole = joined(&[part, post]);
    let script = builtin_script(EXTENDED_ID).unwrap();
    let request = run_request(1, &script.name, json!(script.actions), &whole);
    let bytes = jobs::repair_run(request, &RepairJobs::default(), &mut |_| {}).unwrap();
    let mut answer = decode(&bytes).unwrap();
    let out = answer.meshes.remove(0).mesh;
    let check = result_check(&out);
    assert_eq!(check["ok"], true, "{neck:?}: {check}");
    let saved = tricky3d_lib::mesh::join_coincident(&out).unwrap_or_else(|| out.clone());
    let count = [&out, &saved].map(|m| stats(m).shells);
    assert_eq!(count, [shells; 2], "{neck:?}");
    // Nothing thicker, nothing new: the part's volume (the post runs 2 mm inside the plate), and
    // every face within the limit.
    let volume = stats(&whole).volume - 1.1 * 1.1 * 2.0;
    assert!((stats(&out).volume - volume).abs() < 0.001);
    let tree =
        tricky3d_lib::repair::bvh::Bvh::new(&tricky3d_lib::repair::bvh::triangle_boxes(&whole));
    for t in 0..out.triangle_count() as u32 {
        let far = furthest(tricky3d_lib::repair::exact::corners(&out, t), &whole, &tree);
        assert!(far < 0.02, "{neck:?}: {far} mm");
    }
    assert!(!extended_repair(&out).2, "{neck:?}: a second run");
    answer.meta["shape"].clone()
}

/// Necks thinner than the grid close to a line when Wrap rounds to it, and a line holds nothing: the
/// block comes loose, and the check says so with its size and place.
#[test]
fn a_piece_on_feet_too_thin_to_keep_is_told() {
    for neck in [[0.012, 0.0008], [0.0008, 0.03], [0.02, 0.0004]] {
        let shape = repaired_block(neck, 2);
        assert_eq!(shape["alarming"], true, "{neck:?}: {shape}");
        assert_eq!(
            common::english(&shape["summary"][0]),
            "A piece that was joined to the part came loose: 3.00 × 3.00 × 2.00 mm at (5.00, 5.00, \
             3.00). Its joint in the original was too thin to keep: thicken its feet in the model.",
            "{neck:?}"
        );
    }
}

#[test]
fn a_piece_on_feet_wide_enough_stays_joined() {
    for neck in [[0.012, 0.012], [0.05, 0.05], [0.3, 0.3]] {
        let shape = repaired_block(neck, 1);
        assert_eq!(shape["alarming"], false, "{neck:?}: {shape}");
        assert_eq!(shape["loose"], json!([]), "{neck:?}");
    }
}

#[test]
fn folds_are_measured_from_the_original_surface() {
    // A blade 0.004 mm thick that stands 2 mm out of a box, and the box without it.
    let body = tricky3d_lib::mesh::make_box([0.0; 3], [10.0; 3]);
    let blade = Mesh {
        positions: vec![
            9.0, 4.0, 5.0, 9.0, 6.0, 5.0, 12.0, 4.0, 5.0, 12.0, 6.0, 5.0, 9.0, 4.0, 5.006, 9.0,
            6.0, 5.006,
        ],
        indices: vec![
            0, 1, 3, 0, 3, 2, 4, 2, 3, 4, 3, 5, 0, 2, 4, 1, 5, 3, 0, 4, 5, 0, 5, 1,
        ],
    };
    let both = joined(&[body.clone(), blade]);
    let own = measured_folds(&both, &both);
    let own = own["folds"].as_array().unwrap();
    assert_eq!(own.len(), 1, "{own:?}");
    assert_eq!(own[0]["old"], true);
    assert_eq!(own[0]["solid"], true);
    assert!((own[0]["long"].as_f64().unwrap() - 2.0).abs() < 1e-6);
    assert!((own[0]["width"].as_f64().unwrap() - 3.0).abs() < 1e-5);
    assert!(own[0]["far"].as_f64().unwrap() < 0.001);
    let new = measured_folds(&body, &both);
    assert_eq!(new["folds"][0]["old"], false);
    assert!((new["folds"][0]["far"].as_f64().unwrap() - 2.0).abs() < 0.001);
}

#[test]
#[ignore]
fn extended_repair_on_model_files() {
    let Ok(list) = std::env::var("TRICKY3D_MODELS") else {
        return;
    };
    for path in list.split('|').filter(|p| !p.is_empty()) {
        let imported = tricky3d_lib::formats::import_file(
            std::path::Path::new(path),
            true,
            &mut tricky3d_lib::progress::Progress::silent(),
        )
        .unwrap_or_else(|e| panic!("{path}: {e}"));
        let baked: Vec<Mesh> = imported
            .parts
            .iter()
            .map(|p| {
                tricky3d_lib::mesh::bake(&p.mesh, &p.matrix.unwrap_or(tricky3d_lib::mesh::IDENTITY))
            })
            .collect();
        let input = joined(&baked);
        let script = builtin_script(EXTENDED_ID).unwrap();
        let request = run_request(1, &script.name, json!(script.actions), &input);
        let mut steps: Vec<(String, Instant)> = Vec::new();
        let started = Instant::now();
        let bytes = jobs::repair_run(request, &RepairJobs::default(), &mut |p| {
            let name = match &p.detail {
                Some(d) => format!("{}: {d}", p.label),
                None => p.label.clone(),
            };
            if steps.last().is_none_or(|(n, _)| *n != name) {
                steps.push((name, Instant::now()));
            }
        })
        .unwrap();
        let took = started.elapsed();
        let mut answer = decode(&bytes).unwrap();
        let out = answer.meshes.remove(0).mesh;
        let s = stats(&out);
        eprintln!(
            "{path}\n  {} -> {} triangles in {took:.2?}: {} shells, {} open, {} non-manifold, volume {:.3}",
            input.triangle_count(),
            out.triangle_count(),
            s.shells,
            s.open_edges,
            s.non_manifold_edges,
            s.volume
        );
        for (i, (name, at)) in steps.iter().enumerate() {
            let end = steps.get(i + 1).map_or(started + took, |next| next.1);
            if name.starts_with("Wrap part surface") {
                eprintln!("    {name}: {:.2?}", end - *at);
            }
        }
        for r in answer.meta["reports"].as_array().unwrap() {
            eprintln!(
                "  {} ({} ms): {} {}",
                r["label"], r["millis"], r["message"], r["warnings"]
            );
        }
    }
}

/// The mesh the Repair window works on after the user imports `path`, answers "Place on platform"
/// with `place` and runs Merge parts on all of its parts, each step as the app takes it:
/// - import as the app first reads a file (`import_file` without joining an OBJ's objects);
/// - placement as src/io/files.ts `placedMatrices` does it: one translation for all parts, from
///   their world box, centring it on the default 200 mm platform in x and y, resting on z = 0;
/// - Merge parts through `jobs::merge_meshes` with each part's matrix in the bundle, as the window
///   sends it (a single part is refused, as the app refuses it, and stays as it is);
/// - entering repair (src/repair/session.ts): the part's matrix baked into world space and the
///   vertices the bake moved onto one position joined (`weldMesh`, the same as `join_coincident`).
fn as_the_app_sees_it(path: &str, place: bool) -> Mesh {
    use tricky3d_lib::mesh::{IDENTITY, Matrix, bake, join_coincident};
    let imported = tricky3d_lib::formats::import_file(
        std::path::Path::new(path),
        false,
        &mut tricky3d_lib::progress::Progress::silent(),
    )
    .unwrap_or_else(|e| panic!("{path}: {e}"));
    let mut parts: Vec<(Mesh, Matrix)> = imported
        .parts
        .into_iter()
        .map(|p| (p.mesh, p.matrix.unwrap_or(IDENTITY)))
        .collect();
    if place {
        let (mut lo, mut hi) = ([f64::INFINITY; 3], [f64::NEG_INFINITY; 3]);
        for (mesh, m) in &parts {
            for q in mesh.positions.as_chunks::<3>().0 {
                let w = tricky3d_lib::mesh::transform_point(m, q.map(f64::from));
                for a in 0..3 {
                    lo[a] = lo[a].min(w[a]);
                    hi[a] = hi[a].max(w[a]);
                }
            }
        }
        let offset = [
            200.0 / 2.0 - (lo[0] + hi[0]) / 2.0,
            200.0 / 2.0 - (lo[1] + hi[1]) / 2.0,
            -lo[2],
        ];
        for (_, m) in &mut parts {
            for c in 0..4 {
                for a in 0..3 {
                    m[c * 4 + a] += offset[a] * m[c * 4 + 3];
                }
            }
        }
    }
    let mut meta = Map::new();
    meta.insert("job".into(), json!(1));
    let infos: Vec<Map<String, Value>> = parts
        .iter()
        .enumerate()
        .map(|(n, (_, m))| {
            let mut info = Map::new();
            info.insert("name".into(), json!(format!("Part {n}")));
            info.insert("matrix".into(), json!(m.to_vec()));
            info
        })
        .collect();
    let out: Vec<OutMesh> = parts
        .iter()
        .zip(infos)
        .map(|((mesh, _), info)| OutMesh {
            info,
            positions: &mesh.positions,
            indices: &mesh.indices,
            edges: None,
        })
        .collect();
    let request = decode(&encode_with_extra(
        &meta,
        &out,
        &vec![Vec::new(); out.len()],
    ))
    .unwrap();
    let (mesh, matrix) = match jobs::merge_meshes(request) {
        Ok(bytes) => (decode(&bytes).unwrap().meshes.remove(0).mesh, IDENTITY),
        Err(e) => {
            assert_eq!(parts.len(), 1, "{e}");
            parts.remove(0)
        }
    };
    let baked = bake(&mesh, &matrix);
    if matrix == IDENTITY {
        return baked;
    }
    join_coincident(&baked).unwrap_or(baked)
}

/// Extended repair through the app's path (`as_the_app_sees_it`) on the files in TRICKY3D_MODELS
/// (paths separated by '|'), left where the file put them and placed on the platform. Both must
/// come out closed and oriented, with Wrap part surface warning about nothing, no triangles
/// crossing, no shell of a single triangle, in the same number of shells, and no warning may
/// still say holes are open: where the part sits must not change what repair makes of it. A path
/// may end in `=n` to also require n shells. This caught two failures on placed models: Wrap lost
/// track of an edge it had left open, and the actions before it tore holes where the bake had put
/// two vertices on one position; and a model with noisy surfaces did not wrap at all, because
/// rounding to the grid stacked their layers so that splitting the edges cut it open.
/// `TRICKY3D_MODELS="a.stl=1|b.3mf" cargo test --release --test wrap_overlap -- --ignored
/// --nocapture extended_repair_through_the_app_path`. The files are only read.
#[test]
#[ignore]
fn extended_repair_through_the_app_path() {
    use tricky3d_lib::repair::topology::{Edges, Link, components};
    let Ok(list) = std::env::var("TRICKY3D_MODELS") else {
        return;
    };
    let cancel = std::sync::atomic::AtomicBool::new(false);
    for entry in list.split('|').filter(|p| !p.is_empty()) {
        let (path, expected) = match entry.rsplit_once('=').map(|(p, n)| (p, n.parse::<u64>())) {
            Some((path, Ok(n))) => (path, Some(n)),
            _ => (entry, None),
        };
        let mut shells = Vec::new();
        for place in [false, true] {
            let input = as_the_app_sees_it(path, place);
            let started = Instant::now();
            let (out, reports, changed) = extended_repair(&input);
            let (a, b) = (stats(&input), stats(&out));
            eprintln!(
                "{path}, placed {place}: {} triangles, {} shells, {} open, {} non-manifold -> {} triangles, {} shells, {} open, {} non-manifold, volume {:.3}, in {:.2?}",
                input.triangle_count(),
                a.shells,
                a.open_edges,
                a.non_manifold_edges,
                out.triangle_count(),
                b.shells,
                b.open_edges,
                b.non_manifold_edges,
                b.volume,
                started.elapsed()
            );
            for r in &reports {
                eprintln!(
                    "  {} ({} ms): {} {} resolved {}",
                    r["label"], r["millis"], r["message"], r["warnings"], r["resolved"]
                );
            }
            let wrap = report(&reports, "wrap_part_surface");
            assert_eq!(wrap["warnings"], json!([]), "{path}: {}", wrap["message"]);
            assert!(changed);
            assert_eq!((b.open_edges, b.non_manifold_edges), (0, 0), "{path}");
            let mut control = tricky3d_lib::repair::Control::new(&cancel, |_| {});
            let status = tricky3d_lib::repair::status::analyze(&out, &mut control)
                .unwrap()
                .status;
            assert!(status.closed && status.oriented, "{path}: {status:?}");
            let crossing = tricky3d_lib::repair::tritri::intersecting_pairs(&out, &mut control)
                .unwrap()
                .len();
            assert_eq!(crossing, 0, "{path}: crossing pairs");
            let (shell_of, count) = components(&out, &Edges::new(&out), Link::Shell);
            let mut size = vec![0usize; count];
            for &s in &shell_of {
                size[s as usize] += 1;
            }
            assert!(!size.contains(&1), "{path}: a shell of one triangle");
            // The result is closed, so no warning may still say holes are open.
            for r in &reports {
                for w in r["warnings"].as_array().unwrap() {
                    let w = common::english(w);
                    assert!(
                        !w.contains("could not be closed"),
                        "{path}: {}: {w}",
                        r["label"]
                    );
                }
            }
            shells.push(b.shells);
        }
        assert_eq!(shells[0], shells[1], "{path}");
        if let Some(expected) = expected {
            assert_eq!(shells[0], expected, "{path}");
        }
    }
}

/// Degenerate faces and spikes, in numbers and with the worst places (mm): sharp tips (every edge
/// at a corner runs into one 15° cone, the longest over 0.05 mm) and fins (two triangles folded back
/// to back to under 15°, each over 0.01 mm high above the edge they share).
fn spikes(mesh: &Mesh, before: Option<&Mesh>) -> Value {
    use tricky3d_lib::repair::exact::{cross, dot, length, sub};
    use tricky3d_lib::repair::topology::Edges;
    let edges = Edges::new(mesh);
    let mut around: Vec<Vec<u32>> = vec![Vec::new(); mesh.vertex_count()];
    let point = |v: u32| {
        let i = v as usize * 3;
        [0, 1, 2].map(|k| f64::from(mesh.positions[i + k]))
    };
    let at = |p: [f64; 3]| p.map(|x| (x * 1000.0).round() / 1000.0);
    let corners = |t: u32| [0, 1, 2].map(|k| mesh.indices[t as usize * 3 + k]);
    let normal = |t: u32| {
        let [a, b, c] = corners(t).map(&point);
        cross(sub(b, a), sub(c, a))
    };
    let mut fins = Vec::new();
    for e in 0..edges.len() as u32 {
        let [a, b] = edges.ends(e);
        around[a as usize].push(b);
        around[b as usize].push(a);
        if let [s, r] = *edges.sides(e) {
            let (m, n) = (normal(s / 3), normal(r / 3));
            let long = length(sub(point(b), point(a)));
            let high = length(m).min(length(n)) / long;
            if high > 0.01 && dot(m, n) < -0.966 * length(m) * length(n) {
                // How far apart the two faces are at that height, and whether solid lies between.
                let far = mesh.indices[(r / 3 * 3 + (r + 2) % 3) as usize];
                let q = sub(point(far), point(a));
                let gap = high * length(cross(m, n)) / (length(m) * length(n));
                let out = dot(q, m) < 0.0;
                fins.push((high, long, at(point(a)), gap, out));
            }
        }
    }
    let mut tris_at: Vec<Vec<u32>> = vec![Vec::new(); mesh.vertex_count()];
    for (i, &v) in mesh.indices.iter().enumerate() {
        tris_at[v as usize].push(i as u32 / 3);
    }
    // Positive where the faces round a tip look away from its axis (solid inside the cone).
    let turning = |v: u32| -> f64 {
        let p = point(v);
        let dirs: Vec<[f64; 3]> = around[v as usize]
            .iter()
            .map(|&w| sub(point(w), p))
            .collect();
        let mut axis = [0.0; 3];
        for &d in &dirs {
            (0..3).for_each(|k| axis[k] += d[k] / length(d));
        }
        (tris_at[v as usize].iter())
            .map(|&t| {
                let n = normal(t);
                let c = corners(t).map(|w| sub(point(w), p));
                let mid = [0, 1, 2].map(|k| c[0][k] + c[1][k] + c[2][k]);
                let along = dot(mid, axis) / dot(axis, axis);
                dot(n, [0, 1, 2].map(|k| mid[k] - along * axis[k]))
            })
            .sum()
    };
    let mut tips = Vec::new();
    for (v, ends) in around.iter().enumerate() {
        let p = point(v as u32);
        let dirs: Vec<[f64; 3]> = ends.iter().map(|&w| sub(point(w), p)).collect();
        let far = dirs.iter().map(|&d| length(d)).fold(0.0, f64::max);
        if far < 0.05 || dirs.iter().any(|&d| length(d) == 0.0) {
            continue;
        }
        let mut axis = [0.0; 3];
        for &d in &dirs {
            (0..3).for_each(|k| axis[k] += d[k] / length(d));
        }
        let cone = 0.966 * length(axis);
        if dirs.iter().all(|&d| dot(d, axis) > cone * length(d)) {
            // Across the cone: how wide and how thick per mm of length.
            let axis = axis.map(|x| x / length(axis));
            let flat: Vec<[f64; 3]> = (dirs.iter())
                .map(|&d| {
                    let along = dot(d, axis);
                    [0, 1, 2].map(|k| d[k] / along - axis[k])
                })
                .collect();
            let wide = flat
                .iter()
                .copied()
                .max_by(|a, b| length(*a).total_cmp(&length(*b)));
            let wide = wide.unwrap();
            let up = cross(axis, wide.map(|x| x / length(wide).max(1e-12)));
            let thick = flat.iter().map(|&q| dot(q, up).abs()).fold(0.0, f64::max);
            let near = dirs
                .iter()
                .map(|&d| length(d))
                .fold(f64::INFINITY, f64::min);
            tips.push((far, dirs.len(), at(p), length(wide), thick, near, v as u32));
        }
    }
    fins.sort_by(|a, b| b.0.total_cmp(&a.0));
    tips.sort_by(|a, b| b.0.total_cmp(&a.0));
    // How many tips stick out and cut in, by thickness at their longest edge's length.
    let mut by = std::collections::BTreeMap::new();
    for t in &tips {
        let deep = t.0 * t.4;
        let band = [0.002, 0.005, 0.01, 0.02, 0.05, 0.1]
            .iter()
            .filter(|&&b| deep >= b)
            .count();
        let out = turning(t.6) > 0.0;
        *by.entry(format!("{} band {band}", if out { "out" } else { "in" }))
            .or_insert(0) += 1;
    }
    let mut fin_by = std::collections::BTreeMap::new();
    for t in &fins {
        let band = [0.002, 0.005, 0.01, 0.02, 0.05, 0.1]
            .iter()
            .filter(|&&b| t.3 >= b)
            .count();
        let size = [0.004, 0.02, 0.1].iter().filter(|&&b| t.1 >= b).count();
        let tall = [0.05, 0.2].iter().filter(|&&b| t.0 >= b).count();
        *fin_by
            .entry(format!(
                "{} gap{band} long{size} tall{tall}",
                if t.4 { "out" } else { "in" }
            ))
            .or_insert(0) += 1;
    }
    // Tips that `before` had no vertex or edge end at.
    let mut fresh = Vec::new();
    if let Some(b) = before {
        let key = |p: [f64; 3]| p.map(|x| (x * 200.0).round() as i64);
        let known: std::collections::HashSet<[i64; 3]> = (b.positions.as_chunks::<3>().0.iter())
            .map(|p| key(p.map(f64::from)))
            .collect();
        fresh = tips.iter().filter(|t| !known.contains(&key(t.2))).collect();
    }
    let flat = tricky3d_lib::repair::status::degenerate_triangles(mesh, 0.002);
    let faces: Vec<Value> = (flat.iter())
        .map(|&t| {
            let [a, b, c] = corners(t).map(&point);
            let mut l = [sub(b, a), sub(c, b), sub(a, c)].map(length);
            l.sort_by(f64::total_cmp);
            json!({ "edges": l, "high": length(normal(t)) / l[2], "at": at(a) })
        })
        .collect();
    json!({
        "degenerate": faces.len(), "faces": faces.iter().take(100).collect::<Vec<_>>(),
        "fins": fins.len(), "worstFins": &fins[..fins.len().min(12)],
        "by": by, "finBy": fin_by, "tips": tips.len(), "worstTips": &tips[..tips.len().min(20)],
        "newTips": fresh.len(), "worstNewTips": &fresh[..fresh.len().min(12)],
    })
}

/// An edge of a closed surface where it folds back on itself: two faces back to back, under 15°
/// apart, both reaching over 0.01 mm from the edge.
struct Fold {
    faces: [u32; 2],
    ends: [P3; 2],
    /// Which way the faces reach from the edge (unit), how far the shorter one does (mm), and how far
    /// apart they are there (mm).
    way: P3,
    width: f64,
    gap: f64,
    /// Solid lies between the faces (a blade), not air (a slit).
    solid: bool,
}

/// The folds of a mesh; at an edge with more than two faces, any two of them can make one.
fn folds(mesh: &Mesh) -> Vec<Fold> {
    use tricky3d_lib::repair::exact::{self, corners, dot, length, scale};
    use tricky3d_lib::repair::topology::Edges;
    let edges = Edges::new(mesh);
    let mut out = Vec::new();
    for e in 0..edges.len() as u32 {
        let ends = edges.ends(e).map(|v| mesh.vertex(v).map(f64::from));
        let along = exact::sub(ends[1], ends[0]);
        let long = length(along);
        if long == 0.0 {
            continue;
        }
        let sides = edges.sides(e);
        for (i, &s) in sides.iter().enumerate() {
            for &r in &sides[..i] {
                // Away from the edge along each face, as far as it reaches.
                let reach = [s, r].map(|x| {
                    let q = exact::sub(corners(mesh, x / 3)[(x as usize + 2) % 3], ends[0]);
                    exact::sub(q, scale(along, dot(q, along) / (long * long)))
                });
                let width = length(reach[0]).min(length(reach[1]));
                let turn = dot(reach[0], reach[1]) / (length(reach[0]) * length(reach[1]));
                if width <= 0.01 || turn <= 0.966 {
                    continue;
                }
                let [a, b] = reach.map(|x| scale(x, 1.0 / length(x)));
                let way = exact::add(a, b);
                let p = corners(mesh, s / 3);
                let n = exact::normal(p[0], p[1], p[2]);
                out.push(Fold {
                    faces: [s / 3, r / 3],
                    ends,
                    way: scale(way, 1.0 / length(way)),
                    width,
                    gap: width * length(exact::sub(a, b)),
                    solid: dot(b, n) < 0.0,
                });
            }
        }
    }
    out
}

/// The furthest any point of a triangle lies from the surface of `mesh` (mm, never too small, and at
/// most `SLACK` too large). The distance to one triangle is largest at a corner, so a piece is done
/// when one triangle of the surface is near enough to all its corners; else it is quartered.
fn furthest(tri: [P3; 3], mesh: &Mesh, tree: &tricky3d_lib::repair::bvh::Bvh) -> f64 {
    use tricky3d_lib::repair::bvh;
    use tricky3d_lib::repair::exact::{add, corners, length, scale, sub};
    const SLACK: f64 = 0.00002;
    let to = |p: P3, t: u32| {
        let [a, b, c] = corners(mesh, t);
        length(sub(
            p,
            tricky3d_lib::analysis::compare::closest_on_triangle(p, a, b, c),
        ))
    };
    let mut worst = 0.0f64;
    let mut open = vec![(tri, 0)];
    while let Some((q, depth)) = open.pop() {
        let mut lower;
        let mut upper = f64::INFINITY;
        let mut reach = 0.001;
        // A corner's nearest triangle is known once the box reaches as far as that is.
        loop {
            let mut b = bvh::EMPTY;
            q.iter().for_each(|&p| bvh::include(&mut b, p));
            b[0].iter_mut().for_each(|x| *x -= reach);
            b[1].iter_mut().for_each(|x| *x += reach);
            let mut nearest = [f64::INFINITY; 3];
            tree.query(&b, |t| {
                let d = q.map(|p| to(p, t));
                upper = upper.min(d[0].max(d[1]).max(d[2]));
                (0..3).for_each(|k| nearest[k] = nearest[k].min(d[k]));
            });
            lower = nearest.into_iter().fold(0.0, f64::max);
            if lower <= reach {
                break;
            }
            reach *= 4.0;
        }
        worst = worst.max(lower);
        if upper <= worst + SLACK {
            worst = worst.max(upper);
        } else if depth == 20 {
            worst = upper;
        } else {
            let m = [0, 1, 2].map(|k| scale(add(q[k], q[(k + 1) % 3]), 0.5));
            open.extend(
                [
                    [q[0], m[0], m[2]],
                    [m[0], q[1], m[1]],
                    [m[2], m[1], q[2]],
                    m,
                ]
                .map(|s| (s, depth + 1)),
            );
        }
    }
    worst
}

/// Every fold of `mesh` with its size, how far its two faces go from the surface of `input` (mm), and
/// whether `input` had it: folds there, reaching the same way, run within 0.01 mm of its whole edge.
fn measured_folds(input: &Mesh, mesh: &Mesh) -> Value {
    use rayon::prelude::*;
    use tricky3d_lib::repair::bvh::{self, Bvh};
    use tricky3d_lib::repair::exact::{add, corners, dot, length, scale, sub};
    let started = Instant::now();
    let before = folds(input);
    let old_tree = Bvh::new(
        &(before.iter())
            .map(|f| {
                let mut b = bvh::EMPTY;
                f.ends.iter().for_each(|&p| bvh::include(&mut b, p));
                b
            })
            .collect::<Vec<_>>(),
    );
    let tree = Bvh::new(&bvh::triangle_boxes(input));
    const SAME: f64 = 0.01;
    let had = |p: P3, way: P3| {
        let mut hit = false;
        old_tree.query(&[p.map(|x| x - SAME), p.map(|x| x + SAME)], |i| {
            let f = &before[i as usize];
            let along = sub(f.ends[1], f.ends[0]);
            let s = (dot(sub(p, f.ends[0]), along) / dot(along, along)).clamp(0.0, 1.0);
            let off = length(sub(p, add(f.ends[0], scale(along, s))));
            hit = hit || (off <= SAME && dot(way, f.way) > 0.9);
        });
        hit
    };
    let found: Vec<Value> = folds(mesh)
        .par_iter()
        .map(|f| {
            let [a, b] = f.ends;
            let far = f.faces.map(|t| furthest(corners(mesh, t), input, &tree));
            let old = (0..=20).all(|i| had(add(a, scale(sub(b, a), i as f64 / 20.0)), f.way));
            let middle = scale(add(a, b), 0.5).map(|x| (x * 1000.0).round() / 1000.0);
            json!({
                "at": middle, "long": length(sub(b, a)), "width": f.width, "gap": f.gap,
                "solid": f.solid, "old": old, "far": far[0].max(far[1]),
            })
        })
        .collect();
    json!({
        "before": before.len(), "folds": found, "seconds": started.elapsed().as_secs_f64(),
    })
}

/// What the corpus run checks of a result: closed, oriented, crossing pairs, shells of a single
/// triangle, shells.
fn result_check(mesh: &Mesh) -> Value {
    use tricky3d_lib::repair::topology::{Edges, Link, components};
    let cancel = std::sync::atomic::AtomicBool::new(false);
    let mut control = tricky3d_lib::repair::Control::new(&cancel, |_| {});
    let status = tricky3d_lib::repair::status::analyze(mesh, &mut control)
        .unwrap()
        .status;
    let crossings = tricky3d_lib::repair::tritri::intersecting_pairs(mesh, &mut control)
        .unwrap()
        .len();
    let (shell_of, count) = components(mesh, &Edges::new(mesh), Link::Shell);
    let mut size = vec![0usize; count];
    for &s in &shell_of {
        size[s as usize] += 1;
    }
    let ok = status.closed && status.oriented && crossings == 0 && !size.contains(&1);
    json!({
        "ok": ok,
        "triangles": status.triangles,
        "closed": status.closed,
        "oriented": status.oriented,
        "crossings": crossings,
        "oneTriangleShells": size.iter().filter(|&&n| n == 1).count(),
        "shells": status.shells,
        "openEdges": status.border_edges,
        "nonManifoldEdges": status.non_manifold_edges,
        "volume": status.volume,
        "area": status.area,
    })
}

/// One file of the corpus run (scripts/corpus/repair-corpus.ps1): Extended repair through the app's
/// path on TRICKY3D_MODEL, placed on the platform, writing JSON lines to TRICKY3D_REPORT as it
/// goes (each step the progress dialog would show, so a run killed on its time limit still says
/// where it was), then one "result" line. When the result is not closed, oriented, free of
/// crossings and of single-triangle shells, the actions run again one by one and a "failedStep"
/// line names the action that left a clean mesh no longer clean (Wrap part surface when it never
/// was). TRICKY3D_OUT, when set, is a .stl path to write the result to; TRICKY3D_UNPLACED, when
/// set, leaves the model where the file has it. Never fails: the runner reads the lines.
#[test]
#[ignore]
fn extended_repair_report() {
    use std::io::Write;
    let (Ok(path), Ok(out)) = (
        std::env::var("TRICKY3D_MODEL"),
        std::env::var("TRICKY3D_REPORT"),
    ) else {
        return;
    };
    let mut log = std::fs::File::create(&out).unwrap();
    let mut line = |v: Value| {
        writeln!(log, "{v}").unwrap();
        log.flush().unwrap();
    };
    let started = Instant::now();
    let input = as_the_app_sees_it(&path, std::env::var("TRICKY3D_UNPLACED").is_err());
    let cancel = std::sync::atomic::AtomicBool::new(false);
    let mut control = tricky3d_lib::repair::Control::new(&cancel, |_| {});
    let before = tricky3d_lib::repair::status::analyze(&input, &mut control)
        .unwrap()
        .status;
    line(
        json!({ "stage": "imported", "triangles": input.triangle_count(), "status": before, "at": started.elapsed().as_secs_f64() }),
    );
    line(json!({ "spikes": "input", "found": spikes(&input, None) }));
    let script = builtin_script(EXTENDED_ID).unwrap();
    let request = run_request(1, &script.name, json!(script.actions), &input);
    let mut last = String::new();
    let clock = Instant::now();
    let run = jobs::repair_run(request, &RepairJobs::default(), &mut |p| {
        let name = match &p.detail {
            Some(d) => format!("{}: {d}", p.label),
            None => p.label.clone(),
        };
        if name != last {
            line(json!({ "stage": name, "at": started.elapsed().as_secs_f64() }));
            last = name;
        }
    });
    let seconds = clock.elapsed().as_secs_f64();
    let bytes = match run {
        Ok(bytes) => bytes,
        Err(e) => {
            line(
                json!({ "result": { "ok": false, "error": e, "seconds": seconds, "failedStep": last } }),
            );
            return;
        }
    };
    let mut answer = decode(&bytes).unwrap();
    let changed = answer.meta["changed"] == true;
    let reports = answer.meta["reports"].as_array().unwrap().clone();
    let result = answer.meshes.remove(0).mesh;
    let result = if changed { result } else { input.clone() };
    let mut check = result_check(&result);
    check["seconds"] = json!(seconds);
    check["trianglesIn"] = json!(input.triangle_count());
    // The shape check: a clean result that lost a part of the model still has to show up.
    check["shapeAlarm"] = json!(answer.meta["shape"]["alarming"] == true);
    check["shape"] = answer.meta["shape"]["summary"].clone();
    check["reports"] = json!(
        reports
            .iter()
            .map(|r| json!({ "action": r["action"], "changed": r["changed"], "ms": r["millis"], "message": r["message"], "warnings": r["warnings"] }))
            .collect::<Vec<_>>()
    );
    line(json!({ "spikes": "result", "found": spikes(&result, Some(&input)) }));
    line(measured_folds(&input, &result));
    check["places"] = answer.meta["shape"]["places"].clone();
    let ok = check["ok"] == true;
    line(json!({ "result": check }));
    if let Ok(path) = std::env::var("TRICKY3D_OUT") {
        let named = [tricky3d_lib::formats::NamedMesh {
            name: "repaired",
            mesh: &result,
        }];
        tricky3d_lib::formats::export_file(
            std::path::Path::new(&path),
            tricky3d_lib::formats::ExportFormat::StlBinary,
            &named,
        )
        .unwrap();
    }
    if !ok {
        // The same actions one by one (a script runs them with nothing selected, so each gets the
        // mesh the app's run gave it), checked after each.
        let mut current = input.clone();
        // The step that left a clean mesh no longer clean, or Wrap part surface (whose job is
        // to make it clean) when it never was.
        let mut failed = Value::Null;
        let mut clean = false;
        for step in &script.actions {
            let action = tricky3d_lib::repair::scripts::parse_action(step).unwrap();
            let label = tricky3d_lib::repair::defaults::label_of(step.action);
            let outcome = tricky3d_lib::repair::silent(|c| {
                tricky3d_lib::repair::run_action(&action, &current, &[], c)
            })
            .unwrap();
            if outcome.changed {
                current = outcome.mesh;
            }
            let after = result_check(&current);
            let now = after["ok"] == true;
            if (clean && !now) || (step.action == ActionId::WrapPartSurface && !now) {
                failed = json!({ "step": label, "after": after });
            }
            clean = now;
        }
        line(json!({ "failedStep": failed }));
    }
}
