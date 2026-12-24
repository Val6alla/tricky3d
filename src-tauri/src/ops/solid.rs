//! Cutting and joining closed solids where they meet only: drain holes and plugs, pins and their
//! holes, free cuts, perforation. The part's triangles near the tools and the tools' own go through
//! the exact arrangement of Wrap part surface (src/repair/arrangement.rs); each patch of it is kept or
//! dropped by which side of the other solid it lies on, and the rest of the part stays as it was.
//! Tools should not have faces lying in the part's own: callers place them so.

use std::collections::BTreeMap;

use rayon::prelude::*;

use super::hollow::SEGMENTS;
use crate::mesh::{Mesh, weld_indexed};
use crate::repair::arrangement::{self, Arrangement};
use crate::repair::bvh::{self, Aabb, Bvh};
use crate::repair::exact::{self, P3, add, cross, dot, length, scale, sub};
use crate::repair::wrap::{join, mend_on_grid, root};
use crate::repair::{Control, RepairError, RepairResult, tritri};

/// A direction square to `n` and to the vector returned with it: `u × v = n`, for a unit `n`. Along
/// the world's axes where `n` is, so square pins in a level cut stand square to the platform.
pub(crate) fn basis(n: P3) -> (P3, P3) {
    let least = (0..3)
        .min_by(|&a, &b| n[a].abs().total_cmp(&n[b].abs()))
        .unwrap_or(0);
    let mut e = [0.0; 3];
    e[least] = 1.0;
    let u = sub(e, scale(n, dot(e, n)));
    let u = scale(u, 1.0 / exact::length(u));
    (u, cross(n, u))
}

/// A closed prism, facing out: the simple polygon `outline` (either way round) in the plane of `u`
/// and `v` through `at`, from `from` to `to` mm along `u × v`. None when it cannot be filled.
pub(crate) fn prism(
    outline: &[[f64; 2]],
    at: P3,
    u: P3,
    v: P3,
    from: f64,
    to: f64,
) -> Option<Mesh> {
    let n = outline.len();
    let axis = cross(u, v);
    let mut positions: Vec<f32> = Vec::with_capacity(6 * n);
    for s in [from, to] {
        for p in outline {
            let q = add(add(at, scale(axis, s)), add(scale(u, p[0]), scale(v, p[1])));
            positions.extend(q.map(|x| x as f32));
        }
    }
    let flat: Vec<f64> = outline.iter().flatten().copied().collect();
    let cap = earcutr::earcut(&flat, &[], 2).ok()?;
    if n < 3 || cap.len() != 3 * (n - 2) {
        return None;
    }
    let area = |a: [f64; 2], b: [f64; 2], c: [f64; 2]| {
        (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])
    };
    let ccw = (0..n)
        .map(|i| area([0.0; 2], outline[i], outline[(i + 1) % n]))
        .sum::<f64>()
        > 0.0;
    let mut indices: Vec<u32> = Vec::with_capacity(12 * n);
    let mut face = |t: [usize; 3], keep: bool| {
        let t = t.map(|i| i as u32);
        indices.extend(if keep { t } else { [t[0], t[2], t[1]] });
    };
    for t in cap.as_chunks::<3>().0 {
        let up = area(outline[t[0]], outline[t[1]], outline[t[2]]) > 0.0;
        face(t.map(|i| i + n), up);
        face(*t, !up);
    }
    for i in 0..n {
        let j = (i + 1) % n;
        face([i, j, j + n], ccw);
        face([i, j + n, i + n], ccw);
    }
    Some(Mesh { positions, indices })
}

/// A regular polygon with a corner at the angle `turn`.
pub(crate) fn round(radius: f64, turn: f64) -> Vec<[f64; 2]> {
    (0..SEGMENTS)
        .map(|j| {
            let a = turn + std::f64::consts::TAU * j as f64 / SEGMENTS as f64;
            [radius * a.cos(), radius * a.sin()]
        })
        .collect()
}

/// Which pieces a cut keeps.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Keep {
    /// The part without the tools (holes).
    Difference,
    /// Only what the part and the tools share (plugs).
    Intersection,
    /// The part and the tools as one solid (pins).
    Union,
}

