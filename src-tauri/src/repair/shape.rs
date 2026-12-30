//! The shape check after a repair script or Wrap part surface: which places of the part's outer
//! surface are gone, which places of the result are new, and how volume, area and shells changed.
//! It looks only at the two meshes, never at what the actions said they did.
//!
//! Both surfaces are sampled (every triangle at its centre, large ones all over, those with a moved
//! corner near their corners too) and each sample's distance to the other surface measured; more than
//! `TOLERANCE` counts:
//! - a sample of the result is new, unless the rim of a hole is about as near as the part's surface:
//!   there the repair closed that hole;
//! - a sample of the part is lost when air touched it, on either side, by the winding numbers of the
//!   part (its triangles oriented first). Solid on both sides means an inner face of overlapping
//!   pieces, which a repair removes. Next to a hole's rim a loss belongs to the damage: loose ends
//!   round a tear.
//!
//! It also looks for pieces that came loose: shells of the result that lie on a shell of the part
//! which mostly went into another one.
//!
//! Zero-thickness plates, filled cavities and filled air pockets all count as lost surface: air
//! touched them.

use crate::texts::{self, Text};
use crate::{msg, text};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::atomic::Ordering;

use serde::{Deserialize, Serialize};

use super::arrangement::par_chunks;
use super::bvh::{self, Aabb, Bvh};
use super::exact::{self, P3, add, dot, scale, sub};
use super::levelset::segment_hit;
use super::topology::{Edges, Link, NONE, components};
use super::{Control, RepairResult, doubles, flipped};
use crate::analysis::compare::closest_on_triangle;
use crate::mesh::{self, IDENTITY, Matrix, Mesh, fmt_count, linear_determinant};

/// mm: what lies further than this from the other surface has changed.
pub const TOLERANCE: f64 = 0.05;
/// The most places a check lists.
pub const MOST_PLACES: usize = 200;
/// Samples spread over a surface by area, besides those every triangle gets.
const SAMPLES: f64 = 200_000.0;
/// mm: a loss this close to the rim of a hole belongs to the damage.
const TORN: f64 = 0.5;
/// How many times as far as the part's surface a hole's rim may be from a patch over that hole:
/// other pieces of the part can pass nearer to the patch than the rim does.
const RIM_REACH: f64 = 2.0;
/// mm: how far on either side of a face the winding number is taken.
const BESIDE: f64 = 0.01;
/// The damage does not explain a change of more than this share of the surface, or one place of more
/// than this many mm².
const MOST_SHARE: f64 = 0.005;
const MOST_PLACE: f64 = 4.0;

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Kind {
    /// Outer surface of the part that the result does not have.
    Lost,
    /// Surface of the result where the part had none.
    New,
    /// Surface over one of the part's holes.
    Filled,
    /// Loose ends of the part round a hole, gone.
    Torn,
}

impl Kind {
    /// What the damage does not explain.
    fn unexplained(self) -> bool {
        matches!(self, Kind::Lost | Kind::New)
    }
}

/// One place that changed: triangles of one kind that share corners.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Place {
    pub kind: Kind,
    /// mm².
    pub area: f64,
    /// mm, the furthest a sample lies from the other surface.
    pub distance: f64,
    /// [min, max] corners, mm.
    pub bounds: Aabb,
}

/// A shell of the result that was joined to the rest of the part.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Loose {
    /// mm³.
    pub volume: f64,
    /// [min, max] corners, mm.
    pub bounds: Aabb,
    /// One of its triangles in the result, for the window to find the rest by.
    pub triangle: u32,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Shape {
    /// mm² of each kind.
    pub lost: f64,
    pub new: f64,
    pub filled: f64,
    pub torn: f64,
    /// Before and after: mm³, mm² and shells. Before, overlapping pieces count one by one. The volume
    /// leaves out sheets that were drawn on both sides.
    pub volume: [f64; 2],
    pub area: [f64; 2],
    pub shells: [u64; 2],
    /// What the damage does not explain first, the largest first; at most `MOST_PLACES`.
    pub places: Vec<Place>,
    pub place_count: usize,
    /// Pieces that came loose, the largest first.
    pub loose: Vec<Loose>,
    /// More changed than the damage explains, or a piece came loose.
    pub alarming: bool,
    /// One or two sentences for the repair panel.
    pub summary: Vec<Text>,
    /// Per triangle of the result: 0 as it was, 1 new, 2 over a hole, 3 beside lost surface.
    #[serde(skip)]
    pub codes: Vec<u32>,
}

