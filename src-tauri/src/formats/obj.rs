//! Wavefront OBJ through tobj: polygons are triangulated, points and lines ignored. Of the
//! material libraries (.mtl) in the file's own folder, the colours (Kd) and pictures (map_Kd) are read.

use crate::texts::Text;
use crate::{msg, text};
use std::borrow::Cow;
use std::cell::RefCell;
use std::collections::BTreeSet;
use std::io::{self, BufRead, Read, Write};
use std::path::Path;

use super::paint::{self, Found, Look, NO_PICTURE, Paint, Picture, beside, look_of, mean, settle};
use super::{DEFAULT_COLOR, Loaded, NamedMesh, Object, clean_name};
use crate::mesh::weld_indexed;
use crate::progress::{Progress, Stage};

/// One object per `o` or `g` of the file, or all of them in one welded mesh with `merge`. Without the file's folder its
/// materials are left out.
pub fn read(bytes: &[u8], merge: bool, progress: &mut Progress) -> Result<Loaded, Text> {
    read_beside(bytes, merge, None, progress)
}

/// `read` with the colours and pictures of the material libraries (.mtl) in `folder`, or the colours written behind
/// the vertices.
pub fn read_beside(
    bytes: &[u8],
    merge: bool,
    folder: Option<&Path>,
    progress: &mut Progress,
) -> Result<Loaded, Text> {
    // tobj reads line by line and gives up on bytes that are not UTF-8, which old exporters
    // write in comments and names; replace them instead of failing.
    let text: Cow<str> = String::from_utf8_lossy(bytes);
    let (models, materials) = match load(&text, folder, progress) {
        // Normals are not used and texture coordinates rarely, but tobj rejects the
        // "-nan(ind)" or "1.#QNAN0" some writers put there for degenerate faces, and a `usemtl`
        // without a name: neutralise those lines and read again.
        Err(
            tobj::LoadError::NormalParseError
            | tobj::LoadError::TexcoordParseError
            | tobj::LoadError::MaterialParseError,
        ) => load(&tidy(&text), folder, progress),
        loaded => loaded,
    }
    .map_err(|e| text!("its OBJ data is not valid ({e})", e = e))?;
    let mut warnings = Vec::new();
    for name in &materials.missing {
        warnings.push(text!(
            "The colours in \"{name}\" could not be read, so the part came in without them.",
            name = name
        ));
    }

    // tobj starts a new model at each change of material; those of one object belong together.
    let mut raw: Vec<Raw> = Vec::new();
    let mut last = None;
    for m in models.iter().filter(|m| m.mesh.indices.len() >= 3) {
        let same = last.is_some_and(|(name, id)| name == &m.name && id != m.mesh.material_id);
        last = Some((&m.name, m.mesh.material_id));
        if !(same || merge && !raw.is_empty()) {
            raw.push(Raw::new(&m.name));
        } else if merge && !same {
            raw[0].objects += 1;
        }
        if let Some(object) = raw.last_mut() {
            object.add(&m.mesh, &materials);
        }
    }
    if folder.is_some() && raw.iter().all(Raw::is_plain) && names_materials_only(&text) {
        warnings.push(NO_LIBRARY.into());
    }

    let object_count = raw.iter().map(|r| r.objects).sum();
    let count = raw.len();
    let mut objects = Vec::with_capacity(count);
    for (k, r) in raw.into_iter().enumerate() {
        objects.push(Object {
            name: clean_name(Some(&r.name)).filter(|n| !merge && n != "unnamed_object"),
            ..r.object(&materials)?
        });
        progress.report(Stage::Weld, (k + 1) as f64 / count as f64);
    }
    Ok(Loaded {
        objects,
        object_count,
        splittable: object_count > 1 && !merge,
        warnings,
        pictures: materials.pictures.into_iter().map(Found::Named).collect(),
        ..Loaded::default()
    })
}

const NO_LIBRARY: &str = msg!(
    "The file names materials but no .mtl file with their colours, so the part came in without them."
);

/// Whether the file gives its faces materials (`usemtl`) and never says where they are (`mtllib`).
fn names_materials_only(text: &str) -> bool {
    let mut named = false;
    for line in text.lines() {
        let mut words = line.split_whitespace();
        match (words.next(), words.next()) {
            (Some("mtllib"), Some(_)) => return false,
            (Some("usemtl"), Some(_)) => named = true,
            _ => {}
        }
    }
    named
}

