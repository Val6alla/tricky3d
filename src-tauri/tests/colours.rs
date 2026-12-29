//! Colours and pictures from files: one small file per format, written here, comes in with the right colour on the right
//! triangle, and 3MF, OBJ and PLY keep them on the way out.

mod common;

use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicBool;

use serde_json::json;
use tricky3d_lib::bundle::{BlobRef, Bundle, OutMesh, decode, encode_with_extra};
use tricky3d_lib::formats::paint::{Look, NO_PICTURE, Paint, Picture, to_base64};
use tricky3d_lib::formats::{ExportFormat, Imported, NamedMesh, export_painted, import_file};
use tricky3d_lib::jobs;
use tricky3d_lib::mesh::{IDENTITY, Mesh};
use tricky3d_lib::progress::Progress;

const RED: [u8; 3] = [255, 0, 0];
const GREEN: [u8; 3] = [0, 255, 0];
const BLUE: [u8; 3] = [0, 0, 255];
const GREY: [u8; 3] = [204, 204, 204];

struct Folder(tricky3d_lib::test_dir::TempDir);

impl Folder {
    fn new(name: &str) -> Folder {
        Folder(common::temp_dir(name))
    }
    fn put(&self, name: &str, bytes: impl AsRef<[u8]>) -> PathBuf {
        let path = self.0.join(name);
        std::fs::write(&path, bytes).unwrap();
        path
    }
}

fn import(path: &Path) -> Imported {
    import_file(path, false, &mut Progress::silent()).unwrap_or_else(|e| panic!("{e}"))
}

/// Each triangle's colour, named by its corners so an order that changed would show.
fn colour_at(got: &Imported, part: usize, corner_sum: [f32; 3]) -> [u8; 3] {
    let p = &got.parts[part];
    let t = triangle_at(&p.mesh, corner_sum);
    match &p.colors {
        Some(c) => [c[3 * t], c[3 * t + 1], c[3 * t + 2]],
        None => p.color.expect("a colour"),
    }
}

fn triangle_at(mesh: &Mesh, corner_sum: [f32; 3]) -> usize {
    let sum = |t: &[u32; 3]| {
        let mut s = [0.0; 3];
        for &v in t {
            for (k, s) in s.iter_mut().enumerate() {
                *s += mesh.positions[v as usize * 3 + k];
            }
        }
        s
    };
    let all = mesh.indices.as_chunks::<3>().0;
    all.iter()
        .position(|t| sum(t) == corner_sum)
        .expect("the triangle")
}

/// The tetrahedron (0,0,0) (1,0,0) (0,1,0) (0,0,1) and its faces, each known by the sum of its corners.
const CORNERS: [[f32; 3]; 4] = [[0., 0., 0.], [1., 0., 0.], [0., 1., 0.], [0., 0., 1.]];
const FACES: [[u32; 3]; 4] = [[0, 2, 1], [0, 1, 3], [0, 3, 2], [1, 2, 3]];
const SUMS: [[f32; 3]; 4] = [[1., 1., 0.], [1., 0., 1.], [0., 1., 1.], [1., 1., 1.]];

fn tetrahedron() -> Mesh {
    Mesh {
        positions: CORNERS.concat(),
        indices: FACES.concat(),
    }
}

/// The smallest PNG head is enough here: the window is what decodes pictures.
const PNG: &[u8] = b"\x89PNG\r\n\x1a\nnot a whole picture";

