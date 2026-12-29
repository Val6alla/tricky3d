//! The shell count of parts read from an STL, which joins equal points: bodies that only touch keep the count they had
//! before they were saved.

mod common;

use common::*;
use tricky3d_lib::formats::{ExportFormat, NamedMesh, export_file, import_file};
use tricky3d_lib::mesh::{Mesh, make_box, stats};
use tricky3d_lib::ops::concat;
use tricky3d_lib::ops::cut::{Plane, cut};
use tricky3d_lib::ops::shells::split_shells;
use tricky3d_lib::progress::Progress;
use tricky3d_lib::repair::defaults;

/// The mesh as it comes back from a binary STL.
fn read_back(mesh: &Mesh, name: &str) -> Mesh {
    let dir = temp_dir(name);
    let path = dir.join("part.stl");
    let named = [NamedMesh { name: "part", mesh }];
    export_file(&path, ExportFormat::StlBinary, &named).unwrap();
    let mut parts = import_file(&path, true, &mut Progress::silent())
        .unwrap()
        .parts;
    assert_eq!(parts.len(), 1);
    parts.remove(0).mesh
}

fn volumes(mesh: &Mesh) -> Vec<f64> {
    split_shells(mesh).iter().map(|m| stats(m).volume).collect()
}

#[test]
fn cubes_that_touch_along_an_edge_are_two_shells() {
    let a = make_box([0.0; 3], [10.0; 3]);
    let b = make_box([10.0, 10.0, 0.0], [20.0, 20.0, 10.0]);
    let read = read_back(&concat(&[&a, &b]).unwrap(), "shells-cubes");
    let s = stats(&read);
    assert_eq!((s.non_manifold_edges, s.shells), (1, 2));
    assert_eq!(volumes(&read), vec![1000.0, 1000.0]);
}

/// Two towers on a plate that lean on each other along an edge: one body that touches itself.
fn touching_itself() -> Mesh {
    concat(&[
        &make_box([0.0; 3], [30.0, 30.0, 4.0]),
        &make_box([5.0, 5.0, 2.0], [15.0, 15.0, 20.0]),
        &make_box([15.0, 15.0, 2.0], [25.0, 25.0, 20.0]),
    ])
    .unwrap()
}

#[test]
fn a_repaired_part_that_touches_itself_keeps_its_count() {
    let hull = hull(40, 48, 2.0);
    let [a, b] = posts();
    for (name, part) in [
        ("towers", touching_itself()),
        ("ship", concat(&[&hull, &a, &b]).unwrap()),
    ] {
        let made = repaired(&part, defaults::EXTENDED_ID);
        let read = read_back(&made, "shells-repaired");
        let (before, after) = (stats(&made), stats(&read));
        println!(
            "{name}: {} shells, {} after {} edges were joined",
            before.shells, after.shells, after.non_manifold_edges
        );
        assert!(after.non_manifold_edges > 0, "{name}: nothing touches");
        assert_eq!(after.shells, before.shells, "{name}");
    }
}

#[test]
fn a_box_cut_in_two_and_merged_is_two_halves() {
    let whole = make_box([0.0; 3], [20.0; 3]);
    let plane = Plane {
        normal: [1.0, 0.0, 0.0],
        offset: 8.0,
    };
    let halves = cut(&whole, &plane, true);
    let merged = concat(&[&halves.below.unwrap(), &halves.above.unwrap()]).unwrap();
    let read = read_back(&merged, "shells-halves");
    assert_eq!(stats(&read).shells, 2);
    assert_eq!(volumes(&read), vec![4800.0, 3200.0]);
}

/// Twelve cuts through a part whose middle is at `at` and which is `size` long.
fn twelve(at: [f64; 3], size: [f64; 3]) -> Vec<Plane> {
    let s = std::f64::consts::FRAC_1_SQRT_2;
    let mut planes = Vec::new();
    for normal in [
        [1.0, 0.0, 0.0],
        [0.0, 1.0, 0.0],
        [0.0, 0.0, 1.0],
        [s, s, 0.0],
        [s, 0.0, s],
        [0.0, s, s],
    ] {
        for share in [0.0, 0.137] {
            let offset = (0..3).map(|k| normal[k] * (at[k] + share * size[k])).sum();
            planes.push(Plane { normal, offset });
        }
    }
    planes
}

#[test]
fn hollow_parts_cut_and_merged_keep_their_count() {
    let shell = concat(&[
        &make_box([0.0; 3], [20.0; 3]),
        &inside_out(make_box([2.0; 3], [18.0; 3])),
    ])
    .unwrap();
    let mut wrong = Vec::new();
    for (name, part, at, size) in [
        ("box", shell, [10.0; 3], [20.0; 3]),
        ("ship", hull(60, 74, 2.0), [0.0; 3], [100.0, 30.0, 24.0]),
    ] {
        for (i, plane) in twelve(at, size).iter().enumerate() {
            let halves = cut(&part, plane, true);
            let (a, b) = (halves.below.unwrap(), halves.above.unwrap());
            let want = stats(&a).shells + stats(&b).shells;
            let read = read_back(&concat(&[&a, &b]).unwrap(), "shells-hollow");
            let got = stats(&read);
            println!(
                "{name} {i}: {} of {want} shells, {} joined edges",
                got.shells, got.non_manifold_edges
            );
            if got.shells != want {
                wrong.push(format!("{name} {i}: {} of {want}", got.shells));
            }
        }
    }
    assert!(wrong.is_empty(), "{wrong:#?}");
}

#[test]
fn a_fin_and_doubled_triangles() {
    let cube = make_box([0.0; 3], [10.0; 3]);
    // A fin on an edge does not pair up: it stays a shell of its own, and the cube is whole round it.
    let mut finned = cube.clone();
    finned.positions.extend([5.0, -5.0, -5.0]);
    finned.indices.extend([0, 1, 8]);
    assert_eq!(stats(&read_back(&finned, "shells-fin")).shells, 2);
    // One triangle twice: its copy is left over at all three edges, so it and the original stay apart.
    let mut one = cube.clone();
    let first: Vec<u32> = one.indices[..3].to_vec();
    one.indices.extend(first);
    assert_eq!(stats(&one).shells, 3);
    // Every triangle twice: two whole cubes. They counted as 24 shells while such edges joined nothing.
    let mut all = cube.clone();
    all.indices.extend(cube.indices.clone());
    assert_eq!(stats(&all).shells, 2);
    assert_eq!(volumes(&all), vec![1000.0, 1000.0]);
}

/// How long measuring the files in TRICKY3D_MODELS (separated by '|') takes, best of three:
/// `TRICKY3D_MODELS="a.stl" cargo test --profile quick --test shell_counts -- --ignored --nocapture`.
#[test]
#[ignore = "reads model files named in TRICKY3D_MODELS"]
fn time_to_measure_model_files() {
    let list = std::env::var("TRICKY3D_MODELS").expect("TRICKY3D_MODELS");
    for path in list.split('|') {
        let parts = import_file(std::path::Path::new(path), true, &mut Progress::silent())
            .unwrap()
            .parts;
        let mesh = &parts[0].mesh;
        let mut best = f64::INFINITY;
        let mut shells = 0;
        for _ in 0..3 {
            let clock = std::time::Instant::now();
            shells = stats(mesh).shells;
            best = best.min(clock.elapsed().as_secs_f64());
        }
        println!(
            "{path}: {} triangles, {shells} shells, {best:.2} s",
            mesh.triangle_count()
        );
    }
}