/// Compares `after`, a repair's result, with the part `before` it.
pub fn check(before: &Mesh, after: &Mesh, control: &mut Control) -> RepairResult<Shape> {
    control.check()?;
    let (single, _, copies) = doubles::remove_doubles(before);
    let sheets: HashSet<Corners> = match copies {
        0 => HashSet::new(),
        _ => (doubles::two_sided(before, control)?.iter())
            .map(|&t| corners_of(before, t))
            .collect(),
    };
    let part = Surface::new(flipped::orient(&single, &mut control.sub(0.0, 0.05))?.0);
    control.check()?;
    // Of copies one counts, before and after.
    let (once, kept, _) = doubles::remove_doubles(after);
    let result = Surface::new(once);
    control.progress(0.1);

    let mut codes = vec![0u32; after.triangle_count()];
    let gains = changed(&result, &part, &mut control.sub(0.1, 0.5), |p, _, off| {
        Some(if part.rim_within(p, RIM_REACH * off()) {
            Kind::Filled
        } else {
            Kind::New
        })
    })?;
    for g in &gains {
        codes[kept[g.triangle as usize] as usize] = if g.kind == Kind::New { 1 } else { 2 };
    }
    let losses = changed(&part, &result, &mut control.sub(0.5, 0.95), |p, n, _| {
        part.touches_air(p, n).then(|| {
            if part.rim_within(p, TORN) {
                Kind::Torn
            } else {
                Kind::Lost
            }
        })
    })?;
    for l in losses.iter().filter(|l| l.kind == Kind::Lost) {
        if let Some(&t) = kept.get(l.nearest as usize)
            && codes[t as usize] == 0
        {
            codes[t as usize] = 3;
        }
    }

    let mut places = places_of(&result.mesh, &gains);
    places.extend(places_of(&part.mesh, &losses));
    places.sort_by(|a, b| {
        (b.kind.unexplained(), b.area)
            .partial_cmp(&(a.kind.unexplained(), a.area))
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    let total = |kind: Kind| -> f64 {
        places
            .iter()
            .filter(|p| p.kind == kind)
            .map(|p| p.area)
            .sum()
    };
    let (was, is) = (mesh::stats(&part.mesh), mesh::stats(&result.mesh));
    let (lost, new) = (total(Kind::Lost), total(Kind::New));
    let mut loose = match is.shells {
        0 | 1 => Vec::new(),
        _ => came_loose(&part, &result, &mut control.sub(0.95, 1.0))?,
    };
    for l in &mut loose {
        l.triangle = kept[l.triangle as usize];
    }
    let hollow = filled_hollow(&single, &result, is.volume, control)?;
    let much = lost > MOST_SHARE * was.area
        || new > MOST_SHARE * is.area
        || places
            .iter()
            .any(|p| p.kind.unexplained() && p.area > MOST_PLACE);
    let mut shape = Shape {
        lost,
        new,
        filled: total(Kind::Filled),
        torn: total(Kind::Torn),
        // The oriented copy may have lost the cavity in the same way.
        volume: [
            hollow.as_ref().map_or_else(
                || was.volume - sheet_volume(&part.mesh, &sheets),
                |h| h.before - sheet_volume(&single, &sheets),
            ),
            is.volume - sheet_volume(&result.mesh, &sheets),
        ],
        area: [was.area, is.area],
        shells: [was.shells, is.shells],
        alarming: much || !loose.is_empty() || hollow.is_some(),
        loose,
        place_count: places.len(),
        summary: Vec::new(),
        places,
        codes,
    };
    shape.places.truncate(MOST_PLACES);
    shape.summary = summary(&shape, much, hollow.as_ref());
    control.check()?;
    control.progress(1.0);
    Ok(shape)
}

/// A triangle's corners by their coordinates' bits, sorted: the same for its copies in any mesh.
type Corners = [[u32; 3]; 3];

fn corners_of(mesh: &Mesh, t: u32) -> Corners {
    // Adding zero makes -0 the same as +0.
    let mut c = [0, 1, 2].map(|k| {
        let v = mesh.vertex(mesh.indices[t as usize * 3 + k]);
        v.map(|x| (x + 0.0).to_bits())
    });
    c.sort_unstable();
    c
}

/// What the shells of `mesh` that are nothing but `sheets`, triangles the part had on both sides, add
/// to its volume. One side of each is left here, so the shell is open; it encloses nothing, and the
/// number only says how far from the origin it lies.
fn sheet_volume(mesh: &Mesh, sheets: &HashSet<Corners>) -> f64 {
    if sheets.is_empty() {
        return 0.0;
    }
    let edges = Edges::new(mesh);
    let (of, count) = components(mesh, &edges, Link::Shell);
    let (mut sheet, mut open) = (vec![true; count], vec![false; count]);
    let mut volume = vec![0.0; count];
    for (t, &s) in of.iter().enumerate() {
        let s = s as usize;
        sheet[s] = sheet[s] && sheets.contains(&corners_of(mesh, t as u32));
        open[s] |= (0..3).any(|k| {
            let e = edges.edge_of((3 * t + k) as u32);
            e != NONE && edges.degree(e) == 1
        });
        let [a, b, c] = exact::corners(mesh, t as u32);
        volume[s] += dot(a, exact::cross(b, c)) / 6.0;
    }
    (0..count)
        .filter(|&s| sheet[s] && open[s])
        .map(|s| volume[s])
        .sum()
}

/// What the repair put where the part was hollow.
struct Hollow {
    /// The part's volume as it came, mm³.
    before: f64,
    note: Text,
}

/// Most triangles of a cavity that are looked at.
const CAVITY_SAMPLES: usize = 60;

/// Whether the result is solid where `part`, as it came and not turned in any way, has a cavity: a
/// shell facing in, with air in front of its faces and material behind them. Or, for a part without
/// holes, whether the result is bigger than the part, however that came.
fn filled_hollow(
    part: &Mesh,
    result: &Surface,
    after: f64,
    control: &mut Control,
) -> RepairResult<Option<Hollow>> {
    let raw = Surface::new(part.clone());
    let pieces = Pieces::new(&raw);
    let before = mesh::stats(part).volume;
    let enough = |x: f64, whole: f64| x > MOST_PLACE.min(MOST_SHARE * whole.abs());
    let (mut filled, mut turned) = (0.0, 0.0);
    for (list, &volume) in pieces.faces.iter().zip(&pieces.volume) {
        control.check()?;
        if volume >= 0.0 {
            continue;
        }
        let (mut looked, mut hollow, mut solid) = (0, 0, 0);
        for &t in list.iter().step_by(list.len().div_ceil(CAVITY_SAMPLES)) {
            let [a, b, c] = exact::corners(part, t);
            let n = exact::cross(sub(b, a), sub(c, a));
            let long = exact::length(n);
            if long == 0.0 {
                continue;
            }
            looked += 1;
            let mid = scale(add(a, add(b, c)), 1.0 / 3.0);
            let [front, back] = [BESIDE, -BESIDE].map(|d| add(mid, scale(n, d / long)));
            if raw.winding(front) == Some(0) && raw.winding(back) == Some(1) {
                hollow += 1;
                solid += usize::from(result.winding(front).is_some_and(|w| w > 0));
            }
        }
        if 2 * hollow <= looked {
            turned -= volume;
        } else if 2 * solid > hollow {
            filled -= volume;
        }
    }
    if enough(filled, before) {
        let note = text!(
            "A hollow of {volume} mm³ inside the part was filled.",
            volume = format!("{filled:.2}")
        );
        return Ok(Some(Hollow { before, note }));
    }
    // Every edge runs as often one way as the other: no holes, and the volume is a true one. Shells
    // that were inside out count as they are meant.
    let edges = Edges::new(part);
    let whole = (0..edges.len() as u32).all(|e| {
        let [low, _] = edges.ends(e);
        let up = |&&s: &&u32| super::topology::side_ends(part, s).0 == low;
        2 * edges.sides(e).iter().filter(up).count() == edges.sides(e).len()
    });
    let grown = after - (before + 2.0 * turned);
    if whole && grown > MOST_PLACE && enough(grown, before) && grown > MOST_SHARE * before.abs() {
        let note = text!(
            "The part has {volume} mm³ more material than before, though it had no holes: a hollow may have been filled.",
            volume = format!("{grown:.2}")
        );
        return Ok(Some(Hollow { before, note }));
    }
    Ok(None)
}

fn summary(s: &Shape, much: bool, hollow: Option<&Hollow>) -> Vec<Text> {
    let part = |x: f64, whole: f64, what: &'static str| {
        let share = 100.0 * x / whole.max(f64::MIN_POSITIVE);
        (x >= 0.005).then(|| {
            text!(
                "{x} mm² {what} ({share}%)",
                x = format!("{x:.2}"),
                what = Text::from(what),
                share = format!("{share:.2}")
            )
        })
    };
    let parts: Vec<Text> = [
        part(s.lost, s.area[0], msg!("of the outer surface lost")),
        part(s.new, s.area[1], msg!("of surface added")),
        part(s.filled, s.area[1], msg!("added over holes")),
        part(s.torn, s.area[0], msg!("of loose ends gone round holes")),
    ]
    .into_iter()
    .flatten()
    .collect();
    let first = match (hollow, much) {
        (_, true) => {
            let changes = texts::join(parts, texts::comma);
            let more = text!(
                "More changed than the damage explains: {changes}.",
                changes = changes
            );
            match hollow {
                Some(h) => texts::then(more, h.note.clone()),
                None => more,
            }
        }
        (Some(h), false) => h.note.clone(),
        (None, false) if parts.is_empty() => {
            text!(
                "The shape was kept: nothing moved more than {tolerance} mm.",
                tolerance = TOLERANCE
            )
        }
        (None, false) => text!(
            "The shape was kept, apart from {changes}.",
            changes = texts::join(parts, texts::comma)
        ),
    };
    // The panel shows the first line as the warning.
    let loose = loose_note(&s.loose);
    let mut out = match (loose, much || hollow.is_some()) {
        (Some(note), true) => vec![texts::then(note, first)],
        (Some(note), false) => vec![note, first],
        (None, _) => vec![first],
    };
    let two = |x: f64| format!("{x:.2}");
    let [volume, volume_before] = [two(s.volume[1]), two(s.volume[0])];
    let [area, area_before] = [two(s.area[1]), two(s.area[0])];
    let [shells, shells_before] = [fmt_count(s.shells[1]), fmt_count(s.shells[0])];
    out.push(if s.shells[0] > 1 {
        text!("Volume {volume} mm³ (before counting each piece: {volume_before}), area {area} mm² (before: {area_before}), shells {shells} (before: {shells_before}).", volume = volume, volume_before = volume_before, area = area, area_before = area_before, shells = shells, shells_before = shells_before)
    } else {
        text!("Volume {volume} mm³ (before: {volume_before}), area {area} mm² (before: {area_before}), shells {shells} (before: {shells_before}).", volume = volume, volume_before = volume_before, area = area, area_before = area_before, shells = shells, shells_before = shells_before)
    });
    out
}

/// The warning about pieces that came loose, with the size and the middle of the largest three.
fn loose_note(loose: &[Loose]) -> Option<Text> {
    let one = |l: &Loose| {
        let [lo, hi] = l.bounds;
        let size = [0, 1, 2]
            .map(|k| format!("{:.2}", hi[k] - lo[k]))
            .join(" × ");
        let mid = [0, 1, 2].map(|k| format!("{:.2}", (lo[k] + hi[k]) / 2.0));
        text!(
            "{size} mm at ({place})",
            size = size,
            place = mid.join(", ")
        )
    };
    let listed: Vec<Text> = loose.iter().take(3).map(one).collect();
    let more = match loose.len() - listed.len() {
        0 => Text::default(),
        n => text!(" and {n} more", n = fmt_count(n as u64)),
    };
    let (what, why) = match loose.len() {
        0 => return None,
        1 => (
            text!("A piece that was joined to the part came loose"),
            msg!("Its joint in the original was too thin to keep: thicken its feet in the model."),
        ),
        n => (
            text!(
                "{n} pieces that were joined to the part came loose",
                n = fmt_count(n as u64)
            ),
            msg!(
                "Their joints in the original were too thin to keep: thicken their feet in the model."
            ),
        ),
    };
    let places = texts::join(listed, |list, last| {
        text!("{list}; {last}", list = list, last = last)
    });
    Some(text!(
        "{what}: {places}{more}. {why}",
        what = what,
        places = places,
        more = more,
        why = Text::from(why)
    ))
}

/// Faces looked at to tell which shells a shell lies on, half of them its largest, and the least
/// share of their area that counts.
const SHELL_SAMPLES: usize = 2000;
const SHELL_SHARE: f64 = 0.05;

/// The shells of a surface: per face its shell, and per shell its faces, volume (mm³) and box.
struct Pieces<'s> {
    surface: &'s Surface,
    of: Vec<u32>,
    faces: Vec<Vec<u32>>,
    volume: Vec<f64>,
    bounds: Vec<Aabb>,
}