/// What the .mtl files give.
#[derive(Default)]
struct Materials {
    colors: Vec<Option<[u8; 3]>>,
    /// Each material's picture, an index into `pictures`.
    picture_of: Vec<u32>,
    pictures: Vec<String>,
    /// Libraries that could not be read.
    missing: Vec<String>,
}

impl Materials {
    fn new(list: Vec<tobj::Material>, missing: Vec<String>) -> Materials {
        let mut out = Materials {
            missing,
            ..Materials::default()
        };
        for m in list {
            out.colors.push(
                m.diffuse
                    .map(|c| c.map(|x| (x.clamp(0.0, 1.0) * 255.0).round() as u8)),
            );
            let name = m
                .diffuse_texture
                .as_deref()
                .map(picture_name)
                .filter(|n| !n.is_empty());
            out.picture_of.push(name.map_or(NO_PICTURE, |name| {
                let at = out
                    .pictures
                    .iter()
                    .position(|p| *p == name)
                    .unwrap_or_else(|| {
                        out.pictures.push(name);
                        out.pictures.len() - 1
                    });
                at as u32
            }));
        }
        out
    }
}

/// The file name of a map_Kd line, without the options some writers put before it ("-s 1 1 1 hull.png").
fn picture_name(text: &str) -> String {
    let mut rest = text.trim();
    while let Some(options) = rest.strip_prefix('-') {
        let Some((_, after)) = options.split_once(char::is_whitespace) else {
            break;
        };
        rest = after.trim_start();
        while let Some((word, after)) = rest.split_once(char::is_whitespace) {
            if word.parse::<f32>().is_err() && word != "on" && word != "off" {
                break;
            }
            rest = after.trim_start();
        }
    }
    rest.to_string()
}

/// One object as it is read.
struct Raw {
    name: String,
    /// How many of the file's objects it holds (with `merge`, all).
    objects: usize,
    positions: Vec<f32>,
    indices: Vec<u32>,
    /// Per triangle; None where the file gives no colour.
    colors: Vec<Option<[u8; 3]>>,
    paint: Paint,
}

impl Raw {
    fn new(name: &str) -> Raw {
        Raw {
            name: name.to_string(),
            objects: 1,
            positions: Vec::new(),
            indices: Vec::new(),
            colors: Vec::new(),
            paint: Paint::default(),
        }
    }

    fn add(&mut self, m: &tobj::Mesh, materials: &Materials) {
        let base = (self.positions.len() / 3) as u32;
        self.positions.extend_from_slice(&m.positions);
        self.indices.extend(m.indices.iter().map(|i| base + i));
        let vertices = m.positions.len() / 3;
        let color = m
            .material_id
            .and_then(|i| materials.colors.get(i).copied().flatten());
        let behind = m.vertex_color.as_chunks::<3>().0;
        let behind = (color.is_none() && behind.len() == vertices).then_some(behind);
        let uv = m.texcoords.as_chunks::<2>().0;
        let picture = m
            .material_id
            .and_then(|i| materials.picture_of.get(i).copied())
            .filter(|_| uv.len() == vertices)
            .unwrap_or(NO_PICTURE);
        for t in m.indices.as_chunks::<3>().0 {
            let own = behind.map(|b| {
                mean(t.map(|v| b[v as usize].map(|x| (x.clamp(0.0, 1.0) * 255.0).round() as u8)))
            });
            self.colors.push(color.or(own));
            if picture == NO_PICTURE {
                self.paint.push(NO_PICTURE, [[0.0; 2]; 3]);
            } else {
                self.paint.push(picture, t.map(|v| uv[v as usize]));
            }
        }
    }

    /// Whether the file gives none of its triangles a colour.
    fn is_plain(&self) -> bool {
        self.colors.iter().all(Option::is_none)
    }

    fn object(self, materials: &Materials) -> Result<Object, Text> {
        let (color, colors) = if self.is_plain() {
            (None, None)
        } else {
            settle(
                self.colors
                    .into_iter()
                    .map(|c| c.unwrap_or(DEFAULT_COLOR))
                    .collect(),
            )
        };
        Ok(Object {
            mesh: weld_indexed(&self.positions, &self.indices)?,
            color,
            colors,
            paint: (!materials.pictures.is_empty()).then_some(self.paint),
            ..Object::default()
        })
    }
}

