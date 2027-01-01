//! The tools that cut and build solids, through the job the window runs (`shape_run`), and through STL and back.

mod common;

use std::io::Cursor;

use common::*;
use serde_json::{Map, Value, json};
use tricky3d_lib::bundle::{Bundle, OutMesh, decode, encode};
use tricky3d_lib::formats::{ExportFormat, NamedMesh, import_file, write_export};
use tricky3d_lib::jobs::{self, RepairJobs};
use tricky3d_lib::mesh::{Mesh, bounds, make_box, stats};
use tricky3d_lib::ops::concat;
use tricky3d_lib::ops::solid::Solid;
use tricky3d_lib::progress::Progress;

/// `make_box` turned inside out: a cavity.
fn cavity(lo: [f32; 3], hi: [f32; 3]) -> Mesh {
    let mut m = make_box(lo, hi);
    for t in m.indices.as_chunks_mut::<3>().0 {
        t.swap(1, 2);
    }
    m
}

/// A closed box, one with a cavity (walls of 6 mm), a thin-walled one (0.5 mm) and an open one, side by side.
fn parts() -> Vec<Mesh> {
    let open = {
        let mut m = make_box([0.0; 3], [40.0, 40.0, 30.0]);
        m.indices.truncate(m.indices.len() - 3);
        m
    };
    vec![
        make_box([0.0; 3], [40.0, 40.0, 30.0]),
        concat(&[
            &make_box([0.0; 3], [40.0, 40.0, 30.0]),
            &cavity([6.0; 3], [34.0, 34.0, 24.0]),
        ])
        .unwrap(),
        concat(&[
            &make_box([0.0; 3], [40.0, 40.0, 30.0]),
            &cavity([0.5; 3], [39.5, 39.5, 29.5]),
        ])
        .unwrap(),
        open,
    ]
}

fn at(i: usize) -> [f64; 16] {
    trs([100.0 * i as f64 + 0.123, 7.0, 3.0], 0.0, 0.0, [1.0; 3])
}

fn run(tool: Value, meshes: &[Mesh]) -> Result<Bundle, tricky3d_lib::texts::Text> {
    let out: Vec<OutMesh> = meshes
        .iter()
        .enumerate()
        .map(|(i, m)| {
            let mut info = Map::new();
            info.insert("name".into(), json!(format!("Part {i}")));
            info.insert("matrix".into(), json!(at(i).to_vec()));
            OutMesh {
                info,
                positions: &m.positions,
                indices: &m.indices,
                edges: None,
            }
        })
        .collect();
    let mut meta = Map::new();
    meta.insert("job".into(), json!(1));
    meta.insert("tool".into(), tool);
    let request = decode(&encode(&meta, &out)).unwrap();
    let mut last = 0.0;
    let answer = jobs::shape_run(request, &RepairJobs::default(), &mut |p| {
        assert!(p.fraction >= last);
        last = p.fraction;
    })?;
    Ok(decode(&answer).unwrap())
}

fn of(b: &Bundle, source: usize) -> Vec<&Mesh> {
    b.meshes
        .iter()
        .filter(|m| m.info["source"] == json!(source))
        .map(|m| &m.mesh)
        .collect()
}

fn note(b: &Bundle, source: usize) -> String {
    b.meta["notes"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|n| n["source"] == json!(source))
        .map(|n| common::english(&n["text"]))
        .collect()
}

fn volume(m: &Mesh) -> f64 {
    let s = stats(m);
    assert_eq!(s.open_edges, 0);
    s.volume
}

/// Each piece written as STL and read back lies exactly where it lay.
fn survives_stl(meshes: &[&Mesh], name: &str) {
    let dir = temp_dir(name);
    for (i, m) in meshes.iter().enumerate() {
        let path = dir.path().join(format!("{i}.stl"));
        let part = [NamedMesh {
            name: "piece",
            mesh: m,
        }];
        let bytes = write_export(Cursor::new(Vec::new()), ExportFormat::StlBinary, "t", &part);
        std::fs::write(&path, bytes.unwrap().into_inner()).unwrap();
        let back = import_file(&path, false, &mut Progress::silent()).unwrap();
        assert_eq!(bounds(&back.parts[0].mesh), bounds(m));
        assert_eq!(back.parts[0].mesh.triangle_count(), m.triangle_count());
        assert!(
            (stats(&back.parts[0].mesh).volume - stats(m).volume).abs()
                < 1e-6 * stats(m).volume.abs()
        );
    }
}