impl Pieces<'_> {
    fn new(surface: &Surface) -> Pieces<'_> {
        let mesh = &surface.mesh;
        let (of, count) = components(mesh, &Edges::new(mesh), Link::Shell);
        let mut faces = vec![Vec::new(); count];
        for (t, &s) in of.iter().enumerate() {
            faces[s as usize].push(t as u32);
        }
        let (volume, bounds) = faces
            .iter()
            .map(|list| {
                let origin = exact::corners(mesh, list[0])[0];
                let (mut volume, mut bounds) = (0.0, bvh::EMPTY);
                for &t in list {
                    let c = exact::corners(mesh, t);
                    c.iter().for_each(|&p| bvh::include(&mut bounds, p));
                    let [a, b, c] = c.map(|p| sub(p, origin));
                    volume += dot(a, exact::cross(b, c)) / 6.0;
                }
                (volume, bounds)
            })
            .unzip();
        Pieces {
            surface,
            of,
            faces,
            volume,
            bounds,
        }
    }

    /// The shells of `to` that shell `s` lies on, with their shares of the area looked at.
    fn lies_on(&self, s: u32, to: &Pieces) -> Vec<(u32, f64)> {
        let corners = |t: u32| exact::corners(&self.surface.mesh, t);
        let area = |t: u32| {
            let [a, b, c] = corners(t);
            exact::length(exact::cross(sub(b, a), sub(c, a)))
        };
        let mut list: Vec<(f64, u32)> = (self.faces[s as usize].iter())
            .map(|&t| (area(t), t))
            .collect();
        let half = SHELL_SAMPLES / 2;
        if list.len() > half {
            list.select_nth_unstable_by(half, |x, y| y.0.total_cmp(&x.0).then(x.1.cmp(&y.1)));
            let mut rest = list.split_off(half);
            rest.sort_unstable_by_key(|x| x.1);
            list.extend(rest.iter().step_by(rest.len().div_ceil(half)));
        }
        let mut total = 0.0;
        let mut on: BTreeMap<u32, f64> = BTreeMap::new();
        for (area, t) in list {
            let [a, b, c] = corners(t);
            let mid = scale(add(a, add(b, c)), 1.0 / 3.0);
            total += area;
            if let Some((t, _)) = to.surface.within(mid, TOLERANCE * TOLERANCE) {
                *on.entry(to.of[t as usize]).or_default() += area;
            }
        }
        on.into_iter().map(|(s, a)| (s, a / total)).collect()
    }
}