fn load(
    text: &str,
    folder: Option<&Path>,
    progress: &mut Progress,
) -> Result<(Vec<tobj::Model>, Materials), tobj::LoadError> {
    let options = tobj::LoadOptions {
        triangulate: true,
        single_index: true,
        ignore_points: true,
        ignore_lines: true,
    };
    let mut reader = ProgressReader {
        data: text.as_bytes(),
        pos: 0,
        reported: 0,
        progress,
    };
    let missing = RefCell::new(Vec::new());
    let (models, list) = tobj::load_obj_buf(&mut reader, &options, |name| {
        let Some(folder) = folder else {
            return Err(tobj::LoadError::OpenFileFailed);
        };
        let name = name.to_string_lossy();
        let read = beside(folder, &name)
            .and_then(|path| std::fs::read(path).ok())
            .map(|bytes| tobj::load_mtl_buf(&mut String::from_utf8_lossy(&bytes).as_bytes()));
        match read {
            Some(Ok(found)) => Ok(found),
            _ => {
                missing.borrow_mut().push(name.into_owned());
                Err(tobj::LoadError::OpenFileFailed)
            }
        }
    })?;
    Ok((
        models,
        Materials::new(list.unwrap_or_default(), missing.into_inner()),
    ))
}

/// The text with every `vn` line as "vn 0 0 0", every `vt` line as "vt 0 0" and every `usemtl`
/// without a name blank, line for line, so the faces still refer to the same entries.
fn tidy(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for line in text.split_inclusive('\n') {
        let mut words = line.split_whitespace();
        match (words.next(), words.next()) {
            (Some("vn"), _) => out.push_str("vn 0 0 0\n"),
            (Some("vt"), _) => out.push_str("vt 0 0\n"),
            (Some("usemtl"), None) => out.push('\n'),
            _ => out.push_str(line),
        }
    }
    out
}

/// Feeds tobj from memory and reports how far parsing has got.
struct ProgressReader<'d, 'p, 'q> {
    data: &'d [u8],
    pos: usize,
    reported: usize,
    progress: &'p mut Progress<'q>,
}

impl Read for ProgressReader<'_, '_, '_> {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        let n = (&self.data[self.pos..]).read(buf)?;
        self.consume(n);
        Ok(n)
    }
}

impl BufRead for ProgressReader<'_, '_, '_> {
    fn fill_buf(&mut self) -> io::Result<&[u8]> {
        let end = (self.pos + (64 << 10)).min(self.data.len());
        Ok(&self.data[self.pos..end])
    }

    fn consume(&mut self, n: usize) {
        self.pos = (self.pos + n).min(self.data.len());
        if self.pos - self.reported >= 1 << 20 {
            self.reported = self.pos;
            self.progress.report(
                Stage::Parse,
                self.pos as f64 / self.data.len().max(1) as f64,
            );
        }
    }
}

/// OBJ with one `o` per part and 1-based indices counted across the whole file.
pub fn write<W: Write>(w: W, parts: &[NamedMesh]) -> io::Result<W> {
    write_painted(w, "", parts, &[])
}

fn material(look: &Look, t: usize) -> String {
    match look.paint.as_ref().map(|p| p.picture[t]) {
        Some(k) if k != NO_PICTURE => format!("picture_{}", k + 1),
        _ => format!("color_{}", &super::scene::hex(look.colors[t])[1..]),
    }
}

/// `write` with the parts' colours and pictures, whose materials lie in `companions`, named after `title`.
pub fn write_painted<W: Write>(
    mut w: W,
    title: &str,
    parts: &[NamedMesh],
    looks: &[Option<Look>],
) -> io::Result<W> {
    writeln!(w, "# tricky3D")?;
    if looks.iter().any(Option::is_some) {
        writeln!(w, "mtllib {title}.mtl")?;
    }
    let mut base = 1u64;
    let mut uv_base = 1u64;
    for (k, p) in parts.iter().enumerate() {
        let name = clean_name(Some(p.name)).unwrap_or_else(|| format!("Object {}", k + 1));
        writeln!(w, "o {name}")?;
        for v in p.mesh.positions.as_chunks::<3>().0 {
            writeln!(w, "v {} {} {}", v[0], v[1], v[2])?;
        }
        let look = look_of(looks, k, p.mesh.triangle_count());
        let paint = look.and_then(|l| l.paint.as_ref());
        for uv in paint.iter().flat_map(|p| p.uv.as_chunks::<2>().0) {
            writeln!(w, "vt {} {}", uv[0], uv[1])?;
        }
        let mut current = String::new();
        for (t, corners) in p.mesh.indices.as_chunks::<3>().0.iter().enumerate() {
            if let Some(look) = look {
                let name = material(look, t);
                if name != current {
                    writeln!(w, "usemtl {name}")?;
                    current = name;
                }
            }
            let [a, b, c] = corners.map(|v| base + u64::from(v));
            if paint.is_some_and(|p| p.picture[t] != NO_PICTURE) {
                let uv = uv_base + 3 * t as u64;
                writeln!(w, "f {a}/{uv} {b}/{} {c}/{}", uv + 1, uv + 2)?;
            } else {
                writeln!(w, "f {a} {b} {c}")?;
            }
        }
        uv_base += paint.map_or(0, |p| p.uv.len() as u64 / 2);
        base += p.mesh.vertex_count() as u64;
    }
    Ok(w)
}