/// The winding number of a closed surface at `p`: how many times it wraps round `p` (1 inside,
/// 0 outside). Three rays in skew directions vote, so one that grazes an edge does not decide.
pub(crate) fn winding(points: &[P3], tris: &[[u32; 3]], tree: &Bvh, p: P3, reach: f64) -> i32 {
    const DIRECTIONS: [P3; 3] = [
        [0.57735, 0.57741, 0.57729],
        [-0.31623, 0.94868, 0.0011],
        [0.0013, -0.44722, -0.89442],
    ];
    let mut votes = [0i32; 3];
    for (k, d) in DIRECTIONS.iter().enumerate() {
        let end = add(p, scale(*d, reach));
        let dir = sub(end, p);
        let mut w = 0;
        tree.segment(p, end, |t| {
            let [a, b, c] = tris[t as usize].map(|v| points[v as usize]);
            if crate::repair::levelset::segment_hit(p, dir, a, b, c).is_some() {
                w += if dot(cross(sub(b, a), sub(c, a)), dir) > 0.0 {
                    1
                } else {
                    -1
                };
            }
        });
        votes[k] = w;
    }
    if votes[0] == votes[1] || votes[0] == votes[2] {
        votes[0]
    } else {
        votes[1]
    }
}

/// A closed mesh with what winding numbers need: its points, triangles and a tree over them.
pub struct Solid {
    pub(crate) points: Vec<P3>,
    pub(crate) tris: Vec<[u32; 3]>,
    pub(crate) tree: Bvh,
    reach: f64,
}

impl Solid {
    pub fn new(mesh: &Mesh) -> Solid {
        let points: Vec<P3> = (0..mesh.vertex_count() as u32)
            .map(|v| exact::vertex(mesh, v))
            .collect();
        let tris: Vec<[u32; 3]> = mesh.indices.as_chunks::<3>().0.to_vec();
        let tree = Bvh::new(&bvh::boxes_of(&points, &tris));
        let reach = tree
            .bounds()
            .map_or(1.0, |b| 2.0 * exact::length(sub(b[1], b[0])) + 1.0);
        Solid {
            points,
            tris,
            tree,
            reach,
        }
    }

    pub fn inside(&self, p: P3) -> bool {
        winding(&self.points, &self.tris, &self.tree, p, self.reach) > 0
    }
}

/// What a cut made: the mesh, and where its new triangles start (those before are the part's own,
/// untouched).
pub(crate) struct Cut {
    pub mesh: Mesh,
    pub first_new: usize,
}

/// The faces in patches that lie on one side of the other solid each: joined through every edge that
/// only faces of their own solid meet at. With each patch the middle of its roomiest face (the
/// largest smallest height), where asking for the side is safest: beside the cut there are slivers
/// so thin that rounding their middle can put it on the wrong side.
fn one_sided(arr: &Arrangement, of_part: &impl Fn(usize) -> bool) -> Vec<(P3, Vec<u32>)> {
    let mut sides: Vec<(u32, u32, u32)> = (0..arr.faces.len())
        .flat_map(|f| {
            let t = arr.faces[f];
            [0, 1, 2].map(|k| {
                let (a, b) = (t[k], t[(k + 1) % 3]);
                (a.min(b), a.max(b), f as u32)
            })
        })
        .collect();
    sides.par_sort_unstable();
    let mut parent: Vec<u32> = (0..arr.faces.len() as u32).collect();
    for edge in sides.chunk_by(|x, y| (x.0, x.1) == (y.0, y.1)) {
        let own = of_part(edge[0].2 as usize);
        if edge.iter().all(|s| of_part(s.2 as usize) == own) {
            for s in &edge[1..] {
                join(&mut parent, edge[0].2, s.2);
            }
        }
    }
    let mut patches: BTreeMap<u32, (f64, P3, Vec<u32>)> = BTreeMap::new();
    for f in 0..arr.faces.len() as u32 {
        let [a, b, c] = arr.faces[f as usize].map(|id| arr.pt(id).p);
        let longest = length(sub(b, a))
            .max(length(sub(c, b)))
            .max(length(sub(a, c)));
        let height = length(cross(sub(b, a), sub(c, a))) / longest.max(f64::MIN_POSITIVE);
        let patch =
            patches
                .entry(root(&mut parent, f))
                .or_insert((f64::NEG_INFINITY, a, Vec::new()));
        if height > patch.0 {
            patch.0 = height;
            patch.1 = [0, 1, 2].map(|k| (a[k] + b[k] + c[k]) / 3.0);
        }
        patch.2.push(f);
    }
    patches.into_values().map(|p| (p.1, p.2)).collect()
}