/// The closed shells of `result` that were joined to the rest: the shell of `part` they lie on most
/// went into a bigger one too.
fn came_loose(part: &Surface, result: &Surface, control: &mut Control) -> RepairResult<Vec<Loose>> {
    let (is, was) = (Pieces::new(result), Pieces::new(part));
    // Per shell of the part, the biggest shell of the result it went into.
    let mut body: HashMap<u32, Option<u32>> = HashMap::new();
    let mut loose = Vec::new();
    for s in 0..is.faces.len() as u32 {
        control.check()?;
        let (volume, bounds) = (is.volume[s as usize], is.bounds[s as usize]);
        // One facing in is a cavity.
        let on = if volume > 0.0 {
            is.lies_on(s, &was)
        } else {
            Vec::new()
        };
        let Some((from, _)) = on.into_iter().max_by(|x, y| x.1.total_cmp(&y.1)) else {
            continue;
        };
        let body = *body.entry(from).or_insert_with(|| {
            (was.lies_on(from, &is).into_iter())
                .filter(|x| x.1 >= SHELL_SHARE)
                .map(|x| x.0)
                .max_by(|&x, &y| is.volume[x as usize].total_cmp(&is.volume[y as usize]))
        });
        if body.is_some_and(|b| is.volume[b as usize] > volume) {
            loose.push(Loose {
                volume,
                bounds,
                triangle: is.faces[s as usize][0],
            });
        }
    }
    loose.sort_by(|a, b| b.volume.total_cmp(&a.volume));
    Ok(loose)
}

/// A piece that came loose earlier, to look for again in the part's mesh as it is now
/// (`LoosePiece` in src/repair/types.ts).
#[derive(Clone, Debug, Deserialize)]
pub struct Wanted {
    volume: f64,
    bounds: Aabb,
    /// Where the mesh's coordinates stand in the ones `volume` and `bounds` were measured in.
    #[serde(default = "identity")]
    frame: Matrix,
}

fn identity() -> Matrix {
    IDENTITY
}

/// How far a found piece's middle may have moved, as a share of the wanted piece's own size.
const MOVED: f64 = 0.25;
/// The found piece's size and volume, as shares of the wanted ones.
const SIZE_KEPT: std::ops::RangeInclusive<f64> = 0.7..=1.4;
const VOLUME_KEPT: std::ops::RangeInclusive<f64> = 0.5..=2.0;