#[test]
fn a_cut_with_pins_does_every_part_it_can_and_says_why_not() {
    let meshes = parts();
    let pins = json!({"count": 2, "spacing": 20.0, "diameter": 3.0, "length": 4.0, "clearance": 0.1, "square": true, "wall": 0.8, "swap": false});
    let b = run(json!({"type": "pins", "normal": [0.0, 0.0, 1.0], "offset": 18.0, "gap": 0.0, "pins": pins}), &meshes).unwrap();
    let extra = 2.0 * (9.0 * 4.0 - 3.2 * 3.2 * 4.1);
    for (i, mesh) in meshes.iter().enumerate().take(3) {
        let pieces = of(&b, i);
        assert_eq!(pieces.len(), 2);
        let whole = stats(mesh).volume + if i < 2 { extra } else { 0.0 };
        let got: f64 = pieces.iter().map(|m| volume(m)).sum();
        assert!(
            (got - whole).abs() < 1e-4 * whole,
            "part {i}: {got} against {whole}"
        );
    }
    assert_eq!(note(&b, 0), "");
    assert_eq!(note(&b, 1), "");
    assert!(
        note(&b, 2).starts_with("Cut without pins: the wall is too thin"),
        "{}",
        note(&b, 2)
    );
    assert!(of(&b, 3).is_empty());
    assert!(note(&b, 3).contains("not closed"));
    survives_stl(&of(&b, 1), "pins-stl");
}

#[test]
fn a_curved_hull_gets_pins_in_its_walls_or_says_there_are_none() {
    let meshes = [hull(40, 48, 3.0), hull(40, 48, 0.5)];
    for (count, tilt) in [(json!(4), 0.0), (Value::Null, 0.0), (json!(4), 0.2)] {
        let pins = json!({"count": count, "spacing": 20.0, "diameter": 1.0, "length": 2.0, "clearance": 0.1, "square": false, "wall": 0.4, "swap": false});
        // Through the middles of both: they lie 100 mm apart along x.
        let b = run(json!({"type": "pins", "normal": [0.0, tilt, 1.0], "offset": 3.013 + 7.0 * tilt, "gap": 0.0, "pins": pins}), &meshes).unwrap();
        let round = |r: f64| 24.0 * r * r * (std::f64::consts::TAU / 48.0).sin();
        let half_step = std::f64::consts::PI / 48.0;
        let each = 2.0 * round(0.5) - 2.1 * round(0.5 + 0.1 / half_step.cos());
        let change =
            |i: usize| of(&b, i).iter().map(|m| volume(m)).sum::<f64>() - stats(&meshes[i]).volume;
        let made = change(0) / each;
        assert!((made - made.round()).abs() < 0.05, "{made} pins");
        assert!(made > 3.5, "{made} pins for {count}");
        if count == json!(4) {
            assert_eq!((made.round(), note(&b, 0)), (4.0, String::new()));
        }
        assert!(change(1).abs() < 0.05);
        assert!(
            note(&b, 1).starts_with("Cut without pins"),
            "{}",
            note(&b, 1)
        );
    }
}

