//! 3MF, following the 3MF Core specification: the root model is found through _rels/.rels,
//! elements may use any namespace prefix, all six units are converted to millimetres, objects hold
//! a mesh or components (recursive, transforms composed, loops rejected), and each build item
//! becomes one part. Components and items that point into another model file with the
//! production extension's `p:path` (as Bambu Studio and PrusaSlicer write) are followed.
//!
//! The same reader opens tricky3D projects (src/project.rs), which add metadata on top.

use crate::texts::Text;
use crate::{msg, text};
use std::collections::HashMap;
use std::io::{self, BufWriter, Seek, Write};

use quick_xml::events::{BytesStart, Event};
use quick_xml::name::{Namespace, ResolveResult};
use quick_xml::reader::NsReader;
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipWriter};

use super::paint::{self, Found, Look, NO_PICTURE, Paint, Picture, mean, settle};
use super::xml::{
    Budget, append_text, attribute, entries_ending, find_entry, index, number, open_zip,
    read_entry, unit_scale, utf8, xml_error,
};
use super::{DEFAULT_COLOR, Loaded, NamedMesh, Object};
use crate::mesh::{
    IDENTITY, Matrix, Mesh, fmt_count, linear_determinant, multiply, transform_point, weld_indexed,
};
use crate::progress::{Progress, Stage};

pub const CORE: &str = "http://schemas.microsoft.com/3dmanufacturing/core/2015/02";
pub const PRODUCTION: &str = "http://schemas.microsoft.com/3dmanufacturing/production/2015/06";
const MATERIAL: &str = "http://schemas.microsoft.com/3dmanufacturing/material/2015/02";
const MODEL_RELATIONSHIP: &str = "http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel";
const TEXTURE_RELATIONSHIP: &str = "http://schemas.microsoft.com/3dmanufacturing/2013/01/3dtexture";
const DEFAULT_MODEL: &str = "3D/3dmodel.model";

/// Metadata entries as (name, value). A name whose prefix the model declares becomes
/// "{namespace}local", so "tricky3d:platform" reads back whatever prefix another writer chose.
pub type Metadata = Vec<(String, String)>;

/// One build item, ready to become a part.
#[derive(Debug)]
pub struct Item {
    /// The `name` of the object the item places.
    pub object_name: Option<String>,
    /// The item's transform with the unit applied to its translation.
    pub matrix: Matrix,
    /// The object's mesh with component transforms and the unit baked in, welded.
    pub mesh: Mesh,
    /// The object's `<metadatagroup>` entries.
    pub metadata: Metadata,
    pub color: Option<[u8; 3]>,
    pub colors: Option<Vec<u8>>,
    /// Its pictures are indices into the package's.
    pub paint: Option<Paint>,
}

#[derive(Debug)]
pub struct Package {
    pub items: Vec<Item>,
    /// Millimetres per unit of the file (millimetres when it names none, as 3MF says).
    pub unit: f64,
    /// Model-level `<metadata>` of the root model.
    pub metadata: Metadata,
    pub warnings: Vec<Text>,
    pub pictures: Vec<Found>,
}

impl Package {
    pub fn into_loaded(self) -> Loaded {
        let object_count = self.items.len();
        let objects = self
            .items
            .into_iter()
            .map(|item| Object {
                name: item.object_name,
                matrix: Some(item.matrix),
                mesh: item.mesh,
                color: item.color,
                colors: item.colors,
                paint: item.paint,
            })
            .collect();
        Loaded {
            objects,
            object_count,
            splittable: object_count > 1,
            warnings: self.warnings,
            unit: Some(self.unit),
            pictures: self.pictures,
        }
    }

    pub fn metadata_value(&self, key: &str) -> Option<&str> {
        self.metadata
            .iter()
            .find(|(k, _)| k == key)
            .map(|(_, v)| v.as_str())
    }
}