#[test]
fn obj_materials_give_each_face_its_colour_and_pictures_their_place() {
    let f = Folder::new("colours-0");
    f.put("ship.mtl", "newmtl red\nKd 1 0 0\nnewmtl blue\nKd 0 0 1\nnewmtl deck\nKd 1 1 1\nmap_Kd -s 1 1 1 C:\\art\\deck plan.png\n");
    f.put("deck plan.png", PNG);
    let path = f.put(
        "ship.obj",
        "mtllib ship.mtl\no Hull\nv 0 0 0\nv 1 0 0\nv 0 1 0\nv 0 0 1\nvt 0 0\nvt 1 0\nvt 0.25 0.75\n\
         usemtl red\nf 1 3 2\nusemtl blue\nf 1 2 4\nusemtl deck\nf 1/1 4/2 3/3\nusemtl red\nf 2 3 4\n",
    );
    let got = import(&path);
    assert!(got.warnings.is_empty(), "{:?}", got.warnings);
    assert_eq!(
        got.parts.len(),
        1,
        "a change of material is not a new object"
    );
    assert_eq!(colour_at(&got, 0, SUMS[0]), RED);
    assert_eq!(colour_at(&got, 0, SUMS[1]), BLUE);
    assert_eq!(colour_at(&got, 0, SUMS[3]), RED);
    let paint = got.parts[0].paint.as_ref().unwrap();
    let t = triangle_at(&got.parts[0].mesh, SUMS[2]);
    let mut want = [NO_PICTURE; 4];
    want[t] = 0;
    assert_eq!(paint.picture, want);
    assert_eq!(paint.uv[6 * t..6 * t + 6], [0.0, 0.0, 1.0, 0.0, 0.25, 0.75]);
    assert_eq!(got.pictures[0].bytes, PNG);
}

#[test]
fn a_missing_or_broken_picture_or_library_only_warns() {
    let f = Folder::new("colours-1");
    let obj = "mtllib a.mtl\nv 0 0 0\nv 1 0 0\nv 0 1 0\nvt 0 0\nusemtl m\nf 1/1 2/1 3/1\n";
    let path = f.put("a.obj", obj);
    let got = import(&path);
    assert_eq!(got.parts[0].mesh.triangle_count(), 1);
    assert!(got.warnings[0].contains("\"a.mtl\""), "{:?}", got.warnings);

    f.put("a.mtl", "newmtl m\nKd 0 1 0\nmap_Kd gone.png\n");
    let got = import(&path);
    assert!(
        got.warnings[0].contains("\"gone.png\" is not beside the file"),
        "{:?}",
        got.warnings
    );
    assert!(got.parts[0].paint.is_none() && got.pictures.is_empty());
    assert_eq!(got.parts[0].color, Some(GREEN), "the colour under it stays");

    f.put("gone.png", "text");
    let got = import(&path);
    assert!(got.warnings[0].contains("is damaged"), "{:?}", got.warnings);
    // Never a file outside the folder.
    f.put(
        "a.mtl",
        "newmtl m\nKd 0 1 0\nmap_Kd ../../other/secret.png\n",
    );
    assert!(import(&path).pictures.is_empty());
}

#[test]
fn an_obj_that_names_materials_but_no_library_says_so() {
    let f = Folder::new("colours-no-library");
    let faces = "v 0 0 0\nv 1 0 0\nv 0 1 0\nusemtl hull\nf 1 2 3\n";
    for (name, obj, warns) in [
        ("named.obj", faces.to_string(), true),
        ("silent.obj", faces.replace("usemtl hull\n", ""), false),
        (
            "nameless.obj",
            faces.replace("usemtl hull", "usemtl"),
            false,
        ),
        // Colours behind the vertices: it does not come in grey.
        (
            "behind.obj",
            faces
                .replace(" 0\nv", " 0 1 0 0\nv")
                .replace(" 0\nu", " 0 1 0 0\nu"),
            false,
        ),
    ] {
        let got = import(&f.put(name, obj));
        assert_eq!(
            got.warnings.len(),
            usize::from(warns),
            "{name}: {:?}",
            got.warnings
        );
        if warns {
            assert!(got.warnings[0].contains(".mtl"), "{:?}", got.warnings);
        }
    }
}