/// A hollow ship cut along X, along Y and at an angle, with a groove: closed pieces that lie where the ship did, only
/// the clearance missing between them, and nowhere one in the other. The same with walls too thin says there is none.
#[test]
fn a_hollow_ship_gets_grooves_along_its_walls_or_says_there_are_none() {
    let meshes = [hull(40, 48, 3.0), hull(40, 48, 0.5)];
    let groove = json!({"width": 1.0, "height": 1.0, "clearance": 0.1, "wall": 0.4, "swap": false});
    for normal in [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.3, 0.2, 1.0]] {
        let l = normal.iter().map(|x: &f64| x * x).sum::<f64>().sqrt();
        let n = normal.map(|x| x / l);
        for (i, mesh) in meshes.iter().enumerate() {
            let place = [100.0 * i as f64 + 0.123, 7.0, 3.0];
            let offset = (0..3).map(|k| n[k] * place[k]).sum::<f64>() + 0.013;
            let tool = json!({"type": "groove", "normal": n, "offset": offset, "gap": 0.0, "groove": groove});
            let b = run(tool, &meshes).unwrap();
            let pieces = of(&b, i);
            assert_eq!(pieces.len(), 2);
            let missing = volume(mesh) - pieces.iter().map(|m| volume(m)).sum::<f64>();
            let out = |m: &Mesh, way: f64| {
                let heights = (m.positions.as_chunks::<3>().0.iter())
                    .map(|p| way * ((0..3).map(|k| n[k] * f64::from(p[k])).sum::<f64>() - offset));
                heights.fold(f64::NEG_INFINITY, f64::max)
            };
            if i == 1 {
                assert!(missing.abs() < 0.05, "{missing}");
                assert!(
                    note(&b, i).starts_with("Cut without a groove"),
                    "{}",
                    note(&b, i)
                );
                continue;
            }
            assert_eq!(note(&b, i), "", "{normal:?}");
            // The clearance round a ridge of 3 mm or more, and round at most four of the ship's length.
            let round = |long: f64| (long + 0.2) * 1.2 * 1.1 - long;
            assert!(
                missing > round(3.0) - 0.01 && missing < 4.0 * round(120.0),
                "{normal:?}: {missing}"
            );
            // The ridge stands 1 mm out of the piece below, and the one above ends at the plane.
            assert_close(out(pieces[0], 1.0), 1.0, 1e-4, "ridge");
            assert_close(out(pieces[1], -1.0), 0.0, 1e-4, "groove");
            let [below, above] = [pieces[0], pieces[1]].map(Solid::new);
            let (lo, hi) = (bounds(pieces[0]).unwrap(), bounds(pieces[1]).unwrap());
            let mut both = 0;
            for a in 0..60 {
                for c in 0..60 {
                    let mut p = [0, 1, 2].map(|k| {
                        let (from, to) =
                            (lo[0][k].min(hi[0][k]) as f64, lo[1][k].max(hi[1][k]) as f64);
                        from + (to - from)
                            * (((a * 60 + c) as f64 * [0.754877, 0.569840, 0.438579][k]) % 1.0)
                    });
                    // Onto the plane, then up into the ridge's height.
                    let h = (0..3).map(|k| n[k] * p[k]).sum::<f64>() - offset;
                    let up = 0.05 + 0.9 * (a as f64 / 60.0);
                    p = [0, 1, 2].map(|k| p[k] + n[k] * (up - h));
                    both += usize::from(below.inside(p) && above.inside(p));
                }
            }
            assert_eq!(both, 0, "{normal:?}");
            survives_stl(&pieces, "groove-stl");
        }
    }
}

#[test]
fn a_free_cut_keeps_places_and_cavities() {
    let meshes = parts();
    // A 10 mm square down through the parts; only the first lies under it.
    let square = |x: f64| {
        json!({"type": "free-cut", "outline": [[x + 15.0, -30.0], [x + 25.0, -30.0], [x + 25.0, -20.0], [x + 15.0, -20.0]],
        "at": [0.0, 0.0, 80.0], "u": [1.0, 0.0, 0.0], "v": [0.0, -1.0, 0.0], "depth": null, "gap": 0.0})
    };
    let b = run(square(100.0), &meshes).unwrap();
    assert!(of(&b, 0).is_empty());
    let pieces = of(&b, 1);
    assert_eq!(pieces.len(), 2);
    let got: Vec<f64> = pieces.iter().map(|m| volume(m)).collect();
    // The square goes through the floor and the roof, 6 mm each, and leaves the rest of the cavity.
    assert!((got[1] - 1200.0).abs() < 0.1, "{got:?}");
    assert!((got[0] + got[1] - stats(&meshes[1]).volume).abs() < 1e-4 * got[0]);
    let lo = bounds(pieces[0]).unwrap()[0];
    assert_eq!(lo, [100.123, 7.0, 3.0]);
    survives_stl(&pieces, "free-cut-stl");
    assert!(run(json!({"type": "free-cut"}), &meshes).is_err());
}

#[test]
fn perforation_opens_the_cavity_and_a_base_plate_keeps_it() {
    let meshes = parts();
    let holes = |through: bool| json!({"type": "perforation", "shape": "round", "size": 2.0, "spacing": 6.0, "staggered": true, "wall": 0.5, "sides": [[0, -1.0], [2, 1.0]], "through": through});
    let b = run(holes(false), &meshes).unwrap();
    for (i, mesh) in meshes.iter().enumerate().take(3) {
        let pieces = of(&b, i);
        assert_eq!((pieces.len(), note(&b, i)), (1, String::new()));
        assert!(volume(pieces[0]) < stats(mesh).volume - 1.0);
        // Exactly where it sat: the holes reach no edge.
        let lo = bounds(pieces[0]).unwrap()[0];
        assert_eq!(lo, [100.0 * i as f32 + 0.123, 7.0, 3.0]);
    }
    assert!(note(&b, 3).contains("not closed"));
    survives_stl(&of(&b, 2), "perforation-stl");

    let plate = |common: bool, join: bool| json!({"type": "base-plate", "shape": "rectangle", "thickness": 1.5, "margin": 2.0, "join": join, "common": common, "raise": false});
    let each = run(plate(false, true), &meshes[..3]).unwrap();
    for (i, mesh) in meshes[..3].iter().enumerate() {
        let got = of(&each, i);
        let added = 44.0 * 44.0 * 1.5 + (44.0 * 44.0 - 1600.0) * 0.2;
        assert!((volume(got[0]) - stats(mesh).volume - added).abs() < 0.05);
        assert_eq!(stats(got[0]).shells, if i == 0 { 1 } else { 2 });
    }
    let one = run(plate(true, true), &meshes[..3]).unwrap();
    assert_eq!(one.meshes.len(), 1);
    // One solid with the two cavities in it.
    assert_eq!(stats(of(&one, 0)[0]).shells, 3);
    let alone = run(plate(true, false), &meshes[..3]).unwrap();
    assert!((volume(of(&alone, 0)[0]) - 244.0 * 44.0 * 1.5).abs() < 0.05);
    survives_stl(&of(&one, 0), "base-plate-stl");
}