/// Reads a 3MF package (a zip) into one welded mesh per build item.
pub fn read(bytes: &[u8], progress: &mut Progress) -> Result<Package, Text> {
    let mut zip = open_zip(bytes)?;
    let root = root_model_name(&mut zip)?;
    let root_key = part_key(&root);
    let total: u64 = entries_ending(&mut zip, ".model")
        .iter()
        .map(|(_, size)| size)
        .sum::<u64>()
        .max(1);

    // Load the root model and every model file it reaches through p:path. One budget counts what
    // all of them hold, so splitting a huge mesh over several files does not get past it.
    let mut models: HashMap<String, Model> = HashMap::new();
    let mut queue = vec![root.clone()];
    let mut parsed = 0u64;
    let mut held = Budget::default();
    while let Some(name) = queue.pop() {
        let key = part_key(&name);
        if models.contains_key(&key) {
            continue;
        }
        let actual = find_entry(&zip, &name).ok_or_else(|| {
            text!(
                "it refers to a model part that is missing ({name})",
                name = name.trim_start_matches('/')
            )
        })?;
        let data = read_entry(&mut zip, &actual)?;
        let size = data.len() as u64;
        let text = utf8(&data, msg!("3D model"))?;
        let model = parse_model(text, &mut held, &mut |f| {
            progress.report(
                Stage::Parse,
                (parsed as f64 + f * size as f64) / total as f64,
            )
        })?;
        parsed += size;
        queue.extend(model.referenced_paths().map(str::to_string));
        models.insert(key, model);
    }
    let Some(root_model) = models.get(&root_key) else {
        return Err(text!("its 3D model is missing"));
    };

    let mut warnings = Vec::new();
    let scale = match root_model.unit.as_deref() {
        None => 1.0,
        Some(unit) => unit_scale(unit).unwrap_or_else(|| {
            warnings.push(text!(
                "The unit \"{unit}\" is unknown, so the sizes were read as millimetres.",
                unit = unit
            ));
            1.0
        }),
    };
    for ns in &root_model.required {
        if !matches!(ns.as_str(), CORE | PRODUCTION | MATERIAL) {
            warnings.push(text!("The file needs a 3MF extension tricky3D does not support ({ns}); only the plain meshes were loaded.", ns = ns));
        }
    }
    // An empty build is valid 3MF (an empty tricky3D project); importers report "no triangles".
    let mut items = Vec::with_capacity(root_model.build.len());
    // A second budget for what the build expands to once components repeat their meshes.
    let mut budget = Budget::default();
    let mut sizes = HashMap::new();
    // The pictures used, by their part names in the package.
    let mut used: Vec<String> = Vec::new();
    for (n, item) in root_model.build.iter().enumerate() {
        let path = item
            .path
            .as_deref()
            .map(part_key)
            .unwrap_or_else(|| root_key.clone());
        let object = models
            .get(&path)
            .and_then(|m| m.objects.get(&item.object))
            .ok_or_else(|| {
                text!(
                    "its build refers to object {id}, which does not exist",
                    id = item.object
                )
            })?;
        let size = measure(&models, &path, item.object, &mut Vec::new(), &mut sizes)?;
        budget.visit(size.uses)?;
        budget.add(size.vertices, size.triangles, true)?;
        let mut pieces = Vec::new();
        flatten(&models, &path, item.object, IDENTITY, &mut pieces);
        let mesh = bake_pieces(&pieces, scale)?;
        let (color, colors, paint) = look_of_pieces(&pieces, &mut used);
        let mut matrix = item.transform;
        for t in &mut matrix[12..15] {
            *t *= scale;
        }
        items.push(Item {
            object_name: object.name.clone(),
            matrix,
            mesh,
            metadata: object.metadata.clone(),
            color,
            colors,
            paint,
        });
        progress.report(Stage::Weld, (n + 1) as f64 / root_model.build.len() as f64);
    }
    let pictures = used
        .into_iter()
        .map(|name| {
            let bare = name.rsplit('/').next().unwrap_or(&name).to_string();
            let bytes = find_entry(&zip, &name).and_then(|n| read_entry(&mut zip, &n).ok());
            Found::Held(Picture {
                name: bare,
                bytes: bytes.unwrap_or_default(),
            })
        })
        .collect();
    Ok(Package {
        pictures,
        items,
        unit: scale,
        metadata: root_model.metadata.clone(),
        warnings,
    })
}

/// Zip entry names compare without case or a leading slash.
fn part_key(name: &str) -> String {
    name.trim_start_matches('/').to_ascii_lowercase()
}

/// The root model's part name from _rels/.rels, or the conventional name.
fn root_model_name(zip: &mut super::xml::Zip) -> Result<String, Text> {
    if let Some(rels) = find_entry(zip, "_rels/.rels") {
        let data = read_entry(zip, &rels)?;
        let text = utf8(&data, msg!("package relationships"))?;
        let mut reader = NsReader::from_str(text);
        loop {
            match reader.read_event() {
                Ok(Event::Start(e) | Event::Empty(e))
                    if e.local_name().as_ref() == "Relationship" =>
                {
                    let (mut target, mut kind) = (None, None);
                    for attr in e.attributes().flatten() {
                        match attr.key.as_ref() {
                            "Target" => target = Some(attr.value.to_string()),
                            "Type" => kind = Some(attr.value.to_string()),
                            _ => {}
                        }
                    }
                    if let (Some(target), Some(MODEL_RELATIONSHIP)) = (target, kind.as_deref())
                        && find_entry(zip, &target).is_some()
                    {
                        return Ok(target);
                    }
                }
                Ok(Event::Eof) | Err(_) => break,
                _ => {}
            }
        }
    }
    find_entry(zip, DEFAULT_MODEL).ok_or_else(|| text!("it is not a 3MF file (it has no 3D model)"))
}

// ---------------------------------------------------------------------------------------------
// Model files

#[derive(Debug, Default)]
struct RawMesh {
    positions: Vec<f64>,
    indices: Vec<u32>,
    /// What each triangle is painted with; empty when none names anything.
    props: Vec<Prop>,
}

/// A triangle's `pid` and its corners' entries in that group (`p1`, `p2`, `p3`).
#[derive(Clone, Copy, Debug)]
struct Prop {
    group: u32,
    at: [u32; 3],
}

/// A property group: colours, or places on a picture.
#[derive(Debug)]
enum Group {
    Colors(Vec<[u8; 3]>),
    Places { texture: u32, uv: Vec<[f32; 2]> },
}

/// "#RRGGBB" or "#RRGGBBAA".
fn hex_color(text: &str) -> Option<[u8; 3]> {
    let digits = text
        .trim()
        .strip_prefix('#')
        .filter(|d| d.is_ascii() && d.len() >= 6)?;
    let part = |k: usize| u8::from_str_radix(&digits[k..k + 2], 16).ok();
    Some([part(0)?, part(2)?, part(4)?])
}

#[derive(Debug)]
enum Content {
    Mesh(RawMesh),
    Components(Vec<Component>),
    Empty,
}

#[derive(Debug)]
struct Component {
    object: u32,
    path: Option<String>,
    transform: Matrix,
}

impl Component {
    /// The model file of the object it places; without p:path, the one it is in.
    fn model_path(&self, parent: &str) -> String {
        self.path
            .as_deref()
            .map(part_key)
            .unwrap_or_else(|| parent.to_string())
    }
}

#[derive(Debug)]
struct ObjectDef {
    name: Option<String>,
    content: Content,
    metadata: Metadata,
}

#[derive(Debug)]
struct BuildItem {
    object: u32,
    path: Option<String>,
    transform: Matrix,
}

#[derive(Debug, Default)]
struct Model {
    unit: Option<String>,
    /// Namespaces of the `requiredextensions` prefixes.
    required: Vec<String>,
    objects: HashMap<u32, ObjectDef>,
    build: Vec<BuildItem>,
    metadata: Metadata,
    groups: HashMap<u32, Group>,
    /// The picture's part name of each texture2d.
    textures: HashMap<u32, String>,
}

