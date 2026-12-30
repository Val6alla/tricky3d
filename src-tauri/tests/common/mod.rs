//! Helpers shared by the integration tests.
#![allow(dead_code)]

use std::io::{Cursor, Write};
use std::path::{Path, PathBuf};

use tricky3d_lib::mesh::{Matrix, Mesh, bounds, make_box, multiply, stats};
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipWriter};

pub fn fixture(name: &str) -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("tests")
        .join("fixtures")
        .join(name)
}

/// A fresh, empty directory for one test, removed again when the test is done with it, also when
/// it fails.
pub fn temp_dir(name: &str) -> tricky3d_lib::test_dir::TempDir {
    tricky3d_lib::test_dir::temp_dir(name)
}

pub fn cube(size: f32) -> Mesh {
    make_box([0.0; 3], [size; 3])
}

/// A closed torus around the z axis resting on z = 0: `n` × `m` quads, 2nm triangles, facing out.
pub fn torus(n: usize, m: usize, major: f64, minor: f64) -> Mesh {
    let mut positions = Vec::with_capacity(n * m * 3);
    for i in 0..n {
        let u = std::f64::consts::TAU * i as f64 / n as f64;
        for j in 0..m {
            let v = std::f64::consts::TAU * j as f64 / m as f64;
            let r = major + minor * v.cos();
            positions.extend_from_slice(&[
                (r * u.cos()) as f32,
                (r * u.sin()) as f32,
                (minor + minor * v.sin()) as f32,
            ]);
        }
    }
    let id = |i: usize, j: usize| ((i % n) * m + (j % m)) as u32;
    let mut indices = Vec::with_capacity(n * m * 6);
    for i in 0..n {
        for j in 0..m {
            let (a, b, c, d) = (id(i, j), id(i + 1, j), id(i + 1, j + 1), id(i, j + 1));
            indices.extend_from_slice(&[a, b, c, a, c, d]);
        }
    }
    Mesh { positions, indices }
}

/// Column-major translation × rotation (about z, then x, in degrees) × scale.
pub fn trs(t: [f64; 3], rz_deg: f64, rx_deg: f64, s: [f64; 3]) -> Matrix {
    let (sz, cz) = rz_deg.to_radians().sin_cos();
    let (sx, cx) = rx_deg.to_radians().sin_cos();
    let rz = [
        cz, sz, 0.0, 0.0, -sz, cz, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0,
    ];
    let rx = [
        1.0, 0.0, 0.0, 0.0, 0.0, cx, sx, 0.0, 0.0, -sx, cx, 0.0, 0.0, 0.0, 0.0, 1.0,
    ];
    let scale = [
        s[0], 0.0, 0.0, 0.0, 0.0, s[1], 0.0, 0.0, 0.0, 0.0, s[2], 0.0, 0.0, 0.0, 0.0, 1.0,
    ];
    let mut m = multiply(&rx, &multiply(&rz, &scale));
    m[12] = t[0];
    m[13] = t[1];
    m[14] = t[2];
    m
}

/// Triangle count, volume and bounds of a mesh, for comparisons.
pub fn summary(mesh: &Mesh) -> (u64, f64, [[f32; 3]; 2]) {
    let s = stats(mesh);
    (s.triangles, s.volume, bounds(mesh).unwrap())
}

pub fn assert_same_shape(got: &Mesh, want: &Mesh, what: &str) {
    let (gt, gv, gb) = summary(got);
    let (wt, wv, wb) = summary(want);
    assert_eq!(gt, wt, "{what}: triangle count");
    assert!((gv - wv).abs() <= 1e-5, "{what}: volume {gv} vs {wv}");
    for k in 0..3 {
        for side in 0..2 {
            assert!(
                (gb[side][k] - wb[side][k]).abs() <= 1e-5,
                "{what}: bounds {gb:?} vs {wb:?}"
            );
        }
    }
}

pub fn assert_close(got: f64, want: f64, tolerance: f64, what: &str) {
    assert!(
        (got - want).abs() <= tolerance,
        "{what}: got {got}, want {want}"
    );
}

/// A zip with the given entries, deflated.
pub fn zip_bytes(entries: &[(&str, &[u8])]) -> Vec<u8> {
    let mut zip = ZipWriter::new(Cursor::new(Vec::new()));
    let options = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
    for (name, data) in entries {
        zip.start_file(*name, options).unwrap();
        zip.write_all(data).unwrap();
    }
    zip.finish().unwrap().into_inner()
}

pub const CONTENT_TYPES: &str = r#"<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/></Types>"#;

pub fn rels(target: &str) -> String {
    format!(
        r#"<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Target="{target}" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>"#
    )
}

/// A 3MF package around one model XML at 3D/3dmodel.model.
pub fn package_3mf(model: &str) -> Vec<u8> {
    let rels = rels("/3D/3dmodel.model");
    zip_bytes(&[
        ("[Content_Types].xml", CONTENT_TYPES.as_bytes()),
        ("_rels/.rels", rels.as_bytes()),
        ("3D/3dmodel.model", model.as_bytes()),
    ])
}