/// Pieces that touch stay pieces when the part has been moved, and all of it stays where it was.
#[test]
fn a_moved_part_whose_pieces_touch_is_cut_and_exported_in_its_place() {
    let halves = tricky3d_lib::ops::cut::cut(
        &hull(40, 48, 2.0),
        &tricky3d_lib::ops::cut::Plane {
            normal: [1.0, 0.0, 0.0],
            offset: 7.013,
        },
        true,
    );
    let merged = concat(&[&halves.below.unwrap(), &halves.above.unwrap()]).unwrap();
    let [a, b] = posts();
    let ship = concat(&[&hull(40, 48, 2.0), &a, &b]).unwrap();
    let repaired = repaired(&ship, tricky3d_lib::repair::defaults::EXTENDED_ID);
    let meshes = [merged, repaired];
    let square = json!([[-4.0, -4.0], [4.0, -4.0], [4.0, 4.0], [-4.0, 4.0]]);
    for (i, mesh) in meshes.iter().enumerate() {
        let place = [100.0 * i as f64 + 0.123 + 9.0, 7.0, 80.0];
        let tool = json!({"type": "free-cut", "outline": square, "at": place, "u": [1.0, 0.0, 0.0], "v": [0.0, -1.0, 0.0], "depth": null, "gap": 0.0});
        let answer = run(tool, &meshes).unwrap();
        let pieces = of(&answer, i);
        assert_eq!(pieces.len(), 2, "{}", note(&answer, i));
        let sum: f64 = pieces.iter().map(|m| volume(m)).sum();
        assert_close(sum, volume(mesh), 1e-4 * sum, "volume");
        let moved = tricky3d_lib::mesh::bake(mesh, &at(i));
        let outside = pieces
            .iter()
            .max_by(|x, y| volume(x).total_cmp(&volume(y)))
            .unwrap();
        // Its ends and its keel are not in the outline.
        let (is, was) = (bounds(outside).unwrap(), bounds(&moved).unwrap());
        assert_eq!((is[0], is[1][0], is[1][1]), (was[0], was[1][0], was[1][1]));
        survives_stl(&pieces, &format!("touching-{i}"));
    }
}

/// Halves of a hollow part, merged, written as STL and opened again: Extended repair keeps the hollow, or says so.
#[test]
fn merged_halves_of_a_hollow_part_reopened_from_stl_are_not_filled_unsaid() {
    let plane = tricky3d_lib::ops::cut::Plane {
        normal: [1.0, 0.0, 0.0],
        offset: 7.013,
    };
    let halves = tricky3d_lib::ops::cut::cut(&hull(40, 48, 2.0), &plane, true);
    let merged = concat(&[&halves.below.unwrap(), &halves.above.unwrap()]).unwrap();
    let dir = temp_dir("merged-halves");
    let path = dir.path().join("a.stl");
    let part = [NamedMesh {
        name: "a",
        mesh: &merged,
    }];
    let bytes = write_export(Cursor::new(Vec::new()), ExportFormat::StlBinary, "t", &part);
    std::fs::write(&path, bytes.unwrap().into_inner()).unwrap();
    let back = import_file(&path, false, &mut Progress::silent()).unwrap();
    let back = &back.parts[0].mesh;
    let made = repaired(back, tricky3d_lib::repair::defaults::EXTENDED_ID);
    let told = tricky3d_lib::repair::silent(|c| tricky3d_lib::repair::shape::check(back, &made, c))
        .unwrap();
    println!(
        "merged halves from STL: {:.1} mm³, after Extended repair {:.1}; {}",
        stats(&merged).volume,
        stats(&made).volume,
        told.summary[0]
    );
    let kept = (stats(&made).volume - stats(&merged).volume).abs() < 0.01 * stats(&merged).volume;
    assert!(kept || told.alarming, "{:?}", told.summary);
}