impl Model {
    fn referenced_paths(&self) -> impl Iterator<Item = &str> {
        let components = self.objects.values().flat_map(|o| match &o.content {
            Content::Components(list) => list
                .iter()
                .filter_map(|c| c.path.as_deref())
                .collect::<Vec<_>>(),
            _ => Vec::new(),
        });
        components.chain(self.build.iter().filter_map(|b| b.path.as_deref()))
    }
}

/// Where an element sits, for the elements tricky3D reads.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Tag {
    Model,
    ModelMetadata,
    Resources,
    Object,
    MetadataGroup,
    ObjectMetadata,
    Mesh,
    Vertices,
    Vertex,
    Triangles,
    Triangle,
    Components,
    Component,
    Build,
    Item,
    ColorGroup,
    Color,
    Texture,
    PlaceGroup,
    Place,
    Other,
}

/// The materials extension's elements, and the core's base materials, which work the same way.
fn material_tag(parent: Option<Tag>, local: &str) -> Tag {
    match (parent, local) {
        (Some(Tag::Resources), "colorgroup" | "basematerials") => Tag::ColorGroup,
        (Some(Tag::ColorGroup), "color" | "base") => Tag::Color,
        (Some(Tag::Resources), "texture2d") => Tag::Texture,
        (Some(Tag::Resources), "texture2dgroup") => Tag::PlaceGroup,
        (Some(Tag::PlaceGroup), "tex2coord") => Tag::Place,
        _ => Tag::Other,
    }
}

fn tag_for(parent: Option<Tag>, local: &str) -> Tag {
    match (parent, local) {
        (None, "model") => Tag::Model,
        (Some(Tag::Model), "metadata") => Tag::ModelMetadata,
        (Some(Tag::Model), "resources") => Tag::Resources,
        (Some(Tag::Resources), "object") => Tag::Object,
        (Some(Tag::Object), "metadatagroup") => Tag::MetadataGroup,
        (Some(Tag::MetadataGroup), "metadata") => Tag::ObjectMetadata,
        (Some(Tag::Object), "mesh") => Tag::Mesh,
        (Some(Tag::Mesh), "vertices") => Tag::Vertices,
        (Some(Tag::Vertices), "vertex") => Tag::Vertex,
        (Some(Tag::Mesh), "triangles") => Tag::Triangles,
        (Some(Tag::Triangles), "triangle") => Tag::Triangle,
        (Some(Tag::Object), "components") => Tag::Components,
        (Some(Tag::Components), "component") => Tag::Component,
        (Some(Tag::Model), "build") => Tag::Build,
        (Some(Tag::Build), "item") => Tag::Item,
        _ => material_tag(parent, local),
    }
}

/// State while one model file is parsed.
#[derive(Default)]
struct ModelParser {
    model: Model,
    /// Prefix → namespace, from the `<model>` element.
    prefixes: HashMap<String, String>,
    object: Option<(u32, ObjectDef)>,
    mesh: RawMesh,
    components: Vec<Component>,
    /// (name, text so far) of the `<metadata>` being read.
    metadata: Option<(String, String)>,
    /// The object's own pid and pindex.
    default: Option<Prop>,
    /// The property group being read.
    group: Option<(u32, Group)>,
}

fn parse_model(
    text: &str,
    budget: &mut Budget,
    progress: &mut dyn FnMut(f64),
) -> Result<Model, Text> {
    let mut reader = NsReader::from_str(text);
    let mut parser = ModelParser::default();
    let mut stack: Vec<Tag> = Vec::new();
    let mut elements = 0usize;
    loop {
        let event = reader
            .read_event()
            .map_err(|e| xml_error(msg!("3D model"), &e))?;
        match &event {
            Event::Start(e) | Event::Empty(e) => {
                let (ns, local) = reader.resolver().resolve_element(e.name());
                let material = matches!(ns, ResolveResult::Bound(Namespace(n)) if n == MATERIAL);
                let core = match ns {
                    ResolveResult::Bound(Namespace(n)) => n == CORE,
                    // Some writers leave out the namespace declaration; read those as core.
                    ResolveResult::Unbound => true,
                    ResolveResult::Unknown(_) => false,
                };
                let tag = if core {
                    tag_for(stack.last().copied(), local.as_ref())
                } else if material {
                    material_tag(stack.last().copied(), local.as_ref())
                } else {
                    Tag::Other
                };
                let is_start = matches!(event, Event::Start(_));
                if tag == Tag::Other {
                    if is_start {
                        // An extension or unknown element: skip it with everything inside.
                        reader
                            .read_to_end(e.name())
                            .map_err(|e| xml_error(msg!("3D model"), &e))?;
                    }
                    continue;
                }
                parser.start(tag, e, &reader, budget)?;
                if is_start {
                    stack.push(tag);
                } else {
                    parser.end(tag)?;
                }
                elements += 1;
                if elements.is_multiple_of(65_536) {
                    progress(reader.buffer_position() as f64 / text.len().max(1) as f64);
                }
            }
            Event::End(_) => {
                if let Some(tag) = stack.pop() {
                    parser.end(tag)?;
                }
            }
            Event::Text(_) | Event::CData(_) | Event::GeneralRef(_) => {
                if let Some((_, value)) = parser.metadata.as_mut() {
                    append_text(value, &event);
                }
            }
            Event::Eof => break,
            _ => {}
        }
    }
    progress(1.0);
    Ok(parser.model)
}

fn bad(what: impl Into<Text>) -> Text {
    text!("its 3D model has {what}", what = what.into())
}