/// The shell of `mesh` each of `wanted` is now, in the mesh's own coordinates; None for a piece
/// that is gone or was joined to something. A shell stands for one piece only, and the biggest
/// shell of the mesh is the part itself, never a loose piece.
pub fn find_loose(
    mesh: &Mesh,
    wanted: &[Wanted],
    control: &mut Control,
) -> RepairResult<Vec<Option<Loose>>> {
    control.check()?;
    let (of, count) = components(mesh, &Edges::new(mesh), Link::Shell);
    let mut faces = vec![Vec::new(); count];
    for (t, &s) in of.iter().enumerate() {
        faces[s as usize].push(t as u32);
    }
    control.check()?;
    // Volume and bounds of a shell, seen through `frame`.
    let measure = |list: &[u32], frame: &Matrix| {
        let at = |p: P3| -> P3 {
            [0, 1, 2].map(|k| {
                frame[k] * p[0] + frame[4 + k] * p[1] + frame[8 + k] * p[2] + frame[12 + k]
            })
        };
        let origin = exact::corners(mesh, list[0])[0];
        let (mut volume, mut bounds) = (0.0, bvh::EMPTY);
        for &t in list {
            let c = exact::corners(mesh, t);
            c.iter().for_each(|&p| bvh::include(&mut bounds, at(p)));
            let [a, b, c] = c.map(|p| sub(p, origin));
            volume += dot(a, exact::cross(b, c)) / 6.0;
        }
        (volume * linear_determinant(frame).abs(), bounds)
    };
    let own: Vec<(f64, Aabb)> = faces.iter().map(|f| measure(f, &IDENTITY)).collect();
    let biggest = (0..count).max_by(|&a, &b| own[a].0.total_cmp(&own[b].0));
    let mut taken = vec![false; count];
    let mut out = Vec::with_capacity(wanted.len());
    for w in wanted {
        control.check()?;
        let size = |b: &Aabb| [0, 1, 2].map(|k| b[1][k] - b[0][k]);
        let middle = |b: &Aabb| [0, 1, 2].map(|k| (b[0][k] + b[1][k]) / 2.0);
        let (want, mid) = (size(&w.bounds), middle(&w.bounds));
        // Even a flat piece may move by the shape check's tolerance.
        let slack = |k: usize| (MOVED * want[k]).max(TOLERANCE);
        let mut best: Option<(f64, usize)> = None;
        for s in 0..count {
            if taken[s] || Some(s) == biggest || own[s].0 <= 0.0 {
                continue;
            }
            let (volume, bounds) = if w.frame == IDENTITY {
                own[s]
            } else {
                measure(&faces[s], &w.frame)
            };
            let (is, at) = (size(&bounds), middle(&bounds));
            let fits = VOLUME_KEPT.contains(&(volume / w.volume))
                && (0..3).all(|k| {
                    (at[k] - mid[k]).abs() <= slack(k)
                        && (SIZE_KEPT.contains(&(is[k] / want[k]))
                            || (is[k] - want[k]).abs() <= TOLERANCE)
                });
            let off = dot(sub(at, mid), sub(at, mid));
            if fits && best.is_none_or(|(b, _)| off < b) {
                best = Some((off, s));
            }
        }
        out.push(best.map(|(_, s)| {
            taken[s] = true;
            Loose {
                volume: own[s].0,
                bounds: own[s].1,
                triangle: faces[s][0],
            }
        }));
    }
    Ok(out)
}

/// A triangle that lies further than `TOLERANCE` from the other surface, all or in part.
struct Change {
    triangle: u32,
    /// The other surface's triangle nearest to it.
    nearest: u32,
    kind: Kind,
    area: f64,
    distance: f64,
    bounds: Aabb,
}

/// The triangles of `from` that lie away from `to`. `judge` gets a point away from it, the
/// triangle's unit normal and how far the point is, and says what the change is, or None for no change.
fn changed(
    from: &Surface,
    to: &Surface,
    control: &mut Control,
    judge: impl Fn(P3, P3, &dyn Fn() -> f64) -> Option<Kind> + Sync,
) -> RepairResult<Vec<Change>> {
    let mesh = &from.mesh;
    let step = (mesh::volume_and_area(mesh).1 / SAMPLES).max(f64::MIN_POSITIVE);
    let away: Vec<bool> = par_chunks(mesh.vertex_count(), &mut control.sub(0.0, 0.3), |v| {
        !to.near(exact::vertex(mesh, v as u32))
    })?;
    let cancel = control.cancel_flag();
    let found = par_chunks(
        mesh.triangle_count(),
        &mut control.sub(0.3, 1.0),
        |t| -> Option<Box<Change>> {
            let [a, b, c] = exact::corners(mesh, t as u32);
            let (u, v) = (sub(b, a), sub(c, a));
            let n = exact::cross(u, v);
            let twice = exact::length(n);
            if twice == 0.0 {
                return None;
            }
            let n = scale(n, 1.0 / twice);
            let area = twice / 2.0;
            let extra = (area / step) as usize;
            // A corner that moved takes some of its triangle along.
            let moved = mesh.indices.as_chunks::<3>().0[t]
                .iter()
                .any(|&v| away[v as usize]);
            let near_corners = if moved { NEAR_CORNERS } else { &[] };
            let count = 1 + extra + near_corners.len();
            let share = area / count as f64;
            let spread = (1..=extra).map(|i| {
                let x = (i as f64 * 0.754_877_666).fract();
                let y = (i as f64 * 0.569_840_291).fract();
                if x + y > 1.0 {
                    [1.0 - x, 1.0 - y]
                } else {
                    [x, y]
                }
            });
            let samples = std::iter::once([1.0 / 3.0; 2])
                .chain(near_corners.iter().copied())
                .chain(spread);
            let mut out: Option<Box<Change>> = None;
            for [x, y] in samples {
                let p = add(a, add(scale(u, x), scale(v, y)));
                if cancel.load(Ordering::Relaxed) {
                    return None;
                }
                if to.near(p) {
                    continue;
                }
                // Far from the surface this takes long, and most such samples are inner faces.
                let found = std::cell::OnceCell::new();
                let nearest = || *found.get_or_init(|| to.nearest(p));
                let Some(kind) = judge(p, n, &|| nearest().1) else {
                    continue;
                };
                let (nearest, distance) = nearest();
                let c = out.get_or_insert_with(|| {
                    Box::new(Change {
                        triangle: t as u32,
                        nearest,
                        kind,
                        area: 0.0,
                        distance: 0.0,
                        bounds: bvh::EMPTY,
                    })
                });
                // What the damage does not explain comes first in the order of kinds.
                c.kind = c.kind.min(kind);
                c.area += share;
                c.distance = c.distance.max(distance);
                bvh::include(&mut c.bounds, p);
            }
            out
        },
    )?;
    Ok(found.into_iter().flatten().map(|c| *c).collect())
}