#[test]
fn ply_colours_of_faces_and_of_vertices() {
    let f = Folder::new("colours-2");
    let head = |v: &str, l: &str| {
        format!(
            "ply\nformat ascii 1.0\nelement vertex 4\nproperty float x\nproperty float y\nproperty float z\n{v}element face 4\nproperty list uchar int vertex_indices\n{l}end_header\n"
        )
    };
    let rgb = "property uchar red\nproperty uchar green\nproperty uchar blue\n";
    let faces = "0 0 0\n1 0 0\n0 1 0\n0 0 1\n3 0 2 1 255 0 0\n3 0 1 3 0 255 0\n3 0 3 2 0 0 255\n3 1 2 3 255 0 0\n";
    let got = import(&f.put("faces.ply", head("", rgb) + faces));
    for (sum, want) in SUMS.iter().zip([RED, GREEN, BLUE, RED]) {
        assert_eq!(colour_at(&got, 0, *sum), want);
    }
    // Vertex 0 red, the others blue: only the face without vertex 0 is plain blue.
    let vertices = "0 0 0 255 0 0\n1 0 0 0 0 255\n0 1 0 0 0 255\n0 0 1 0 0 255\n3 0 2 1\n3 0 1 3\n3 0 3 2\n3 1 2 3\n";
    let got = import(&f.put("vertices.ply", head(rgb, "") + vertices));
    for (sum, want) in SUMS
        .iter()
        .zip([[85, 0, 170], [85, 0, 170], [85, 0, 170], BLUE])
    {
        assert_eq!(colour_at(&got, 0, *sum), want);
    }
}

#[test]
fn both_kinds_of_colour_stl() {
    let f = Folder::new("colours-3");
    let stl = |head: &[u8], bits: [u16; 4]| {
        let mut out = vec![0u8; 80];
        out[..head.len()].copy_from_slice(head);
        out.extend(4u32.to_le_bytes());
        for (t, bits) in FACES.iter().zip(bits) {
            out.extend([0u8; 12]);
            for &v in t {
                out.extend(CORNERS[v as usize].iter().flat_map(|x| x.to_le_bytes()));
            }
            out.extend(bits.to_le_bytes());
        }
        out
    };
    let set = 0x8000u16;
    let got = import(&f.put(
        "a.stl",
        stl(b"", [set | 31 << 10, set | 31 << 5, set | 31, 0]),
    ));
    for (sum, want) in SUMS.iter().zip([RED, GREEN, BLUE, GREY]) {
        assert_eq!(colour_at(&got, 0, *sum), want);
    }
    let head = b"COLOR=\x00\xff\x00\xff";
    let got = import(&f.put("b.stl", stl(head, [31, 31 << 5, 31 << 10, set])));
    for (sum, want) in SUMS.iter().zip([RED, GREEN, BLUE, GREEN]) {
        assert_eq!(colour_at(&got, 0, *sum), want);
    }
    // Spare bytes that say nothing are no colours.
    let got = import(&f.put("c.stl", stl(b"", [0, 7, 0, 0])));
    assert!(got.parts[0].color.is_none() && got.parts[0].colors.is_none());
}

#[test]
fn vrml_colours_and_picture() {
    let f = Folder::new("colours-4");
    f.put("deck.jpg", b"\xff\xd8\xff rest");
    let path = f.put(
        "a.wrl",
        r#"#VRML V2.0 utf8
Shape {
  appearance Appearance { texture ImageTexture { url "deck.jpg" } }
  geometry IndexedFaceSet {
    coord Coordinate { point [0 0 0, 1 0 0, 0 1 0, 0 0 1] }
    coordIndex [0 2 1 -1 0 1 3 -1 0 3 2 -1 1 2 3 -1]
    color Color { color [1 0 0, 0 1 0, 0 0 1] }
    colorIndex [0 1 2 0]
    colorPerVertex FALSE
    texCoord TextureCoordinate { point [0 0, 1 0, 0.5 1] }
    texCoordIndex [0 1 2 -1 0 1 2 -1 2 1 0 -1 0 1 2 -1]
  }
}"#,
    );
    let got = import(&path);
    for (sum, want) in SUMS.iter().zip([RED, GREEN, BLUE, RED]) {
        assert_eq!(colour_at(&got, 0, *sum), want);
    }
    let paint = got.parts[0].paint.as_ref().unwrap();
    let t = triangle_at(&got.parts[0].mesh, SUMS[2]);
    assert_eq!(paint.uv[6 * t..6 * t + 6], [0.5, 1.0, 1.0, 0.0, 0.0, 0.0]);
    assert_eq!((got.pictures.len(), paint.picture[t]), (1, 0));
}