impl ModelParser {
    fn start(
        &mut self,
        tag: Tag,
        e: &BytesStart,
        reader: &NsReader<&[u8]>,
        budget: &mut Budget,
    ) -> Result<(), Text> {
        match tag {
            Tag::Model => {
                for attr in e.attributes().flatten() {
                    let key = attr.key.as_ref();
                    if let Some(prefix) = key.strip_prefix("xmlns:") {
                        self.prefixes
                            .insert(prefix.to_string(), attr.value.to_string());
                    } else if key == "unit" {
                        self.model.unit = Some(attr.value.trim().to_string());
                    } else if key == "requiredextensions" {
                        let required: Vec<String> =
                            attr.value.split_whitespace().map(str::to_string).collect();
                        self.model.required = required;
                    }
                }
                // requiredextensions lists prefixes; keep their namespaces.
                let prefixes = &self.prefixes;
                self.model.required = self
                    .model
                    .required
                    .iter()
                    .map(|p| prefixes.get(p).cloned().unwrap_or_else(|| p.clone()))
                    .collect();
            }
            Tag::ModelMetadata | Tag::ObjectMetadata => {
                let name = attribute(e, "name").unwrap_or_default();
                self.metadata = Some((self.metadata_key(&name), String::new()));
            }
            Tag::Object => {
                let id = attribute(e, "id")
                    .as_deref()
                    .and_then(index)
                    .ok_or_else(|| bad(msg!("an object without a valid id")))?;
                let name = attribute(e, "name");
                let whole = |key: &str| attribute(e, key).as_deref().and_then(index);
                self.default = whole("pid").map(|group| Prop {
                    group,
                    at: [whole("pindex").unwrap_or(0); 3],
                });
                self.object = Some((
                    id,
                    ObjectDef {
                        name,
                        content: Content::Empty,
                        metadata: Vec::new(),
                    },
                ));
            }
            Tag::Mesh => self.mesh = RawMesh::default(),
            Tag::Vertex => {
                budget.add(1, 0, false)?;
                let mut p = [None; 3];
                for attr in e.attributes().with_checks(false).flatten() {
                    let axis = match attr.key.as_ref() {
                        "x" => 0,
                        "y" => 1,
                        "z" => 2,
                        _ => continue,
                    };
                    p[axis] = number(&attr.value);
                }
                let [Some(x), Some(y), Some(z)] = p else {
                    return Err(bad(text!(
                        "a vertex that is not a number (vertex {number})",
                        number = fmt_count(self.mesh.positions.len() as u64 / 3 + 1)
                    )));
                };
                self.mesh.positions.extend_from_slice(&[x, y, z]);
            }
            Tag::Triangle => {
                budget.add(0, 1, false)?;
                let mut v = [None; 3];
                let (mut group, mut at) = (None, [None; 3]);
                for attr in e.attributes().with_checks(false).flatten() {
                    let k = match attr.key.as_ref() {
                        "pid" => {
                            group = index(&attr.value);
                            continue;
                        }
                        "p1" => {
                            at[0] = index(&attr.value);
                            continue;
                        }
                        "p2" => {
                            at[1] = index(&attr.value);
                            continue;
                        }
                        "p3" => {
                            at[2] = index(&attr.value);
                            continue;
                        }
                        "v1" => 0,
                        "v2" => 1,
                        "v3" => 2,
                        _ => continue,
                    };
                    v[k] = index(&attr.value);
                }
                let [Some(a), Some(b), Some(c)] = v else {
                    return Err(bad(text!(
                        "a triangle without valid corners (triangle {number})",
                        number = fmt_count(self.mesh.indices.len() as u64 / 3 + 1)
                    )));
                };
                let own = at[0].and_then(|first| {
                    Some(Prop {
                        group: group.or(self.default.map(|d| d.group))?,
                        at: [first, at[1].unwrap_or(first), at[2].unwrap_or(first)],
                    })
                });
                if let Some(prop) = own.or(self.default) {
                    let before = self.mesh.indices.len() / 3;
                    self.mesh.props.resize(
                        before,
                        Prop {
                            group: 0,
                            at: [0; 3],
                        },
                    );
                    self.mesh.props.push(prop);
                }
                self.mesh.indices.extend_from_slice(&[a, b, c]);
            }
            Tag::ColorGroup | Tag::PlaceGroup => {
                let whole = |key: &str| attribute(e, key).as_deref().and_then(index);
                let group = if tag == Tag::ColorGroup {
                    Group::Colors(Vec::new())
                } else {
                    Group::Places {
                        texture: whole("texid").unwrap_or(0),
                        uv: Vec::new(),
                    }
                };
                self.group = whole("id").map(|id| (id, group));
            }
            Tag::Color => {
                let text = attribute(e, "color").or_else(|| attribute(e, "displaycolor"));
                let color = text.as_deref().and_then(hex_color).unwrap_or(DEFAULT_COLOR);
                if let Some((_, Group::Colors(list))) = &mut self.group {
                    list.push(color);
                }
            }
            Tag::Place => {
                let along = |key: &str| {
                    let value = attribute(e, key).as_deref().and_then(number);
                    value.unwrap_or(0.0) as f32
                };
                if let Some((_, Group::Places { uv, .. })) = &mut self.group {
                    uv.push([along("u"), along("v")]);
                }
            }
            Tag::Texture => {
                let id = attribute(e, "id").as_deref().and_then(index);
                if let Some((id, path)) = id.zip(attribute(e, "path")) {
                    self.model.textures.insert(id, path);
                }
            }
            Tag::Components => self.components.clear(),
            Tag::Component => {
                budget.visit(1)?;
                let (object, path, transform) = placement(e, reader)?;
                self.components.push(Component {
                    object,
                    path,
                    transform,
                });
            }
            Tag::Item => {
                budget.visit(1)?;
                let (object, path, transform) = placement(e, reader)?;
                self.model.build.push(BuildItem {
                    object,
                    path,
                    transform,
                });
            }
            Tag::Resources
            | Tag::MetadataGroup
            | Tag::Vertices
            | Tag::Triangles
            | Tag::Build
            | Tag::Other => {}
        }
        Ok(())
    }