/// Changed triangles of `mesh` joined into places.
fn places_of(mesh: &Mesh, changes: &[Change]) -> Vec<Place> {
    let mut parent: Vec<u32> = (0..changes.len() as u32).collect();
    fn root(parent: &mut [u32], mut x: u32) -> u32 {
        while parent[x as usize] != x {
            parent[x as usize] = parent[parent[x as usize] as usize];
            x = parent[x as usize];
        }
        x
    }
    let mut at: std::collections::HashMap<(u32, Kind), u32> = Default::default();
    for (i, c) in changes.iter().enumerate() {
        for v in mesh.indices.as_chunks::<3>().0[c.triangle as usize] {
            let first = *at.entry((v, c.kind)).or_insert(i as u32);
            let (a, b) = (root(&mut parent, first), root(&mut parent, i as u32));
            parent[a.max(b) as usize] = a.min(b);
        }
    }
    let mut places: std::collections::BTreeMap<u32, Place> = Default::default();
    for (i, c) in changes.iter().enumerate() {
        let p = places
            .entry(root(&mut parent, i as u32))
            .or_insert_with(|| Place {
                kind: c.kind,
                area: 0.0,
                distance: 0.0,
                bounds: bvh::EMPTY,
            });
        p.area += c.area;
        p.distance = p.distance.max(c.distance);
        bvh::grow(&mut p.bounds, &c.bounds);
    }
    places.into_values().collect()
}

/// Points near a triangle's corners, as shares of its two sides from the first corner.
const NEAR_CORNERS: &[[f64; 2]] = &[[0.1, 0.1], [0.8, 0.1], [0.1, 0.8]];

struct Surface {
    mesh: Mesh,
    tree: Bvh,
    /// The edges round the holes, and the tree over them.
    rims: Vec<[P3; 2]>,
    rim_tree: Bvh,
}

impl Surface {
    fn new(mesh: Mesh) -> Surface {
        let edges = Edges::new(&mesh);
        let rims: Vec<[P3; 2]> = (0..edges.len() as u32)
            .filter(|&e| edges.degree(e) == 1)
            .map(|e| edges.ends(e).map(|v| exact::vertex(&mesh, v)))
            .collect();
        let boxes: Vec<Aabb> = rims
            .iter()
            .map(|ends| {
                let mut b = bvh::EMPTY;
                ends.iter().for_each(|&p| bvh::include(&mut b, p));
                b
            })
            .collect();
        Surface {
            tree: Bvh::new(&bvh::triangle_boxes(&mesh)),
            rim_tree: Bvh::new(&boxes),
            rims,
            mesh,
        }
    }

    fn within(&self, p: P3, limit: f64) -> Option<(u32, f64)> {
        self.tree.nearest(p, limit, |t| {
            let [a, b, c] = exact::corners(&self.mesh, t);
            let d = sub(p, closest_on_triangle(p, a, b, c));
            dot(d, d)
        })
    }

    /// True when the surface lies within `TOLERANCE` of `p`.
    fn near(&self, p: P3) -> bool {
        self.within(p, TOLERANCE * TOLERANCE).is_some()
    }

    /// The triangle nearest to `p` and how far it is.
    fn nearest(&self, p: P3) -> (u32, f64) {
        self.within(p, f64::INFINITY)
            .map_or((u32::MAX, f64::INFINITY), |(t, d)| (t, d.sqrt()))
    }

    /// True when a hole's rim passes within `reach` of `p`.
    fn rim_within(&self, p: P3, reach: f64) -> bool {
        let near = self.rim_tree.nearest(p, reach * reach, |e| {
            let [a, b] = self.rims[e as usize];
            let d = sub(p, closest_on_triangle(p, a, b, b));
            dot(d, d)
        });
        near.is_some()
    }

    /// True when a face with unit normal `n` has air on one side at `p`: the winding number is 0 just
    /// in front of it or just behind.
    fn touches_air(&self, p: P3, n: P3) -> bool {
        let [front, back] = [BESIDE, -BESIDE].map(|d| add(p, scale(n, d)));
        // What the short way from front to back crosses is what the two winding numbers differ by.
        let step = self.crossings(front, sub(back, front));
        self.winding(front).is_none_or(|w| w == 0 || w == step)
    }

    /// How many times the surface goes round `p`; None when it is too torn there to tell.
    fn winding(&self, front: P3) -> Option<i32> {
        let [lo, hi] = self.tree.bounds()?;
        // Out through the nearest sides of the part's box, which crosses the fewest faces. A ray can
        // leave through a hole or graze an edge, so two have to agree.
        let mut ways: [(f64, usize, f64); 6] = std::array::from_fn(|i| {
            let k = i % 3;
            if i < 3 {
                (hi[k] - front[k], k, 1.0)
            } else {
                (front[k] - lo[k], k, -1.0)
            }
        });
        ways.sort_by(|a, b| a.0.total_cmp(&b.0));
        let mut counts = Vec::with_capacity(ways.len());
        for (far, k, sign) in ways {
            let mut d = [0.0; 3];
            d[k] = sign;
            d[(k + 1) % 3] = TILT[0];
            d[(k + 2) % 3] = TILT[1];
            let count = self.crossings(front, scale(d, far.max(0.0) + 1.0));
            let agreed = counts.contains(&count);
            counts.push(count);
            if agreed {
                return Some(count);
            }
        }
        None
    }