/// Another program's 3MF: base materials on the object, one triangle with a material of its own.
#[test]
fn threemf_base_materials() {
    use std::io::Write;
    let f = Folder::new("colours-5");
    let model = r##"<model unit="millimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02"><resources>
<basematerials id="5"><base name="a" displaycolor="#FF0000"/><base name="b" displaycolor="#0000FFFF"/></basematerials>
<object id="1" pid="5" pindex="0"><mesh><vertices><vertex x="0" y="0" z="0"/><vertex x="1" y="0" z="0"/><vertex x="0" y="1" z="0"/><vertex x="0" y="0" z="1"/></vertices>
<triangles><triangle v1="0" v2="2" v3="1"/><triangle v1="0" v2="1" v3="3" p1="1"/><triangle v1="0" v2="3" v3="2"/><triangle v1="1" v2="2" v3="3" pid="5" p1="1"/></triangles></mesh></object></resources>
<build><item objectid="1"/></build></model>"##;
    let mut zip = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
    let options = zip::write::SimpleFileOptions::default();
    zip.start_file("_rels/.rels", options).unwrap();
    zip.write_all(br#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Target="/3D/3dmodel.model" Id="r" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>"#).unwrap();
    zip.start_file("3D/3dmodel.model", options).unwrap();
    zip.write_all(model.as_bytes()).unwrap();
    let got = import(&f.put("a.3mf", zip.finish().unwrap().into_inner()));
    for (sum, want) in SUMS.iter().zip([RED, BLUE, RED, BLUE]) {
        assert_eq!(colour_at(&got, 0, *sum), want);
    }
}

/// 3MF and OBJ keep colours and pictures, PLY colours, each on its own triangle; the parts stay where they sat.
#[test]
fn exports_keep_them() {
    let f = Folder::new("colours-6");
    let mesh = tetrahedron();
    let mut far = tetrahedron();
    far.positions.iter_mut().for_each(|v| *v += 10.0);
    let mut paint = Paint::none(4);
    paint.picture[2] = 1;
    paint.uv[12..18].copy_from_slice(&[0.0, 0.0, 1.0, 0.0, 0.25, 0.75]);
    let looks = [
        Some(Look {
            colors: vec![RED, GREEN, GREY, BLUE],
            paint: Some(paint),
        }),
        Some(Look {
            colors: vec![BLUE; 4],
            paint: None,
        }),
        None,
    ];
    let pictures = [
        Picture {
            name: "unused.png".into(),
            bytes: PNG.to_vec(),
        },
        Picture {
            name: "deck.png".into(),
            bytes: [PNG, b"2"].concat(),
        },
    ];
    let plain = Mesh {
        positions: far.positions.iter().map(|v| v + 10.0).collect(),
        indices: far.indices.clone(),
    };
    let parts =
        [("A", &mesh), ("B", &far), ("C", &plain)].map(|(name, mesh)| NamedMesh { name, mesh });
    for (name, format) in [
        ("a.3mf", ExportFormat::ThreeMf),
        ("a.obj", ExportFormat::Obj),
        ("a.ply", ExportFormat::Ply),
    ] {
        let path = f.0.join(name);
        export_painted(&path, format, &parts, &looks, &pictures).unwrap();
        let got = import(&path);
        assert!(got.warnings.is_empty(), "{name}: {:?}", got.warnings);
        for (t, want) in [(0, RED), (1, GREEN), (3, BLUE)] {
            assert_eq!(colour_at(&got, 0, SUMS[t]), want, "{name}");
        }
        let second = if format == ExportFormat::Ply { 0 } else { 1 };
        assert_eq!(
            colour_at(&got, second, SUMS[0].map(|v| v + 30.0)),
            BLUE,
            "{name}"
        );
        if format == ExportFormat::Ply {
            assert_eq!(colour_at(&got, 0, SUMS[2]), GREY, "{name}");
            continue;
        }
        assert_eq!(got.parts.len(), 3);
        assert_eq!(got.pictures.len(), 1, "{name}: only the picture in use");
        assert_eq!(got.pictures[0].bytes, pictures[1].bytes, "{name}");
        let back = got.parts[0].paint.as_ref().unwrap();
        let t = triangle_at(&got.parts[0].mesh, SUMS[2]);
        assert_eq!(back.picture[t], 0, "{name}");
        assert_eq!(
            back.uv[6 * t..6 * t + 6],
            [0.0, 0.0, 1.0, 0.0, 0.25, 0.75],
            "{name}"
        );
        assert!(
            got.parts[2].color.is_none() || format == ExportFormat::Obj,
            "{name}: a part without colours gets none"
        );
    }
}

/// Tetrahedra with a picture on every triangle, as the window sends them for an OBJ into `folder`.
fn painted_request(path: &Path, names: &[&str], replace: bool) -> Bundle {
    let mesh = tetrahedron();
    let colors = [0xff0000u32; 4];
    let (uv, picture) = ([0.5f32; 24], [0u32; 4]);
    let meshes: Vec<OutMesh> = (names.iter())
        .map(|name| OutMesh {
            info: json!({"name": name, "matrix": IDENTITY.to_vec()})
                .as_object()
                .unwrap()
                .clone(),
            positions: &mesh.positions,
            indices: &mesh.indices,
            edges: None,
        })
        .collect();
    let extra: Vec<Vec<(&str, BlobRef)>> = (names.iter())
        .map(|_| {
            vec![
                ("colors", BlobRef::U32(&colors)),
                ("uv", BlobRef::F32(&uv)),
                ("picture", BlobRef::U32(&picture)),
            ]
        })
        .collect();
    let picture = json!({"name": "wood.png", "data": to_base64(PNG)});
    let meta =
        json!({"job": 1, "path": path, "format": "obj", "replace": replace, "pictures": [picture]});
    decode(&encode_with_extra(
        meta.as_object().unwrap(),
        &meshes,
        &extra,
    ))
    .unwrap()
}

fn each(path: &Path, names: &[&str], replace: bool) -> jobs::EachResult {
    let request = painted_request(path, names, replace);
    jobs::export_each(request, &AtomicBool::new(false), &mut |_| {}).unwrap()
}

fn files_in(f: &Folder) -> Vec<String> {
    let mut names: Vec<String> = std::fs::read_dir(&*f.0)
        .unwrap()
        .map(|e| e.unwrap().file_name().into_string().unwrap())
        .collect();
    names.sort();
    names
}

/// The .mtl and the pictures beside an OBJ are only replaced after a yes, and until then nothing is written.
#[test]
fn files_of_an_objs_colours_are_never_replaced_without_asking() {
    let read = |f: &Folder, name: &str| std::fs::read(f.0.join(name)).unwrap();
    let theirs = ["deck.mtl", "deck_1.png"];
    for one_file in [true, false] {
        let f = Folder::new("obj-companions");
        for name in theirs {
            f.put(name, "theirs");
        }
        let path = f.0.join(if one_file { "deck.obj" } else { "picked.obj" });
        let export = |replace: bool| {
            if one_file {
                jobs::export_mesh(painted_request(&path, &["deck"], replace)).unwrap()
            } else {
                each(&path, &["deck"], replace).existing
            }
        };
        assert_eq!(export(false), theirs);
        assert_eq!(files_in(&f), theirs, "nothing was written");
        for name in theirs {
            assert_eq!(read(&f, name), b"theirs");
        }
        assert!(export(true).is_empty());
        assert_eq!(files_in(&f), ["deck.mtl", "deck.obj", "deck_1.png"]);
        assert_eq!(read(&f, "deck_1.png"), PNG);
        assert_eq!(import(&f.0.join("deck.obj")).pictures[0].bytes, PNG);
    }
}

/// Every part has a .mtl and a picture of its own, also when names differ in letter case only.
#[test]
fn parts_of_one_export_never_share_the_files_of_their_colours() {
    let f = Folder::new("obj-companions-own");
    let done = each(&f.0.join("x.obj"), &["deck", "Deck", "deck_1"], false);
    assert_eq!(done.written, ["deck.obj", "Deck (2).obj", "deck_1.obj"]);
    assert_eq!(files_in(&f).len(), 9);
    for name in &done.written {
        let title = name.strip_suffix(".obj").unwrap();
        let text = std::fs::read_to_string(f.0.join(name)).unwrap();
        assert!(text.contains(&format!("mtllib {title}.mtl")));
        let library = std::fs::read_to_string(f.0.join(format!("{title}.mtl"))).unwrap();
        assert!(library.contains(&format!("map_Kd {title}_1.png")));
    }
}