    fn end(&mut self, tag: Tag) -> Result<(), Text> {
        match tag {
            Tag::ModelMetadata | Tag::ObjectMetadata => {
                if let Some((name, value)) = self.metadata.take() {
                    let entry = (name, value.trim().to_string());
                    match (tag, self.object.as_mut()) {
                        (Tag::ObjectMetadata, Some((_, object))) => object.metadata.push(entry),
                        _ => self.model.metadata.push(entry),
                    }
                }
            }
            Tag::ColorGroup | Tag::PlaceGroup => self.model.groups.extend(self.group.take()),
            Tag::Mesh => {
                let mesh = std::mem::take(&mut self.mesh);
                let count = mesh.positions.len() / 3;
                if mesh.indices.iter().any(|&i| i as usize >= count) {
                    return Err(bad(msg!(
                        "a triangle that refers to a vertex that does not exist"
                    )));
                }
                if let Some((_, object)) = self.object.as_mut() {
                    object.content = Content::Mesh(mesh);
                }
            }
            Tag::Components => {
                if let Some((_, object)) = self.object.as_mut() {
                    object.content = Content::Components(std::mem::take(&mut self.components));
                }
            }
            Tag::Object => {
                if let Some((id, object)) = self.object.take()
                    && self.model.objects.insert(id, object).is_some()
                {
                    return Err(bad(text!("two objects with the id {id}", id = id)));
                }
            }
            _ => {}
        }
        Ok(())
    }

    /// "{namespace}local" for a prefixed name whose prefix the model declares.
    fn metadata_key(&self, name: &str) -> String {
        match name.split_once(':') {
            Some((prefix, local)) => match self.prefixes.get(prefix) {
                Some(ns) => format!("{{{ns}}}{local}"),
                None => name.to_string(),
            },
            None => name.to_string(),
        }
    }
}

/// objectid, p:path and transform of a component or build item.
fn placement(
    e: &BytesStart,
    reader: &NsReader<&[u8]>,
) -> Result<(u32, Option<String>, Matrix), Text> {
    let mut object = None;
    let mut path = None;
    let mut transform = IDENTITY;
    for attr in e.attributes().flatten() {
        let (ns, local) = reader.resolver().resolve_attribute(attr.key);
        match (ns, local.as_ref()) {
            (ResolveResult::Unbound, "objectid") => object = index(&attr.value),
            (ResolveResult::Unbound, "transform") => {
                transform = parse_transform(&attr.value)
                    .ok_or_else(|| bad(msg!("a transform that is not 12 numbers")))?;
            }
            (ResolveResult::Bound(Namespace(PRODUCTION)), "path") => {
                path = Some(attr.value.trim().to_string())
            }
            _ => {}
        }
    }
    let object =
        object.ok_or_else(|| bad(msg!("a component or build item without a valid object id")))?;
    Ok((object, path, transform))
}

/// The 3MF `transform` "m00 m01 m02 m10 m11 m12 m20 m21 m22 m30 m31 m32" (row-vector
/// convention) as a column-major matrix: each 3MF row is one column.
pub fn parse_transform(text: &str) -> Option<Matrix> {
    let values: Vec<f64> = text.split_whitespace().map(number).collect::<Option<_>>()?;
    let [m00, m01, m02, m10, m11, m12, m20, m21, m22, m30, m31, m32] = values.as_slice() else {
        return None;
    };
    Some([
        *m00, *m01, *m02, 0.0, *m10, *m11, *m12, 0.0, *m20, *m21, *m22, 0.0, *m30, *m31, *m32, 1.0,
    ])
}

/// The inverse of `parse_transform`, in shortest round-trip number form.
pub fn format_transform(m: &Matrix) -> String {
    [
        m[0], m[1], m[2], m[4], m[5], m[6], m[8], m[9], m[10], m[12], m[13], m[14],
    ]
    .iter()
    .map(|v| v.to_string())
    .collect::<Vec<_>>()
    .join(" ")
}

/// What one use of an object adds up to once its components repeat their meshes.
#[derive(Clone, Copy)]
struct Size {
    uses: u64,
    vertices: u64,
    triangles: u64,
    /// Component levels below the object.
    levels: usize,
}

/// Sizes an object without repeating anything: each distinct object is measured once and its
/// size reused, so a file whose components multiply past the limits is refused in time that
/// grows with the file, not with what it would expand to. Also rejects loops, nesting deeper
/// than 32 levels and components of missing objects, so `flatten` can follow the components.
fn measure(
    models: &HashMap<String, Model>,
    path: &str,
    id: u32,
    stack: &mut Vec<(String, u32)>,
    sizes: &mut HashMap<(String, u32), Size>,
) -> Result<Size, Text> {
    if stack.iter().any(|(p, i)| p == path && *i == id) {
        return Err(text!("its components refer to each other in a loop"));
    }
    let key = (path.to_string(), id);
    let known = sizes.get(&key).copied();
    if stack.len() + known.map_or(0, |s| s.levels) > 32 {
        return Err(text!("its components are nested more than 32 levels deep"));
    }
    if let Some(size) = known {
        return Ok(size);
    }
    let object = models
        .get(path)
        .and_then(|m| m.objects.get(&id))
        .ok_or_else(|| {
            text!(
                "a component refers to object {id}, which does not exist",
                id = id
            )
        })?;
    let mut size = Size {
        uses: 1,
        vertices: 0,
        triangles: 0,
        levels: 0,
    };
    match &object.content {
        Content::Mesh(mesh) => {
            size.vertices = mesh.positions.len() as u64 / 3;
            size.triangles = mesh.indices.len() as u64 / 3;
        }
        Content::Components(list) => {
            stack.push(key.clone());
            for c in list {
                let child = measure(models, &c.model_path(path), c.object, stack, sizes)?;
                size.uses = size.uses.saturating_add(child.uses);
                size.vertices = size.vertices.saturating_add(child.vertices);
                size.triangles = size.triangles.saturating_add(child.triangles);
                size.levels = size.levels.max(child.levels + 1);
            }
            stack.pop();
        }
        Content::Empty => {}
    }
    sizes.insert(key, size);
    Ok(size)
}