/// `part` (closed, oriented) cut by `tools` (closed, oriented, apart from each other): only the
/// part's triangles whose boxes meet a tool's box take part. With `whole`, the part's other
/// triangles come first, as they were; without, only the pieces the cut keeps.
pub(crate) fn cut(
    part: &Mesh,
    part_solid: &Solid,
    tools: &[Mesh],
    keep: Keep,
    whole: bool,
    control: &mut Control,
) -> RepairResult<Result<Cut, String>> {
    let boxes: Vec<Aabb> = tools
        .iter()
        .filter_map(crate::mesh::bounds)
        .map(|b| {
            [
                [0, 1, 2].map(|k| b[0][k] as f64 - 0.01),
                [0, 1, 2].map(|k| b[1][k] as f64 + 0.01),
            ]
        })
        .collect();
    let mut near = vec![false; part.triangle_count()];
    for b in &boxes {
        part_solid.tree.query(b, |t| near[t as usize] = true);
    }
    let patch: Vec<u32> = (0..part.triangle_count() as u32)
        .filter(|&t| near[t as usize])
        .collect();
    // The local mesh: the patch's triangles, then the tools' (turned for a difference, so the hole's
    // wall faces into the hole).
    let mut positions: Vec<f32> = Vec::new();
    let mut indices: Vec<u32> = Vec::new();
    let mut local_of = std::collections::HashMap::new();
    let mut part_of: Vec<u32> = Vec::new();
    for &t in &patch {
        for &v in &part.indices[3 * t as usize..3 * t as usize + 3] {
            let id = *local_of.entry(v).or_insert_with(|| {
                positions.extend_from_slice(&part.positions[3 * v as usize..3 * v as usize + 3]);
                part_of.push(v);
                part_of.len() as u32 - 1
            });
            indices.push(id);
        }
    }
    let patch_vertices = part_of.len() as u32;
    let patch_triangles = patch.len();
    for tool in tools {
        let base = (positions.len() / 3) as u32;
        positions.extend_from_slice(&tool.positions);
        for t in tool.indices.as_chunks::<3>().0 {
            let t = t.map(|v| v + base);
            indices.extend(if keep == Keep::Difference {
                [t[0], t[2], t[1]]
            } else {
                t
            });
        }
    }
    // Welding numbers points in the order the triangles first use them: the patch's come first, as
    // above, so a local point below `patch_vertices` is the part's point `part_of[id]`.
    let local = weld_indexed(&positions, &indices).map_err(RepairError::Failed)?;
    let arr = match arrangement::build(&local, &mut control.sub(0.0, 0.7))? {
        Ok(arr) => arr,
        Err(why) => {
            return Ok(Err(format!(
                "the cut could not be worked out exactly ({why})"
            )));
        }
    };
    let tool_solid = Solid::new(
        &crate::ops::concat(&tools.iter().collect::<Vec<_>>()).map_err(RepairError::Failed)?,
    );
    control.check()?;
    // Which faces stay: the part's pieces outside the tools (inside, for an intersection), and the
    // tools' pieces inside the part.
    let of_part = |f: usize| (arr.source[f] as usize) < patch_triangles;
    let mut kept = vec![false; arr.faces.len()];
    for (at, faces) in one_sided(&arr, &of_part) {
        control.check()?;
        let keep = if of_part(faces[0] as usize) {
            tool_solid.inside(at) == (keep == Keep::Intersection)
        } else {
            part_solid.inside(at) == (keep != Keep::Union)
        };
        for f in faces {
            kept[f as usize] = keep;
        }
    }
    control.check()?;
    // The new mesh: the part's points (all of them with `whole`), then the tools' points and the
    // points the cut made, as they are used.
    let mut out_positions: Vec<f32> = if whole {
        part.positions.clone()
    } else {
        Vec::new()
    };
    let mut out_indices: Vec<u32> = Vec::new();
    if whole {
        for (t, tri) in part.indices.as_chunks::<3>().0.iter().enumerate() {
            if !near[t] {
                out_indices.extend_from_slice(tri);
            }
        }
    }
    let first_new = out_indices.len() / 3;
    let mut id_of: Vec<u32> = vec![u32::MAX; arr.point_count()];
    let mut map = |id: u32, out_positions: &mut Vec<f32>| -> u32 {
        if whole && id < patch_vertices && (id as usize) < arr.vertex_count {
            return part_of[id as usize];
        }
        if id_of[id as usize] == u32::MAX {
            id_of[id as usize] = (out_positions.len() / 3) as u32;
            out_positions.extend(arr.position(id));
        }
        id_of[id as usize]
    };
    for (f, face) in arr.faces.iter().enumerate() {
        if !kept[f] {
            continue;
        }
        let t = face.map(|id| map(id, &mut out_positions));
        out_indices.extend(t);
    }
    let mut mesh = super::compact(&out_positions, out_indices);
    // New points close enough to round to the same position are one point; the slivers between them
    // go (only new triangles can be such slivers).
    if let Some(joined) = crate::mesh::join_coincident(&mesh) {
        let tris = joined.indices.as_chunks::<3>().0;
        let mut indices = Vec::with_capacity(joined.indices.len());
        for (k, t) in tris.iter().enumerate() {
            if k < first_new || (t[0] != t[1] && t[1] != t[2] && t[0] != t[2]) {
                indices.extend_from_slice(t);
            }
        }
        mesh = super::compact(&joined.positions, indices);
    }
    control.progress(1.0);
    Ok(Ok(Cut { mesh, first_new }))
}