/// The colours the parts have on triangles without a picture, and the pictures (by index) of the others.
fn used(parts: &[NamedMesh], looks: &[Option<Look>]) -> (BTreeSet<[u8; 3]>, BTreeSet<u32>) {
    let mut colors = BTreeSet::new();
    let mut used = BTreeSet::new();
    for (k, p) in parts.iter().enumerate() {
        let Some(look) = look_of(looks, k, p.mesh.triangle_count()) else {
            continue;
        };
        for (t, c) in look.colors.iter().enumerate() {
            match look.paint.as_ref().map(|p| p.picture[t]) {
                Some(k) if k != NO_PICTURE => used.insert(k),
                _ => colors.insert(*c),
            };
        }
    }
    (colors, used)
}

/// The file picture `k` goes to.
fn picture_file(title: &str, k: u32, picture: &Picture) -> String {
    let ext = paint::extension(paint::kind(&picture.bytes).unwrap_or_default());
    format!("{title}_{}.{ext}", k + 1)
}

/// The names of `companions`.
pub fn companion_names(
    title: &str,
    parts: &[NamedMesh],
    looks: &[Option<Look>],
    pictures: &[Picture],
) -> Vec<String> {
    let picture = |k: u32| Some(picture_file(title, k, pictures.get(k as usize)?));
    std::iter::once(format!("{title}.mtl"))
        .chain(used(parts, looks).1.into_iter().filter_map(picture))
        .collect()
}

/// The files `write_painted`'s colours lie in: "<title>.mtl", and each picture used as "<title>_1.png" and so on.
pub fn companions(
    title: &str,
    parts: &[NamedMesh],
    looks: &[Option<Look>],
    pictures: &[Picture],
) -> Vec<(String, Vec<u8>)> {
    let (colors, used) = used(parts, looks);
    let mut out = Vec::new();
    let mut text = String::from("# tricky3D\n");
    for c in colors {
        let [r, g, b] = c.map(|x| f64::from(x) / 255.0);
        text += &format!(
            "newmtl color_{}\nKd {r:.6} {g:.6} {b:.6}\n",
            &super::scene::hex(c)[1..]
        );
    }
    for k in used {
        text += &format!("newmtl picture_{}\nKd 1 1 1\n", k + 1);
        if let Some(p) = pictures.get(k as usize) {
            let name = picture_file(title, k, p);
            text += &format!("map_Kd {name}\n");
            out.push((name, p.bytes.clone()));
        }
    }
    out.push((format!("{title}.mtl"), text.into_bytes()));
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unreadable_normals_and_texture_coordinates_are_ignored() {
        for bad in [
            "-nan(ind) -nan(ind) -nan(ind)",
            "1.#QNAN0 1.#QNAN0 1.#QNAN0",
        ] {
            let text = format!(
                "v 0 0 0\nv 1 0 0\nv 0 1 0\nvt 1.#IND00 0\nvn {bad}\nf 1/1/1 2/1/1 3/1/1\n"
            );
            let loaded = read(text.as_bytes(), false, &mut Progress::silent())
                .unwrap_or_else(|e| panic!("{bad}: {e}"));
            assert_eq!(loaded.objects[0].mesh.triangle_count(), 1, "{bad}");
        }
        // Positions are still checked.
        let text = b"v 0 0 0\nv 1 -nan(ind) 0\nv 0 1 0\nvn 1.#QNAN0 0 0\nf 1//1 2//1 3//1\n";
        let err = read(text, false, &mut Progress::silent()).unwrap_err();
        assert!(err.starts_with("its OBJ data is not valid"), "{err}");
    }

    #[test]
    fn a_usemtl_without_a_name_is_ignored() {
        let text = b"v 0 0 0\nv 1 0 0\nv 0 1 0\nv 0 0 1\nusemtl \nf 1 2 3\nusemtl\nf 1 2 4\n";
        let loaded = read(text, false, &mut Progress::silent()).unwrap();
        assert_eq!(loaded.objects[0].mesh.triangle_count(), 2);
    }
}