/// Binary big-endian PLY of a mesh (float x y z; list uchar uint vertex_indices).
pub fn ply_big_endian(mesh: &Mesh) -> Vec<u8> {
    let mut out = format!(
        "ply\nformat binary_big_endian 1.0\nelement vertex {}\nproperty float x\nproperty float y\nproperty float z\nelement face {}\nproperty list uchar uint vertex_indices\nend_header\n",
        mesh.vertex_count(),
        mesh.triangle_count()
    )
    .into_bytes();
    for v in &mesh.positions {
        out.extend_from_slice(&v.to_be_bytes());
    }
    for t in mesh.indices.as_chunks::<3>().0 {
        out.push(3);
        for i in t {
            out.extend_from_slice(&i.to_be_bytes());
        }
    }
    out
}

/// A closed ellipsoid with the half axes `half`, its poles on x: `rings` × `segments`, facing out.
pub fn ellipsoid(half: [f64; 3], rings: usize, segments: usize) -> Mesh {
    let mut positions = vec![half[0] as f32, 0.0, 0.0];
    for i in 1..rings {
        let (s, c) = (std::f64::consts::PI * i as f64 / rings as f64).sin_cos();
        for j in 0..segments {
            let (sj, cj) = (std::f64::consts::TAU * j as f64 / segments as f64).sin_cos();
            positions.extend([half[0] * c, half[1] * s * cj, half[2] * s * sj].map(|x| x as f32));
        }
    }
    positions.extend([-half[0] as f32, 0.0, 0.0]);
    let last = (positions.len() / 3 - 1) as u32;
    let id = |i: usize, j: usize| (1 + (i - 1) * segments + j % segments) as u32;
    let mut indices = Vec::new();
    for j in 0..segments {
        indices.extend([0, id(1, j), id(1, j + 1)]);
        for i in 1..rings - 1 {
            let (a, b, c, d) = (id(i, j), id(i + 1, j), id(i + 1, j + 1), id(i, j + 1));
            indices.extend([a, b, c, a, c, d]);
        }
        indices.extend([last, id(rings - 1, j + 1), id(rings - 1, j)]);
    }
    Mesh { positions, indices }
}

/// A hollow curved hull, 120 × 30 × 24 mm, its cavity `wall` mm smaller along every half axis.
pub fn hull(rings: usize, segments: usize, wall: f64) -> Mesh {
    let half = [60.0, 15.0, 12.0];
    let mut cavity = ellipsoid(half.map(|x| x - wall), rings, segments);
    for t in cavity.indices.as_chunks_mut::<3>().0 {
        t.swap(1, 2);
    }
    tricky3d_lib::ops::concat(&[&ellipsoid(half, rings, segments), &cavity]).unwrap()
}

/// The mesh turned inside out.
pub fn inside_out(mut mesh: Mesh) -> Mesh {
    for t in mesh.indices.as_chunks_mut::<3>().0 {
        t.swap(1, 2);
    }
    mesh
}

/// What one of the built-in repairs (`defaults::SIMPLE_ID` and so on) makes of `mesh`.
pub fn repaired(mesh: &Mesh, script: &str) -> Mesh {
    use tricky3d_lib::repair::{defaults, run_script, scripts};
    let script = defaults::builtin_scripts()
        .into_iter()
        .find(|s| s.id == script)
        .unwrap();
    let actions: Vec<_> = (script.actions.iter())
        .map(|s| {
            let label = defaults::label_of(s.action).to_string();
            (scripts::parse_action(s).unwrap(), label)
        })
        .collect();
    let never = std::sync::atomic::AtomicBool::new(false);
    run_script(&actions, mesh, &[], &never, |_, _| {}, |_, _| {}, |_, _| {})
        .unwrap()
        .mesh
}

/// Two posts on the deck of `hull` with one upright edge in common, reaching into its wall.
pub fn posts() -> [Mesh; 2] {
    [
        make_box([10.0, 0.0, 10.9], [12.0, 2.0, 17.0]),
        make_box([12.0, 2.0, 10.9], [14.0, 4.0, 17.0]),
    ]
}

/// A message of a reply in English, as the window shows it (`{"text": "{n} holes", "values": {"n": 2}}`).
#[allow(dead_code)]
pub fn english(message: &serde_json::Value) -> String {
    use serde_json::Value;
    let Value::Object(fields) = message else {
        return (message.as_str()).map_or_else(|| message.to_string(), str::to_string);
    };
    let values = fields["values"].as_object().unwrap();
    let single = values.get("n").is_some_and(|n| english(n) == "1");
    let template = fields.get("one").filter(|_| single);
    let mut text = english(template.unwrap_or(&fields["text"]));
    for (name, value) in values {
        text = text.replace(&format!("{{{name}}}"), &english(value));
    }
    if fields.get("mid").is_some_and(|mid| mid == true) {
        text = text.to_lowercase();
    }
    text
}