/// A mesh with its transform and the model file its colours are in.
type Placed<'m> = (Matrix, &'m RawMesh, &'m Model);

/// Collects the meshes an object is made of, each with its accumulated component transform.
/// Only for an object `measure` has accepted.
fn flatten<'m>(
    models: &'m HashMap<String, Model>,
    path: &str,
    id: u32,
    matrix: Matrix,
    out: &mut Vec<Placed<'m>>,
) {
    match &models[path].objects[&id].content {
        Content::Mesh(mesh) => out.push((matrix, mesh, &models[path])),
        Content::Components(list) => {
            for c in list {
                let matrix = multiply(&matrix, &c.transform);
                flatten(models, &c.model_path(path), c.object, matrix, out);
            }
        }
        Content::Empty => {}
    }
}

/// Bakes each piece's transform and the unit into f32 vertices, then welds the whole object.
fn bake_pieces(pieces: &[Placed], scale: f64) -> Result<Mesh, Text> {
    let vertices: usize = pieces.iter().map(|(_, m, _)| m.positions.len()).sum();
    let corners: usize = pieces.iter().map(|(_, m, _)| m.indices.len()).sum();
    let mut positions = Vec::with_capacity(vertices);
    let mut indices = Vec::with_capacity(corners);
    for (matrix, mesh, _) in pieces {
        let base = u32::try_from(positions.len() / 3)
            .map_err(|_| text!("it has more vertices than tricky3D can handle"))?;
        let identity = *matrix == IDENTITY;
        for p in mesh.positions.as_chunks::<3>().0 {
            let q = if identity {
                [p[0], p[1], p[2]]
            } else {
                transform_point(matrix, [p[0], p[1], p[2]])
            };
            positions.extend_from_slice(&[
                (q[0] * scale) as f32,
                (q[1] * scale) as f32,
                (q[2] * scale) as f32,
            ]);
        }
        let flip = linear_determinant(matrix) < 0.0;
        for t in mesh.indices.as_chunks::<3>().0 {
            let (b, c) = if flip { (t[2], t[1]) } else { (t[1], t[2]) };
            indices.extend_from_slice(&[base + t[0], base + b, base + c]);
        }
    }
    weld_indexed(&positions, &indices)
}

/// The colours and pictures of the triangles `bake_pieces` makes of the same pieces. `used` lists the pictures.
#[allow(clippy::type_complexity)]
fn look_of_pieces(
    pieces: &[Placed],
    used: &mut Vec<String>,
) -> (Option<[u8; 3]>, Option<Vec<u8>>, Option<Paint>) {
    if pieces.iter().all(|(_, m, _)| m.props.is_empty()) {
        return (None, None, None);
    }
    let mut colors: Vec<Option<[u8; 3]>> = Vec::new();
    let mut paint = Paint::default();
    let mut painted = false;
    for (matrix, mesh, model) in pieces {
        let flip = linear_determinant(matrix) < 0.0;
        for t in 0..mesh.indices.len() / 3 {
            let prop = mesh.props.get(t);
            let (mut color, mut place) = (None, None);
            match prop.and_then(|p| Some((p.at, model.groups.get(&p.group)?))) {
                Some((at, Group::Colors(list))) => {
                    let of = |i: u32| list.get(i as usize).copied();
                    color = (|| Some(mean([of(at[0])?, of(at[1])?, of(at[2])?])))();
                }
                Some((at, Group::Places { texture, uv })) => {
                    let of = |i: u32| uv.get(i as usize).copied().unwrap_or_default();
                    place = model.textures.get(texture).map(|name| (name, at.map(of)));
                }
                None => {}
            }
            colors.push(color);
            match place {
                Some((name, [a, b, c])) => {
                    painted = true;
                    let k = used.iter().position(|u| u == name).unwrap_or_else(|| {
                        used.push(name.clone());
                        used.len() - 1
                    });
                    paint.push(k as u32, if flip { [a, c, b] } else { [a, b, c] });
                }
                None => paint.push(NO_PICTURE, [[0.0; 2]; 3]),
            }
        }
    }
    let (color, colors) = if colors.iter().all(Option::is_none) {
        (None, None)
    } else {
        settle(
            colors
                .into_iter()
                .map(|c| c.unwrap_or(DEFAULT_COLOR))
                .collect(),
        )
    };
    (color, colors, painted.then_some(paint))
}

// ---------------------------------------------------------------------------------------------
// Writing

pub struct ObjectOut<'a> {
    pub name: &'a str,
    pub mesh: &'a Mesh,
    /// Build item transform; None writes the item without one (identity).
    pub transform: Option<Matrix>,
    /// `<metadatagroup>` entries (names must use a declared prefix).
    pub metadata: Vec<(&'a str, String)>,
    pub look: Option<&'a Look>,
}

pub struct ModelOut<'a> {
    /// Extra (prefix, namespace) declarations on `<model>`.
    pub namespaces: &'a [(&'a str, &'a str)],
    pub metadata: Vec<(&'a str, String)>,
    pub objects: Vec<ObjectOut<'a>>,
    /// The pictures the objects' looks use.
    pub pictures: &'a [Picture],
}

pub fn application() -> String {
    format!("tricky3D {}", env!("CARGO_PKG_VERSION"))
}

/// Export 3MF: unit millimetre, one object per part, the transforms already baked.
pub fn write_export<W: Write + Seek>(w: W, parts: &[NamedMesh]) -> io::Result<W> {
    write_painted(w, parts, &[], &[])
}

/// `write_export` with the parts' colours and pictures (PNG and JPEG, the kinds 3MF takes).
pub fn write_painted<W: Write + Seek>(
    w: W,
    parts: &[NamedMesh],
    looks: &[Option<Look>],
    pictures: &[Picture],
) -> io::Result<W> {
    let objects = parts
        .iter()
        .enumerate()
        .map(|(k, p)| ObjectOut {
            look: paint::look_of(looks, k, p.mesh.triangle_count()),
            name: p.name,
            mesh: p.mesh,
            transform: None,
            metadata: Vec::new(),
        })
        .collect();
    write(
        w,
        &ModelOut {
            namespaces: if looks.iter().any(Option::is_some) {
                &[("m", MATERIAL)]
            } else {
                &[]
            },
            metadata: vec![("Application", application())],
            objects,
            pictures,
        },
    )
}