    /// The faces the way from `p` along `d` leaves through, less those it enters through.
    fn crossings(&self, p: P3, d: P3) -> i32 {
        let mut count = 0;
        self.tree.segment(p, add(p, d), |t| {
            let [a, b, c] = exact::corners(&self.mesh, t);
            if segment_hit(p, d, a, b, c).is_some() {
                let n = exact::cross(sub(b, a), sub(c, a));
                count += if dot(n, d) > 0.0 { 1 } else { -1 };
            }
        });
        count
    }
}

/// How far a ray leans off its axis, so that it runs along no modelled face or edge.
const TILT: [f64; 2] = [0.0173, 0.0291];

#[cfg(test)]
mod tests {
    use super::*;
    use crate::mesh::make_box;
    use crate::ops::concat;
    use crate::repair::silent;

    fn inside_out(mut m: Mesh) -> Mesh {
        m.indices
            .as_chunks_mut::<3>()
            .0
            .iter_mut()
            .for_each(|t| t.swap(1, 2));
        m
    }

    /// Every face cut into four.
    fn quartered(m: &Mesh) -> Mesh {
        let mut weld = crate::mesh::Welder::new(m.indices.len() * 2);
        let (mut positions, mut indices) = (Vec::new(), Vec::new());
        for t in 0..m.triangle_count() as u32 {
            let [a, b, c] = exact::corners(m, t);
            let [d, e, f] = [(a, b), (b, c), (c, a)].map(|(p, q)| scale(add(p, q), 0.5));
            for p in [a, d, f, d, b, e, f, e, c, d, e, f] {
                let p = p.map(|x| x as f32);
                let v = weld.vertex(p);
                if v as usize * 3 == positions.len() {
                    positions.extend(p);
                }
                indices.push(v);
            }
        }
        Mesh { positions, indices }
    }

    fn of(before: &Mesh, after: &Mesh) -> Shape {
        silent(|c| check(before, after, c)).unwrap()
    }

    #[test]
    fn an_unchanged_part_kept_its_shape() {
        let part = make_box([0.0; 3], [20.0; 3]);
        let s = of(&part, &part);
        assert!(!s.alarming && s.places.is_empty() && s.codes.iter().all(|&c| c == 0));
        assert_eq!(
            s.summary[0],
            "The shape was kept: nothing moved more than 0.05 mm."
        );
        // Turned triangles and copies are damage, not shape.
        let mut hurt = concat(&[&part, &part]).unwrap();
        hurt.indices.swap(1, 2);
        assert!(!of(&hurt, &part).alarming);
    }

    #[test]
    fn a_sheet_drawn_on_both_sides_has_no_volume() {
        // A 10 × 10 mm sheet far from the origin, both sides, alone and beside a cube.
        let sheet = |points: [[f32; 3]; 4]| Mesh {
            positions: points.concat(),
            indices: vec![0, 1, 2, 0, 2, 3],
        };
        let one = sheet([
            [50.0, 0.0, 40.0],
            [60.0, 0.0, 40.0],
            [60.0, 10.0, 40.0],
            [50.0, 10.0, 40.0],
        ]);
        let both = concat(&[&one, &inside_out(one.clone())]).unwrap();
        assert!(mesh::stats(&one).volume.abs() > 1000.0);
        // Whether the repair keeps both sides or one.
        for after in [&both, &one] {
            let s = of(&both, after);
            assert_eq!((s.volume, s.area), ([0.0; 2], [100.0; 2]));
        }
        let cube = make_box([0.0; 3], [20.0; 3]);
        let [with, left] = [&both, &one].map(|m| concat(&[&cube, m]).unwrap());
        let s = of(&with, &left);
        assert!(
            s.volume.iter().all(|v| (v - 8000.0).abs() < 1e-6),
            "{:?}",
            s.volume
        );
        // A sheet with one side was no such sheet, and a cube drawn twice, once inside out, is none.
        assert!(of(&one, &one).volume[0].abs() > 1000.0);
        let twice = concat(&[&cube, &inside_out(cube.clone())]).unwrap();
        assert_eq!(of(&twice, &cube).volume[1], 8000.0);
    }

    #[test]
    fn inner_faces_of_overlapping_pieces_may_go() {
        let a = make_box([0.0; 3], [20.0; 3]);
        let b = make_box([10.0, 5.0, 5.0], [30.0, 15.0, 15.0]);
        let both = concat(&[&a, &b]).unwrap();
        let out = silent(|c| crate::repair::wrap::run(&both, &[], c)).unwrap();
        let s = of(&both, &out.mesh);
        assert!(!s.alarming && s.places.is_empty(), "{:?}", s.places);
        assert_eq!(s.shells, [2, 1]);
        assert!((s.volume[1] - 9000.0).abs() < 0.1);
    }

    #[test]
    fn a_filled_cavity_and_a_lost_piece_are_told() {
        let outer = make_box([0.0; 3], [20.0; 3]);
        let hollow = concat(&[&outer, &inside_out(make_box([5.0; 3], [15.0; 3]))]).unwrap();
        let s = of(&hollow, &outer);
        assert!(s.alarming);
        assert!((s.lost - 600.0).abs() < 1.0, "{}", s.lost);
        assert_eq!((s.place_count, s.places[0].kind), (1, Kind::Lost));
        assert!(s.summary[0].starts_with("More changed than the damage explains: 600.00 mm² of"));

        // A rail standing clear of the part, gone: the part is coloured where it stood.
        let rail = make_box([5.0, 5.0, 20.5], [15.0, 6.0, 21.5]);
        let s = of(&concat(&[&outer, &rail]).unwrap(), &outer);
        assert!(s.alarming && s.codes.contains(&3));
        let [lo, hi] = s.places[0].bounds;
        assert!(lo[2] >= 20.5 && hi[2] <= 21.5);
        // And the other way round, surface that was not there.
        let s = of(&outer, &concat(&[&outer, &rail]).unwrap());
        assert!(
            s.alarming && s.lost == 0.0 && (s.new - 42.0).abs() < 0.5,
            "{s:?}"
        );
        assert_eq!(s.codes.iter().filter(|&&c| c == 1).count(), 12);
    }