/// mm: the step of the grid that crossings beside a cut are mended on. A point moves by a few steps at
/// most.
const MEND_STEP: f64 = 1e-4;

/// The cut with the crossings mended that rounding its points to f32 made: slivers beside the cut,
/// thinner than f32 can tell apart, that cross each other. Only the triangles there change; those of
/// the part among them count as new.
fn mend_rounding(made: &Cut, control: &mut Control) -> RepairResult<Cut> {
    let first = made.first_new as u32;
    let mut pairs = tritri::intersecting_pairs(&made.mesh, &mut control.sub(0.0, 0.3))?;
    pairs.retain(|&(a, b)| a >= first || b >= first);
    let (mesh, origin, _) =
        mend_on_grid(&made.mesh, &pairs, MEND_STEP, &mut control.sub(0.3, 1.0))?;
    let same = |t: usize| {
        origin[t] < first
            && exact::corners(&mesh, t as u32) == exact::corners(&made.mesh, origin[t])
    };
    let (old, new): (Vec<usize>, Vec<usize>) = (0..mesh.triangle_count()).partition(|&t| same(t));
    let first_new = old.len();
    let indices = old
        .into_iter()
        .chain(new)
        .flat_map(|t| [0, 1, 2].map(|k| mesh.indices[3 * t + k]))
        .collect();
    Ok(Cut {
        mesh: super::compact(&mesh.positions, indices),
        first_new,
    })
}

/// One cut, checked: closed, oriented and free of new crossings, or what is wrong with it.
pub(crate) fn try_cut(
    part: &Mesh,
    part_solid: &Solid,
    tools: &[Mesh],
    keep: Keep,
    whole: bool,
    control: &mut Control,
) -> RepairResult<Result<Mesh, String>> {
    let made = match cut(
        part,
        part_solid,
        tools,
        keep,
        whole,
        &mut control.sub(0.0, 0.7),
    )? {
        Ok(made) => made,
        Err(why) => return Ok(Err(why)),
    };
    // Nothing kept: the tools take in the whole part, or miss it.
    if made.mesh.triangle_count() == 0 {
        return Ok(Ok(made.mesh));
    }
    let mut checked = super::shell::verify(&made.mesh, made.first_new, &mut control.sub(0.7, 0.8))?;
    if checked.closed && checked.oriented && checked.new_crossings == 0 {
        return Ok(Ok(made.mesh));
    }
    if checked.closed && checked.oriented {
        let mended = mend_rounding(&made, &mut control.sub(0.8, 0.9))?;
        checked = super::shell::verify(&mended.mesh, mended.first_new, &mut control.sub(0.9, 1.0))?;
        if checked.closed && checked.oriented && checked.new_crossings == 0 {
            return Ok(Ok(mended.mesh));
        }
    }
    Ok(Err([
        (!checked.closed).then_some("not closed"),
        (!checked.oriented).then_some("not oriented"),
        (checked.new_crossings > 0).then_some("with crossing triangles"),
    ]
    .into_iter()
    .flatten()
    .collect::<Vec<_>>()
    .join(" and ")))
}

/// Tries a cut up to three times, the tools turned a little about their axes each time, until its
/// result is closed, oriented and free of new crossings.
pub(crate) fn sound_cut(
    part: &Mesh,
    part_solid: &Solid,
    tools: impl Fn(f64) -> Vec<Mesh>,
    keep: Keep,
    whole: bool,
    control: &mut Control,
) -> RepairResult<Result<Mesh, String>> {
    let mut last = String::new();
    for attempt in 0..3 {
        let span = 1.0 / 3.0;
        let mut part_control = control.sub(attempt as f64 * span, (attempt + 1) as f64 * span);
        let turn = attempt as f64 * 0.37 * std::f64::consts::TAU / SEGMENTS as f64;
        match try_cut(
            part,
            part_solid,
            &tools(turn),
            keep,
            whole,
            &mut part_control,
        )? {
            Ok(made) => return Ok(Ok(made)),
            Err(why) => last = why,
        }
    }
    Ok(Err(last))
}