const CONTENT_TYPES: &str = r#"<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/><Default Extension="png" ContentType="image/png"/><Default Extension="jpg" ContentType="image/jpeg"/></Types>
"#;

const RELS: &str = r#"<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>
"#;

/// Writes a complete 3MF package: content types, relationships and the model.
pub fn write<W: Write + Seek>(w: W, model: &ModelOut) -> io::Result<W> {
    let mut zip = ZipWriter::new(w);
    let estimate: u64 = model
        .objects
        .iter()
        .map(|o| o.mesh.vertex_count() as u64 * 64 + o.mesh.triangle_count() as u64 * 48)
        .sum();
    let options = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
    zip.start_file("[Content_Types].xml", options)
        .map_err(io::Error::other)?;
    zip.write_all(CONTENT_TYPES.as_bytes())?;
    zip.start_file("_rels/.rels", options)
        .map_err(io::Error::other)?;
    zip.write_all(RELS.as_bytes())?;
    zip.start_file(DEFAULT_MODEL, options.large_file(estimate > 3 << 30))
        .map_err(io::Error::other)?;
    {
        let mut out = BufWriter::with_capacity(1 << 20, &mut zip);
        write_model(&mut out, model)?;
        out.flush()?;
    }
    let used = used_pictures(model);
    if !used.is_empty() {
        zip.start_file("3D/_rels/3dmodel.model.rels", options)
            .map_err(io::Error::other)?;
        write!(
            zip,
            "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\">"
        )?;
        for &k in &used {
            let target = picture_part(model, k);
            write!(
                zip,
                "<Relationship Target=\"{target}\" Id=\"picture{k}\" Type=\"{TEXTURE_RELATIONSHIP}\"/>"
            )?;
        }
        writeln!(zip, "</Relationships>")?;
        for &k in &used {
            zip.start_file(picture_part(model, k).trim_start_matches('/'), options)
                .map_err(io::Error::other)?;
            zip.write_all(&model.pictures[k as usize].bytes)?;
        }
    }
    zip.finish().map_err(io::Error::other)
}

/// The pictures the objects' triangles use, of the kinds 3MF takes.
fn used_pictures(model: &ModelOut) -> Vec<u32> {
    let mut used: Vec<u32> = model
        .objects
        .iter()
        .filter_map(|o| o.look?.paint.as_ref())
        .flat_map(|p| p.picture.iter().copied())
        .collect();
    used.sort_unstable();
    used.dedup();
    used.retain(|&k| {
        let bytes = model
            .pictures
            .get(k as usize)
            .map(|p| paint::kind(&p.bytes));
        matches!(bytes, Some(Some("image/png" | "image/jpeg")))
    });
    used
}

fn picture_part(model: &ModelOut, k: u32) -> String {
    let kind = paint::kind(&model.pictures[k as usize].bytes).unwrap_or_default();
    format!("/3D/Textures/{}.{}", k + 1, paint::extension(kind))
}

/// Writes an object's colours and places on pictures as property groups from id `next` on, and returns each
/// triangle's `pid` and `p1` (its other corners follow on a picture, and are the same in a colour).
fn write_groups(
    w: &mut impl Write,
    look: &Look,
    used: &[u32],
    first_texture: usize,
    next: &mut usize,
) -> io::Result<Vec<(usize, usize, bool)>> {
    let mut list: Vec<[u8; 3]> = look.colors.clone();
    list.sort_unstable();
    list.dedup();
    let colors = *next;
    *next += 1;
    writeln!(w, "  <m:colorgroup id=\"{colors}\">")?;
    for c in &list {
        writeln!(
            w,
            "   <m:color color=\"{}\"/>",
            super::scene::hex(*c).to_ascii_uppercase()
        )?;
    }
    writeln!(w, "  </m:colorgroup>")?;
    let mut out: Vec<(usize, usize, bool)> = look
        .colors
        .iter()
        .map(|c| (colors, list.binary_search(c).unwrap_or(0), false))
        .collect();
    let Some(paint) = &look.paint else {
        return Ok(out);
    };
    for (n, &k) in used.iter().enumerate() {
        if !paint.picture.contains(&k) {
            continue;
        }
        let id = *next;
        *next += 1;
        writeln!(
            w,
            "  <m:texture2dgroup id=\"{id}\" texid=\"{}\">",
            first_texture + n
        )?;
        let mut count = 0;
        for (t, uv) in paint.uv.as_chunks::<6>().0.iter().enumerate() {
            if paint.picture[t] != k {
                continue;
            }
            for c in uv.as_chunks::<2>().0 {
                writeln!(w, "   <m:tex2coord u=\"{}\" v=\"{}\"/>", c[0], c[1])?;
            }
            out[t] = (id, count, true);
            count += 3;
        }
        writeln!(w, "  </m:texture2dgroup>")?;
    }
    Ok(out)
}