    #[test]
    fn a_piece_that_came_loose_is_told_with_its_size_and_place() {
        // Two boxes that touch along an edge, and the two as one shell, a hair into each other.
        let big = make_box([0.0; 3], [20.0; 3]);
        let apart = concat(&[&big, &make_box([20.0, 20.0, 0.0], [23.0, 24.0, 20.0])]).unwrap();
        let into = make_box([19.98, 19.98, 0.0], [23.0, 24.0, 20.0]);
        let both = concat(&[&big, &into]).unwrap();
        let joined = silent(|c| crate::repair::wrap::run(&both, &[], c))
            .unwrap()
            .mesh;
        assert_eq!(mesh::stats(&joined).shells, 1);
        assert!(of(&joined, &joined).loose.is_empty());
        assert!(of(&apart, &apart).loose.is_empty());
        let s = of(&joined, &apart);
        assert!(s.alarming && s.places.is_empty());
        assert_eq!(s.loose.len(), 1);
        assert!((s.loose[0].volume - 240.0).abs() < 1e-9);
        assert_eq!(s.loose[0].bounds, [[20.0, 20.0, 0.0], [23.0, 24.0, 20.0]]);
        assert_eq!(s.loose[0].triangle, big.triangle_count() as u32);
        assert_eq!(
            s.summary[0],
            "A piece that was joined to the part came loose: 3.00 × 4.00 × 20.00 mm at (21.50, 22.00, \
             10.00). Its joint in the original was too thin to keep: thicken its feet in the model."
        );
        // The piece is the small one however finely it is meshed.
        let mut fine = make_box([20.0, 20.0, 0.0], [23.0, 24.0, 20.0]);
        for _ in 0..4 {
            fine = quartered(&fine);
        }
        let s = of(&joined, &concat(&[&big, &fine]).unwrap());
        assert_eq!(s.loose.len(), 1);
        assert!((s.loose[0].volume - 240.0).abs() < 1e-6);
        // Gone altogether is lost, not loose.
        assert!(of(&joined, &big).loose.is_empty());
    }

    #[test]
    fn a_loose_piece_is_found_again_until_it_is_gone_or_joined() {
        let big = make_box([0.0; 3], [20.0; 3]);
        let piece = make_box([25.0, 25.0, 0.0], [28.0, 29.0, 20.0]);
        let part = concat(&[&big, &piece]).unwrap();
        let wanted = |frame: Matrix| Wanted {
            volume: 240.0,
            bounds: [[25.0, 25.0, 0.0], [28.0, 29.0, 20.0]],
            frame,
        };
        let find = |mesh: &Mesh, w: &[Wanted]| silent(|c| find_loose(mesh, w, c)).unwrap();
        let found = find(&part, &[wanted(IDENTITY)]);
        assert_eq!(found[0].as_ref().unwrap().triangle, 12);
        // Another triangulation with the order turned round, and one that moved a little.
        let mut fine = quartered(&concat(&[&piece, &big]).unwrap());
        assert_eq!(
            find(&fine, &[wanted(IDENTITY)])[0]
                .as_ref()
                .unwrap()
                .triangle,
            0
        );
        fine.positions.iter_mut().for_each(|v| *v += 0.1);
        assert!(find(&fine, &[wanted(IDENTITY)])[0].is_some());
        // The mesh in other coordinates than the piece was measured in: a quarter turn, twice the size.
        let turn = [
            0.0, 2.0, 0.0, 0.0, -2.0, 0.0, 0.0, 0.0, 0.0, 0.0, 2.0, 0.0, 7.0, 0.0, 0.0, 1.0,
        ];
        let local = mesh::bake(&part, &crate::measure::invert(&turn).unwrap());
        let found = find(&local, &[wanted(turn)]);
        let found = found[0].as_ref().unwrap();
        assert!((found.volume - 30.0).abs() < 1e-3, "{found:?}");
        assert!(find(&local, &[wanted(IDENTITY)])[0].is_none());
        // Gone; joined to the part; on its own; and one shell never stands for two pieces.
        assert_eq!(find(&big, &[wanted(IDENTITY)]), [None]);
        let bridge = make_box([10.0, 10.0, 5.0], [26.0, 26.0, 6.0]);
        let all = concat(&[&part, &bridge]).unwrap();
        let joined = silent(|c| crate::repair::wrap::run(&all, &[], c))
            .unwrap()
            .mesh;
        assert_eq!(find(&joined, &[wanted(IDENTITY)]), [None]);
        assert_eq!(find(&piece, &[wanted(IDENTITY)]), [None]);
        let two = find(&part, &[wanted(IDENTITY), wanted(IDENTITY)]);
        assert!(two[0].is_some() && two[1].is_none());
    }

    #[test]
    fn a_closed_hole_is_damage() {
        let part = make_box([0.0; 3], [20.0; 3]);
        let mut open = part.clone();
        open.indices.truncate(30);
        let s = of(&open, &part);
        assert!(!s.alarming, "{s:?}");
        assert!((s.filled - 400.0).abs() < 6.0 && s.new == 0.0, "{s:?}");
        assert!(s.codes[10..].iter().all(|&c| c == 2));
    }

    #[test]
    fn cancelling_stops_the_check() {
        let part = make_box([0.0; 3], [20.0; 3]);
        let stop = std::sync::atomic::AtomicBool::new(true);
        let mut control = Control::new(&stop, |_| {});
        assert_eq!(
            check(&part, &part, &mut control),
            Err(crate::repair::RepairError::Cancelled)
        );
    }
}