fn write_model(w: &mut impl Write, model: &ModelOut) -> io::Result<()> {
    use super::xml::escape;
    write!(
        w,
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<model unit=\"millimeter\" xml:lang=\"en-US\" xmlns=\"{CORE}\""
    )?;
    for (prefix, ns) in model.namespaces {
        write!(w, " xmlns:{prefix}=\"{}\"", escape(ns))?;
    }
    writeln!(w, ">")?;
    for (name, value) in &model.metadata {
        writeln!(
            w,
            " <metadata name=\"{}\">{}</metadata>",
            escape(name),
            escape(value)
        )?;
    }
    writeln!(w, " <resources>")?;
    // Ids: the objects first, 1 on, then the pictures, then the groups.
    let used = used_pictures(model);
    let first_texture = model.objects.len() + 1;
    let mut next = first_texture + used.len();
    for (n, &k) in used.iter().enumerate() {
        let path = picture_part(model, k);
        let kind = paint::kind(&model.pictures[k as usize].bytes).unwrap_or_default();
        writeln!(
            w,
            "  <m:texture2d id=\"{}\" path=\"{path}\" contenttype=\"{kind}\"/>",
            first_texture + n
        )?;
    }
    for (k, o) in model.objects.iter().enumerate() {
        let props = match o.look {
            Some(look) => write_groups(w, look, &used, first_texture, &mut next)?,
            None => Vec::new(),
        };
        let whole = props
            .first()
            .map(|(pid, p, _)| format!(" pid=\"{pid}\" pindex=\"{p}\""))
            .unwrap_or_default();
        writeln!(
            w,
            "  <object id=\"{}\" type=\"model\" name=\"{}\"{whole}>",
            k + 1,
            escape(o.name)
        )?;
        if !o.metadata.is_empty() {
            writeln!(w, "   <metadatagroup>")?;
            for (name, value) in &o.metadata {
                writeln!(
                    w,
                    "    <metadata name=\"{}\">{}</metadata>",
                    escape(name),
                    escape(value)
                )?;
            }
            writeln!(w, "   </metadatagroup>")?;
        }
        writeln!(w, "   <mesh>\n    <vertices>")?;
        for v in o.mesh.positions.as_chunks::<3>().0 {
            writeln!(
                w,
                "     <vertex x=\"{}\" y=\"{}\" z=\"{}\"/>",
                v[0], v[1], v[2]
            )?;
        }
        writeln!(w, "    </vertices>\n    <triangles>")?;
        for (n, t) in o.mesh.indices.as_chunks::<3>().0.iter().enumerate() {
            write!(
                w,
                "     <triangle v1=\"{}\" v2=\"{}\" v3=\"{}\"",
                t[0], t[1], t[2]
            )?;
            match props.get(n) {
                Some((pid, p, true)) => write!(
                    w,
                    " pid=\"{pid}\" p1=\"{p}\" p2=\"{}\" p3=\"{}\"",
                    p + 1,
                    p + 2
                )?,
                Some((pid, p, false)) => write!(w, " pid=\"{pid}\" p1=\"{p}\"")?,
                None => {}
            }
            writeln!(w, "/>")?;
        }
        writeln!(w, "    </triangles>\n   </mesh>\n  </object>")?;
    }
    writeln!(w, " </resources>\n <build>")?;
    for (k, o) in model.objects.iter().enumerate() {
        match &o.transform {
            Some(m) => writeln!(
                w,
                "  <item objectid=\"{}\" transform=\"{}\"/>",
                k + 1,
                format_transform(m)
            )?,
            None => writeln!(w, "  <item objectid=\"{}\"/>", k + 1)?,
        }
    }
    writeln!(w, " </build>\n</model>")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn transform_maps_rows_to_columns_and_back() {
        let m = parse_transform("1 2 3 4 5 6 7 8 9 10 11 12").unwrap();
        assert_eq!(
            m,
            [
                1.0, 2.0, 3.0, 0.0, 4.0, 5.0, 6.0, 0.0, 7.0, 8.0, 9.0, 0.0, 10.0, 11.0, 12.0, 1.0
            ]
        );
        assert_eq!(format_transform(&m), "1 2 3 4 5 6 7 8 9 10 11 12");
        assert!(parse_transform("1 2 3").is_none());
        assert!(parse_transform("1 2 3 4 5 6 7 8 9 10 11 nan").is_none());
    }

    /// Object 1 is a mesh; object 2 places it with one component; the build places object 2.
    fn model(vertices: usize, triangles: usize) -> String {
        format!(
            r#"<model xmlns="{CORE}"><resources><object id="1"><mesh><vertices>{}</vertices><triangles>{}</triangles></mesh></object><object id="2"><components><component objectid="1"/></components></object></resources><build><item objectid="2"/></build></model>"#,
            r#"<vertex x="0" y="0" z="0"/>"#.repeat(vertices),
            r#"<triangle v1="0" v2="0" v3="0"/>"#.repeat(triangles),
        )
    }

    /// One budget counts every model file of a package; these start it where earlier files left it.
    #[test]
    fn limits_stop_reading_at_the_element_that_crosses_them() {
        use crate::formats::xml::{MAX_TRIANGLES, MAX_VERTICES, MAX_VISITS};
        let mut budget = Budget {
            vertices: MAX_VERTICES - 4,
            ..Budget::default()
        };
        parse_model(&model(3, 1), &mut budget, &mut |_| {}).unwrap();
        let err = parse_model(&model(3, 1), &mut budget, &mut |_| {}).unwrap_err();
        assert_eq!(
            err,
            "it has more than 100,000,000 vertices, which is more than tricky3D can handle"
        );
        assert_eq!(
            budget.vertices,
            MAX_VERTICES + 1,
            "stops at the vertex over"
        );

        let mut budget = Budget {
            triangles: MAX_TRIANGLES - 1,
            ..Budget::default()
        };
        let err = parse_model(&model(3, 2), &mut budget, &mut |_| {}).unwrap_err();
        assert_eq!(
            err,
            "it has more than 50,000,000 triangles, which is more than tricky3D can handle"
        );
        assert_eq!(budget.triangles, MAX_TRIANGLES + 1);

        // Each component and build item is one use of an object.
        let mut budget = Budget {
            visits: MAX_VISITS - 1,
            ..Budget::default()
        };
        let err = parse_model(&model(3, 1), &mut budget, &mut |_| {}).unwrap_err();
        assert_eq!(err, "it repeats its components too many times");

        let mut budget = Budget::default();
        parse_model(&model(3, 1), &mut budget, &mut |_| {}).unwrap();
        assert_eq!(
            (budget.vertices, budget.triangles, budget.visits),
            (3, 1, 2)
        );
    }
}
