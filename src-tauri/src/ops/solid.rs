//! Cutting and joining closed solids where they meet only: drain holes and plugs, pins and their
//! holes, free cuts, perforation. The part's triangles near the tools and the tools' own go through
//! the exact arrangement of Wrap part surface (src/repair/arrangement.rs); each patch of it is kept or
//! dropped by which side of the other solid it lies on, and the rest of the part stays as it was.
//! Each body of a part (`shells::split_bodies`) is cut on its own, so bodies that touch or overlap
//! stay as they are and never have to be untangled.
//! Tools should not have faces lying in the part's own: callers place them so.

use crate::texts::{self, Text};
use crate::{msg, text};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::OnceLock;

use rayon::prelude::*;

use super::hollow::SEGMENTS;
use crate::mesh::{Mesh, weld_indexed};
use crate::repair::arrangement::{self, Arrangement};
use crate::repair::bvh::{self, Aabb, Bvh};
use crate::repair::exact::{self, P3, add, cross, dot, length, scale, sub};
use crate::repair::levelset::segment_hit;
use crate::repair::split_edges::split_non_manifold;
use crate::repair::wrap::{join, mend_on_grid, root};
use crate::repair::{Control, RepairError, RepairResult, status, tritri};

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
            if segment_hit(p, dir, a, b, c).is_some() {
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
    /// The part's bodies (`shells::split_bodies`), found when a cut first asks for them.
    bodies: OnceLock<Vec<(Mesh, Solid)>>,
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
            bodies: OnceLock::new(),
        }
    }

    /// The bodies of `part`, which this solid was made from; empty when it is one body, or when a
    /// cavity lies in no single body.
    fn bodies(&self, part: &Mesh) -> &[(Mesh, Solid)] {
        self.bodies.get_or_init(|| {
            let bodies = super::shells::split_bodies(part);
            if bodies.len() < 2 || bodies.iter().any(|b| super::signed_volume(b) < 0.0) {
                return Vec::new();
            }
            bodies
                .into_par_iter()
                .map(|b| {
                    let s = Solid::new(&b);
                    (b, s)
                })
                .collect()
        })
    }

    /// The box both lie in; None when their boxes are apart.
    fn shared_box(&self, other: &Solid) -> Option<Aabb> {
        let (a, b) = (self.tree.bounds()?, other.tree.bounds()?);
        bvh::overlap(&a, &b).then(|| {
            [
                [0, 1, 2].map(|k| a[0][k].max(b[0][k])),
                [0, 1, 2].map(|k| a[1][k].min(b[1][k])),
            ]
        })
    }

    /// The triangles that reach into `boxed`.
    fn within(&self, boxed: &Aabb) -> Vec<u32> {
        let mut found = Vec::new();
        self.tree.query(boxed, |t| found.push(t));
        found
    }

    /// True when the surfaces cross: an edge of one runs through a triangle of the other.
    fn crosses(&self, other: &Solid) -> bool {
        let Some(shared) = self.shared_box(other) else {
            return false;
        };
        let through = |a: &Solid, b: &Solid| {
            a.within(&shared).into_par_iter().any(|t| {
                let c = a.tris[t as usize].map(|v| a.points[v as usize]);
                (0..3).any(|k| {
                    let (p, q) = (c[k], c[(k + 1) % 3]);
                    let mut hit = false;
                    b.tree.segment(p, q, |f| {
                        let [x, y, z] = b.tris[f as usize].map(|v| b.points[v as usize]);
                        hit = hit || segment_hit(p, sub(q, p), x, y, z).is_some();
                    });
                    hit
                })
            })
        };
        through(self, other) || through(other, self)
    }

    /// True when one lies inside the other, as far as its first point tells.
    fn holds_or_lies_in(&self, other: &Solid) -> bool {
        let first = |s: &Solid| s.tris.first().map(|t| s.points[t[0] as usize]);
        self.shared_box(other).is_some()
            && (first(other).is_some_and(|p| self.inside(p))
                || first(self).is_some_and(|p| other.inside(p)))
    }

    /// True when a cut with the closed solid `tool` can change this one.
    fn meets(&self, tool: &Solid) -> bool {
        self.crosses(tool) || self.holds_or_lies_in(tool)
    }

    /// True when they share no point at all, not even a corner, and neither lies in the other.
    fn apart_from(&self, other: &Solid) -> bool {
        let Some(shared) = self.shared_box(other) else {
            return true;
        };
        let corners = |s: &Solid| -> HashSet<[u64; 3]> {
            s.within(&shared)
                .into_iter()
                .flat_map(|t| s.tris[t as usize])
                .map(|v| s.points[v as usize].map(|x| (x + 0.0).to_bits()))
                .collect()
        };
        corners(self).is_disjoint(&corners(other)) && !self.meets(other)
    }

    pub fn inside(&self, p: P3) -> bool {
        self.depth(p) > 0
    }

    /// How many times the surface goes round `p`: 0 outside, more than 1 where the part overlaps
    /// itself.
    fn depth(&self, p: P3) -> i32 {
        winding(&self.points, &self.tris, &self.tree, p, self.reach)
    }
}

/// What a cut made: the mesh, and where its new triangles start (those before are the part's own,
/// untouched).
pub(crate) struct Cut {
    pub mesh: Mesh,
    pub first_new: usize,
    /// What each triangle from `first_new` on is a piece of.
    pieces: Vec<Piece>,
}

/// The flat triangle, of the part or a tool, that a triangle of a cut's result is a piece of.
#[derive(Clone, Copy)]
struct Piece {
    /// Its number among the triangles that took part; `Piece::PATCH` for one that mending made.
    of: u32,
    of_part: bool,
    corners: [P3; 3],
    /// Its unit normal, the way the piece faces.
    facing: P3,
    /// More than one where the part overlaps itself.
    times: u32,
}

impl Piece {
    const PATCH: Piece = Piece {
        of: u32::MAX,
        of_part: false,
        corners: [[0.0; 3]; 3],
        facing: [0.0; 3],
        times: 0,
    };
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
) -> RepairResult<Result<Cut, Text>> {
    let near = near_tools(part_solid, tools);
    let patch: Vec<u32> = (0..part.triangle_count() as u32)
        .filter(|&t| near[t as usize])
        .collect();
    // The local mesh: the patch's triangles, then the tools' (turned for a difference, so the hole's
    // wall faces into the hole).
    let mut positions: Vec<f32> = Vec::new();
    let mut indices: Vec<u32> = Vec::new();
    let mut local_of = HashMap::new();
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
    let local = weld_indexed(&positions, &indices).map_err(RepairError::Failed)?;
    // Welding makes points at one position one point, where pieces of the part touch too, so the
    // part's points are found again by position.
    let bits = |p: &[f32]| [0, 1, 2].map(|k| (p[k] + 0.0).to_bits());
    let mut at_place: HashMap<[u32; 3], u32> = HashMap::new();
    for &v in &part_of {
        at_place
            .entry(bits(&part.positions[3 * v as usize..]))
            .or_insert(v);
    }
    let part_of: Vec<Option<u32>> = (0..local.vertex_count())
        .map(|i| at_place.get(&bits(&local.positions[3 * i..])).copied())
        .collect();
    let arr = match arrangement::build_between(
        &local,
        Some(patch_triangles as u32),
        &mut control.sub(0.0, 0.7),
    )? {
        Ok(arr) => arr,
        Err(why) => {
            return Ok(Err(text!(
                "the cut could not be worked out exactly ({why})",
                why = Text::from(why)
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
    // How often each face is taken, turned round when negative. A part may cross itself, and is
    // then taken as often there as its surface goes round the place: that way every edge of the
    // result has as many triangles running one way as the other, whatever the part does elsewhere.
    let mut taken = vec![0i32; arr.faces.len()];
    let labels: Vec<(i32, Vec<u32>)> = one_sided(&arr, &of_part)
        .into_par_iter()
        .map(|(at, faces)| {
            let times = if of_part(faces[0] as usize) {
                i32::from(tool_solid.inside(at) == (keep == Keep::Intersection))
            } else {
                let deep = part_solid.depth(at);
                if keep == Keep::Union { 1 - deep } else { deep }
            };
            (times, faces)
        })
        .collect();
    for (times, faces) in labels {
        for f in faces {
            taken[f as usize] = times;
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
    let mut pieces: Vec<Piece> = Vec::new();
    let mut id_of: Vec<u32> = vec![u32::MAX; arr.point_count()];
    let mut part_id: HashMap<u32, u32> = HashMap::new();
    let mut made_points: Vec<u32> = Vec::new();
    let mut map = |id: u32, f: usize, out_positions: &mut Vec<f32>| -> u32 {
        let first = part_of.get(id as usize).copied().flatten();
        if let Some(first) = first {
            // Pieces that touch have points of their own at one position: a piece of the part's triangle
            // keeps those of that triangle.
            let own = of_part(f).then(|| {
                let at = arr.position(id);
                let t = 3 * patch[arr.source[f] as usize] as usize;
                (part.indices[t..t + 3].iter().copied())
                    .find(|&v| bits(&part.positions[3 * v as usize..]) == bits(&at))
            });
            let v = own.flatten().unwrap_or(first);
            return if whole {
                v
            } else {
                *part_id.entry(v).or_insert_with(|| {
                    out_positions.extend(arr.position(id));
                    (out_positions.len() / 3 - 1) as u32
                })
            };
        }
        if id_of[id as usize] == u32::MAX {
            id_of[id as usize] = (out_positions.len() / 3) as u32;
            made_points.push(id_of[id as usize]);
            out_positions.extend(arr.position(id));
        }
        id_of[id as usize]
    };
    for (f, face) in arr.faces.iter().enumerate() {
        let copies = taken[f].unsigned_abs() * if of_part(f) { arr.coverage[f] } else { 1 };
        if copies == 0 {
            continue;
        }
        let mut t = face.map(|id| map(id, f, &mut out_positions));
        if taken[f] < 0 {
            t.swap(1, 2);
        }
        let corners = exact::corners(&local, arr.source[f]);
        let n = exact::normal(corners[0], corners[1], corners[2]);
        let turn = if taken[f] < 0 { -1.0 } else { 1.0 };
        let piece = Piece {
            of: arr.source[f],
            of_part: of_part(f),
            corners,
            facing: scale(n, turn / length(n).max(f64::MIN_POSITIVE)),
            times: copies,
        };
        // A wall where the part overlaps itself is there once for each time. Triangles over the same
        // corners would be taken for doubles by a later repair and go, so the others are cut in
        // three round their middle.
        let mut middle = None;
        if copies > 1 {
            let [a, b, c] = face.map(|id| arr.pt(id).p);
            let longest = length(sub(b, a))
                .max(length(sub(c, b)))
                .max(length(sub(a, c)));
            if length(cross(sub(b, a), sub(c, a))) > 10.0 * THIN * longest {
                middle = Some([0, 1, 2].map(|k| ((a[k] + b[k] + c[k]) / 3.0) as f32));
            }
        }
        for copy in 0..copies {
            let mut put = |t: [u32; 3]| {
                out_indices.extend(t);
                pieces.push(piece);
            };
            match middle {
                // Each further copy with a middle of its own.
                Some(m) if copy > 0 => {
                    let at = (out_positions.len() / 3) as u32;
                    let m = [0, 1, 2].map(|k| {
                        let c = out_positions[3 * t[(copy as usize - 1) % 3] as usize + k];
                        m[k] + (c - m[k]) * (0.1 * (copy - 1) as f32)
                    });
                    out_positions.extend(m);
                    for k in 0..3 {
                        put([t[k], t[(k + 1) % 3], at]);
                    }
                }
                _ => put(t),
            }
        }
    }
    // New points close enough to round to the same position are one point; the slivers between them
    // go (only new triangles can be such slivers).
    join_made(&out_positions, &mut out_indices, first_new, &made_points);
    let tris = out_indices.as_chunks::<3>().0;
    let sound = |t: &[u32; 3]| t[0] != t[1] && t[1] != t[2] && t[0] != t[2];
    let mut indices = tris[..first_new].as_flattened().to_vec();
    let mut kept = Vec::with_capacity(pieces.len());
    for (t, &piece) in tris[first_new..].iter().zip(&pieces) {
        if sound(t) {
            indices.extend(t);
            kept.push(piece);
        }
    }
    let mesh = super::compact(&out_positions, indices);
    let pieces = kept;
    let mut made = Cut {
        mesh,
        first_new,
        pieces,
    };
    for _ in 0..SEAM_ROUNDS {
        if !made.part_seams() {
            break;
        }
    }
    made.part_layers(&mut control.sub(0.95, 1.0))?;
    made.drop_specks();
    control.progress(1.0);
    Ok(Ok(made))
}

/// Joins the points a cut made (`made`) with each other and with the points of the new triangles (from
/// `first_new` on) at the same position. The part's own points stay apart where its pieces touch, as
/// Extended repair leaves them: joined and parted again they can end up paired another way, far from the
/// cut, with specks that face inwards. Only where that leaves an edge without its partner all points at its
/// ends are joined.
fn join_made(positions: &[f32], indices: &mut [u32], first_new: usize, made: &[u32]) {
    let place = |v: u32| [0, 1, 2].map(|k| (positions[3 * v as usize + k] + 0.0).to_bits());
    let count = positions.len() / 3;
    let mut is_made = vec![false; count];
    for &v in made {
        is_made[v as usize] = true;
    }
    let mut at: HashMap<[u32; 3], u32> = HashMap::new();
    for own in [true, false] {
        for v in &mut indices[3 * first_new..] {
            if is_made[*v as usize] != own {
                let first = *at.entry(place(*v)).or_insert(*v);
                if !own {
                    *v = first;
                }
            }
        }
    }
    let mut fresh = vec![false; count];
    for &v in &indices[3 * first_new..] {
        fresh[v as usize] = true;
    }
    let mut net: HashMap<(u32, u32), i32> = HashMap::new();
    for t in indices.as_chunks::<3>().0 {
        for k in 0..3 {
            let (a, b) = (t[k], t[(k + 1) % 3]);
            if a != b && fresh[a as usize] && fresh[b as usize] {
                *net.entry((a.min(b), a.max(b))).or_default() += if a < b { 1 } else { -1 };
            }
        }
    }
    let open: HashMap<[u32; 3], u32> = (net.into_iter())
        .filter(|x| x.1 != 0)
        .flat_map(|((a, b), _)| [a, b])
        .map(|v| (place(v), at[&place(v)]))
        .collect();
    if !open.is_empty() {
        for v in indices {
            *v = open.get(&place(*v)).copied().unwrap_or(*v);
        }
    }
}

/// Pieces that only touch each other, joined there because their points lie at one position, each with
/// points of its own again, as Wrap part surface leaves them. The triangles keep their order.
fn touching_apart(mesh: Mesh, control: &mut Control) -> RepairResult<Mesh> {
    if crate::mesh::stats(&mesh).non_manifold_edges == 0 {
        return Ok(mesh);
    }
    Ok(split_non_manifold(&mesh, &[], control)?.mesh)
}

/// mm: the step of the grid that crossings beside a cut are mended on. A point moves by a few steps at
/// most.
const MEND_STEP: f64 = 1e-4;
/// mm: thinner than this is a sliver that rounding can turn over.
const THIN: f64 = 1e-4;

/// How often seams are parted at most: a triangle has three edges, and what is parted can end on
/// another seam.
const SEAM_ROUNDS: usize = 6;
/// The most an inside-out speck may measure to be left out of a cut, in mm³ (`Cut::drop_specks`).
const SPECK: f64 = 1e-4;

/// True when `x` lies in the plane of `y` as far as f32 tells, facing the same way: two layers of the
/// part on each other, whose pieces rounding can make cross.
fn lie_together(x: &[P3; 3], y: &[P3; 3]) -> bool {
    let unit = |t: &[P3; 3]| {
        let n = exact::normal(t[0], t[1], t[2]);
        scale(n, 1.0 / length(n).max(f64::MIN_POSITIVE))
    };
    let (m, n) = (unit(x), unit(y));
    let size = (x.iter().chain(y).flatten()).fold(1.0f64, |m, v| m.max(v.abs()));
    let reach = 4.0 * size * f64::from(f32::EPSILON);
    dot(m, n) > 0.999 && (x.iter()).all(|&p| dot(sub(p, y[0]), n).abs() < reach)
}

/// The sides at an edge: the triangle, the corner the side starts at, and whether it runs from the edge's
/// lower point to the higher.
type Sides = Vec<(u32, usize, bool)>;
/// An edge that more than two triangles share, with its sides.
type Crowded = ((u32, u32), Sides);

impl Cut {
    /// What `t` is a piece of; None for a triangle of the part that took no part in the cut.
    fn piece(&self, t: u32) -> Option<&Piece> {
        (t as usize)
            .checked_sub(self.first_new)
            .map(|k| &self.pieces[k])
    }

    /// The pairs of triangles that cross because of the cut: at least one is new, and it is not the
    /// part's own surface that crossed itself there before, nor a wall that is there more than once.
    fn new_crossings(&self, control: &mut Control) -> RepairResult<Vec<(u32, u32)>> {
        let mut pairs = tritri::intersecting_pairs(&self.mesh, control)?;
        let part = |t: u32| match self.piece(t) {
            Some(p) => p.of_part.then_some(p.corners),
            None => Some(exact::corners(&self.mesh, t)),
        };
        pairs.retain(|&(a, b)| match (self.piece(a), self.piece(b)) {
            (None, None) => false,
            (Some(x), Some(y)) if x.of == y.of => x.times < 2,
            _ => match (part(a), part(b)) {
                (Some(x), Some(y)) => !tritri::intersect(&x, &y) && !lie_together(&x, &y),
                _ => true,
            },
        });
        Ok(pairs)
    }

    /// What is wrong with it, "" when nothing is, and the new crossings.
    fn faults(&self, control: &mut Control) -> RepairResult<(Text, Vec<(u32, u32)>)> {
        let status = status::analyze(&self.mesh, &mut control.sub(0.0, 0.3))?.status;
        let pairs = self.new_crossings(&mut control.sub(0.3, 1.0))?;
        let what = [
            (!status.closed).then_some(msg!("not closed")),
            (!status.oriented).then_some(msg!("not oriented")),
            (!pairs.is_empty()).then_some(CROSSING),
        ];
        let what = what.into_iter().flatten().map(Text::from).collect();
        Ok((texts::join(what, texts::and), pairs))
    }

    /// Where two layers of the part lie on each other, the tools' surface has the points of both along
    /// their common line, and each layer only its own. An edge without its partner is parted at the
    /// points on it that belong to other such edges. False when there was nothing to part.
    fn part_seams(&mut self) -> bool {
        let first = self.first_new;
        let (old, new) = self.mesh.indices.as_chunks::<3>().0.split_at(first);
        let mut fresh = vec![false; self.mesh.vertex_count()];
        for &v in new.as_flattened() {
            fresh[v as usize] = true;
        }
        // Per edge, how many more triangles run along it one way than the other.
        let mut net: HashMap<(u32, u32), i32> = HashMap::new();
        for t in old.iter().chain(new) {
            for k in 0..3 {
                let (a, b) = (t[k], t[(k + 1) % 3]);
                if fresh[a as usize] && fresh[b as usize] {
                    *net.entry((a.min(b), a.max(b))).or_default() += if a < b { 1 } else { -1 };
                }
            }
        }
        net.retain(|_, n| *n != 0);
        let mut ends: Vec<u32> = net.keys().flat_map(|&(a, b)| [a, b]).collect();
        ends.sort_unstable();
        ends.dedup();
        // The points on each such edge, in order.
        let on = |a: u32, b: u32| -> Vec<u32> {
            let (p, q) = (exact::vertex(&self.mesh, a), exact::vertex(&self.mesh, b));
            let d = sub(q, p);
            let size = p.iter().chain(&q).fold(1.0f64, |m, x| m.max(x.abs()));
            let reach = 4.0 * size * f64::from(f32::EPSILON);
            let mut found: Vec<(f64, u32)> = ends
                .iter()
                .filter(|&&v| v != a && v != b)
                .filter_map(|&v| {
                    let x = sub(exact::vertex(&self.mesh, v), p);
                    let at = dot(x, d) / dot(d, d);
                    let off = length(sub(x, scale(d, at)));
                    (at > 0.0 && at < 1.0 && off < reach).then_some((at, v))
                })
                .collect();
            found.sort_by(|x, y| x.0.total_cmp(&y.0));
            found.into_iter().map(|x| x.1).collect()
        };
        let parts: HashMap<(u32, u32), Vec<u32>> = (net.keys())
            .map(|&(a, b)| ((a, b), on(a, b)))
            .filter(|x| !x.1.is_empty())
            .collect();
        if parts.is_empty() {
            return false;
        }
        let mut indices = old.as_flattened().to_vec();
        let mut pieces = Vec::with_capacity(self.pieces.len());
        let mut changed = false;
        for (t, &piece) in new.iter().zip(&self.pieces) {
            // One edge at a time; the next round does the others.
            let edge = (0..3).find(|&k| {
                let (a, b) = (t[k], t[(k + 1) % 3]);
                let key = (a.min(b), a.max(b));
                net.get(&key).is_some_and(|&n| (n > 0) == (a < b)) && parts.contains_key(&key)
            });
            let Some(k) = edge else {
                indices.extend(t);
                pieces.push(piece);
                continue;
            };
            changed = true;
            let (a, b, c) = (t[k], t[(k + 1) % 3], t[(k + 2) % 3]);
            let mut along = parts[&(a.min(b), a.max(b))].clone();
            // A sliver with all three corners on the edge goes: its other two edges are the parted one.
            if along.contains(&c) {
                continue;
            }
            if a > b {
                along.reverse();
            }
            let mut from = a;
            for to in along.into_iter().chain([b]) {
                indices.extend([from, to, c]);
                pieces.push(piece);
                from = to;
            }
        }
        self.mesh.indices = indices;
        self.pieces = pieces;
        changed
    }

    /// Leaves out the specks that a cut parts from the rest and that face inward. Where the part folds over
    /// itself its surface can go round a place the wrong way, and a wall there bounds no material. So does
    /// one thinner than rounding, turned over by it.
    fn drop_specks(&mut self) {
        let (old, new) = (self.mesh.indices.as_chunks::<3>().0).split_at(self.first_new);
        let mut shell: Vec<u32> = (0..self.mesh.vertex_count() as u32).collect();
        fn root(shell: &mut [u32], mut v: u32) -> u32 {
            while shell[v as usize] != v {
                shell[v as usize] = shell[shell[v as usize] as usize];
                v = shell[v as usize];
            }
            v
        }
        for t in new {
            for v in &t[1..] {
                let (a, b) = (root(&mut shell, t[0]), root(&mut shell, *v));
                shell[a.max(b) as usize] = a.min(b);
            }
        }
        // Per shell: six times its volume, measured from its own first point, and whether the cut made a
        // wall of it.
        let mut found: HashMap<u32, (P3, f64, bool)> = HashMap::new();
        for (t, piece) in new.iter().zip(&self.pieces) {
            let [a, b, c] = t.map(|v| exact::vertex(&self.mesh, v));
            let of = (found.entry(root(&mut shell, t[0]))).or_insert((a, 0.0, false));
            of.1 += dot(sub(a, of.0), cross(sub(b, of.0), sub(c, of.0)));
            of.2 |= !piece.of_part;
        }
        for v in old.as_flattened() {
            found.remove(&root(&mut shell, *v));
        }
        found.retain(|_, x| x.2 && x.1 <= 0.0 && x.1 > -6.0 * SPECK);
        if found.is_empty() {
            return;
        }
        let keep: Vec<bool> = (new.iter())
            .map(|t| !found.contains_key(&root(&mut shell, t[0])))
            .collect();
        let kept = new.iter().zip(&keep).filter(|x| *x.1).flat_map(|x| *x.0);
        let indices = old.as_flattened().iter().copied().chain(kept).collect();
        let mut at = keep.iter();
        self.pieces.retain(|_| *at.next().unwrap());
        self.mesh = super::compact(&self.mesh.positions, indices);
    }

    /// Every edge between two points of the new triangles, with its sides.
    fn sides(&self, mesh: &Mesh) -> HashMap<(u32, u32), Sides> {
        let tris = mesh.indices.as_chunks::<3>().0;
        let mut fresh = vec![false; mesh.vertex_count()];
        for &v in tris[self.first_new..].as_flattened() {
            fresh[v as usize] = true;
        }
        let mut on: HashMap<(u32, u32), Sides> = HashMap::new();
        for (t, c) in tris.iter().enumerate() {
            for k in 0..3 {
                let (a, b) = (c[k], c[(k + 1) % 3]);
                if fresh[a as usize] && fresh[b as usize] {
                    (on.entry((a.min(b), a.max(b))).or_default()).push((t as u32, k, a < b));
                }
            }
        }
        on
    }

    /// Layers that only touch, parted (`touching_apart`). Where more than two meet along an edge and share
    /// both its ends, that leaves the edge open: there each two of them get a middle of their own first.
    fn part_layers(&mut self, control: &mut Control) -> RepairResult<()> {
        let place = |m: &Mesh, e: &(u32, u32)| {
            let bits =
                |v: u32| [0, 1, 2].map(|k| (m.positions[3 * v as usize + k] + 0.0).to_bits());
            let (a, b) = (bits(e.0), bits(e.1));
            (a.min(b), a.max(b))
        };
        for _ in 0..SEAM_ROUNDS {
            let apart = touching_apart(self.mesh.clone(), control)?;
            let open: HashSet<_> = (self.sides(&apart).iter())
                .filter(|x| x.1.len() == 1)
                .map(|x| place(&apart, x.0))
                .collect();
            let mut crowded: Vec<_> = self.sides(&self.mesh).into_iter().collect();
            crowded.retain(|(e, sides)| {
                sides.len() > 2
                    && sides.iter().all(|s| s.0 as usize >= self.first_new)
                    && open.contains(&place(&self.mesh, e))
            });
            if crowded.is_empty() {
                self.mesh = apart;
                return Ok(());
            }
            crowded.sort_unstable();
            self.part_pairs(&crowded);
        }
        self.mesh = touching_apart(std::mem::take(&mut self.mesh), control)?;
        Ok(())
    }

    /// Parts each edge in its middle, once for every two of its triangles that belong together: those that
    /// run along it in opposite directions, the nearest round it first, so that no two pairs cross. A
    /// triangle is parted along one edge at a time.
    fn part_pairs(&mut self, edges: &[Crowded]) {
        let mut middle: HashMap<u32, (usize, u32)> = HashMap::new();
        for ((a, b), sides) in edges {
            if sides.iter().any(|s| middle.contains_key(&s.0)) {
                continue;
            }
            let (p, q) = (exact::vertex(&self.mesh, *a), exact::vertex(&self.mesh, *b));
            let axis = sub(q, p);
            let (u, v) = basis(scale(axis, 1.0 / length(axis).max(f64::MIN_POSITIVE)));
            let mut round: Vec<(f64, u32, usize, bool)> = (sides.iter())
                .map(|&(t, k, up)| {
                    let c = self.mesh.indices[3 * t as usize + (k + 2) % 3];
                    let d = sub(exact::vertex(&self.mesh, c), p);
                    (dot(d, v).atan2(dot(d, u)), t, k, up)
                })
                .collect();
            round.sort_by(|x, y| x.0.total_cmp(&y.0).then(x.1.cmp(&y.1)));
            let at = [0, 1, 2].map(|k| ((p[k] + q[k]) / 2.0) as f32);
            let mut waiting: Vec<(u32, usize, bool)> = Vec::new();
            for (_, t, k, up) in round {
                match waiting.last() {
                    Some(&(other, j, down)) if down != up => {
                        waiting.pop();
                        let id = self.mesh.vertex_count() as u32;
                        self.mesh.positions.extend(at);
                        middle.insert(t, (k, id));
                        middle.insert(other, (j, id));
                    }
                    _ => waiting.push((t, k, up)),
                }
            }
        }
        let first = self.first_new;
        let (old, new) = self.mesh.indices.as_chunks::<3>().0.split_at(first);
        let mut indices = old.as_flattened().to_vec();
        let mut pieces = Vec::with_capacity(self.pieces.len());
        for (i, (t, &piece)) in new.iter().zip(&self.pieces).enumerate() {
            match middle.get(&((first + i) as u32)) {
                Some(&(k, m)) => {
                    let (a, b, c) = (t[k], t[(k + 1) % 3], t[(k + 2) % 3]);
                    indices.extend([a, m, c, m, b, c]);
                    pieces.extend([piece; 2]);
                }
                None => {
                    indices.extend(t);
                    pieces.push(piece);
                }
            }
        }
        self.mesh.indices = indices;
        self.pieces = pieces;
    }

    /// Rounding the cut's points to f32 can turn a sliver between three points in a line over, so that
    /// it folds onto its neighbour. Within one flat piece the shared edge is drawn between the other
    /// two corners instead: no point moves, so the surface and the volume stay.
    fn redraw_folds(&mut self) {
        let first = self.first_new;
        let mut tris: Vec<[u32; 3]> = self.mesh.indices.as_chunks::<3>().0.to_vec();
        let point = |v: u32| exact::vertex(&self.mesh, v);
        // Height over the longest side as the flat piece sees it: negative when turned over.
        let height = |t: [u32; 3], n: P3| {
            let [a, b, c] = t.map(point);
            let longest = length(sub(b, a))
                .max(length(sub(c, b)))
                .max(length(sub(a, c)));
            dot(cross(sub(b, a), sub(c, a)), n) / longest.max(f64::MIN_POSITIVE)
        };
        let mut fresh = vec![false; self.mesh.vertex_count()];
        for t in &tris[first..] {
            for &v in t {
                fresh[v as usize] = true;
            }
        }
        // The triangle on each edge, by direction; u32::MAX where several are.
        let mut on: HashMap<(u32, u32), u32> = HashMap::new();
        for (t, c) in tris.iter().enumerate() {
            for k in 0..3 {
                let (a, b) = (c[k], c[(k + 1) % 3]);
                if fresh[a as usize] && fresh[b as usize] {
                    on.entry((a, b))
                        .and_modify(|x| *x = u32::MAX)
                        .or_insert(t as u32);
                }
            }
        }
        let mut todo: Vec<(f64, u32)> = (first..tris.len())
            .map(|t| (height(tris[t], self.pieces[t - first].facing), t as u32))
            .filter(|x| x.0 < THIN)
            .collect();
        todo.sort_by(|x, y| x.0.total_cmp(&y.0).then(x.1.cmp(&y.1)));
        let mut queue: std::collections::VecDeque<u32> = todo.into_iter().map(|x| x.1).collect();
        let mut left = 20 * queue.len();
        while let Some(t) = queue.pop_front() {
            if left == 0 {
                break;
            }
            left -= 1;
            let n = self.pieces[t as usize - first].facing;
            let old = height(tris[t as usize], n);
            if old >= THIN {
                continue;
            }
            // The redrawing that leaves the thinner of the two highest.
            let mut best: Option<(f64, u32, [u32; 3], [u32; 3])> = None;
            for k in 0..3 {
                let c = tris[t as usize];
                let (a, b, x) = (c[k], c[(k + 1) % 3], c[(k + 2) % 3]);
                let Some(&u) = on.get(&(b, a)) else { continue };
                if u == u32::MAX || (u as usize) < first {
                    continue;
                }
                if dot(self.pieces[u as usize - first].facing, n) < 1.0 - 1e-12 {
                    continue;
                }
                let Some(&y) = tris[u as usize].iter().find(|&&v| v != a && v != b) else {
                    continue;
                };
                if y == x || on.contains_key(&(x, y)) || on.contains_key(&(y, x)) {
                    continue;
                }
                let (p, q) = ([a, y, x], [y, b, x]);
                let new = height(p, n).min(height(q, n));
                if new > old.min(height(tris[u as usize], n)) && best.is_none_or(|b| new > b.0) {
                    best = Some((new, u, p, q));
                }
            }
            let Some((_, u, p, q)) = best else { continue };
            for w in [t, u] {
                let c = tris[w as usize];
                for k in 0..3 {
                    on.remove(&(c[k], c[(k + 1) % 3]));
                }
            }
            for (w, c) in [(t, p), (u, q)] {
                tris[w as usize] = c;
                for k in 0..3 {
                    on.insert((c[k], c[(k + 1) % 3]), w);
                }
                queue.push_back(w);
            }
        }
        self.mesh.indices = tris.into_flattened();
    }
}

/// The cut with the crossings mended that rounding its points to f32 made: slivers beside the cut,
/// thinner than f32 can tell apart, that cross each other. Only the triangles there change; those of
/// the part among them count as new.
fn mend_rounding(made: &Cut, pairs: &[(u32, u32)], control: &mut Control) -> RepairResult<Cut> {
    let first = made.first_new as u32;
    let (mesh, origin, _) = mend_on_grid(&made.mesh, pairs, MEND_STEP, control)?;
    let same = |t: usize| {
        origin[t] < first
            && exact::corners(&mesh, t as u32) == exact::corners(&made.mesh, origin[t])
    };
    let (old, new): (Vec<usize>, Vec<usize>) = (0..mesh.triangle_count()).partition(|&t| same(t));
    let first_new = old.len();
    // A face mending left as an old triangle's plane counts as a piece of that triangle.
    let pieces = (new.iter())
        .map(|&t| match origin[t] {
            o if (o as usize) >= made.mesh.triangle_count() => Piece::PATCH,
            o => made.piece(o).copied().unwrap_or_else(|| Piece {
                of: u32::MAX - 1 - o,
                of_part: true,
                corners: exact::corners(&made.mesh, o),
                ..Piece::PATCH
            }),
        })
        .collect();
    let indices = old
        .into_iter()
        .chain(new)
        .flat_map(|t| [0, 1, 2].map(|k| mesh.indices[3 * t + k]))
        .collect();
    Ok(Cut {
        mesh: super::compact(&mesh.positions, indices),
        first_new,
        pieces,
    })
}

/// `part` cut by `tools` as `cut` does it, but each body on its own, each result checked
/// (`try_body`) and all of them put side by side again. Bodies the tools do not meet stay triangle
/// for triangle. Or what is wrong with the result.
pub(crate) fn try_cut(
    part: &Mesh,
    part_solid: &Solid,
    tools: &[Mesh],
    keep: Keep,
    whole: bool,
    control: &mut Control,
) -> RepairResult<Result<Mesh, Text>> {
    let bodies = part_solid.bodies(part);
    if bodies.is_empty() {
        return try_body(part, part_solid, tools, keep, whole, control);
    }
    control.check()?;
    let solids: Vec<Solid> = tools.par_iter().map(Solid::new).collect();
    // The tools each body meets.
    let met: Vec<Vec<usize>> = bodies
        .par_iter()
        .map(|(_, body)| {
            (0..tools.len())
                .filter(|&t| body.meets(&solids[t]))
                .collect()
        })
        .collect();
    control.check()?;
    if keep == Keep::Union {
        return grow_together(bodies, tools, &met, whole, control);
    }
    let mut made: Vec<Mesh> = Vec::new();
    let mut control = control.sub(0.05, 1.0);
    let cut_ones = met.iter().filter(|m| !m.is_empty()).count().max(1) as f64;
    let mut done = 0.0;
    for ((body, solid), met) in bodies.iter().zip(&met) {
        if met.is_empty() {
            if keep == Keep::Difference && whole {
                made.push(body.clone());
            }
            continue;
        }
        let own: Vec<Mesh> = met.iter().map(|&t| tools[t].clone()).collect();
        let mut one = control.sub(done / cut_ones, (done + 1.0) / cut_ones);
        match try_body(body, solid, &own, keep, whole, &mut one)? {
            Ok(mesh) => made.push(mesh),
            Err(why) => return Ok(Err(why)),
        }
        done += 1.0;
    }
    super::concat(&made.iter().collect::<Vec<_>>())
        .map(Ok)
        .map_err(RepairError::Failed)
}

/// The bodies and the tools as one: every tool grows together with the bodies it meets, as far as those
/// are apart from each other. A body that touches one of them stays a shell of its own, as it was, and
/// the tool runs into it.
fn grow_together(
    bodies: &[(Mesh, Solid)],
    tools: &[Mesh],
    met: &[Vec<usize>],
    whole: bool,
    control: &mut Control,
) -> RepairResult<Result<Mesh, Text>> {
    // Tools with the bodies they grow together with; a body is in one group at most.
    let mut groups: Vec<(Vec<usize>, Vec<usize>)> = Vec::new();
    for t in 0..tools.len() {
        control.check()?;
        let mut group: (Vec<usize>, Vec<usize>) = (vec![t], Vec::new());
        for b in (0..bodies.len()).filter(|&b| met[b].contains(&t)) {
            if group.1.contains(&b) {
                continue;
            }
            // The body comes with all that has grown on it already.
            let old = groups.iter().position(|g| g.1.contains(&b));
            let with: &[usize] = old.map_or(std::slice::from_ref(&b), |i| &groups[i].1);
            let apart = with
                .iter()
                .all(|&x| (group.1.iter()).all(|&y| bodies[x].1.apart_from(&bodies[y].1)));
            if !apart {
                continue;
            }
            match old.map(|i| groups.swap_remove(i)) {
                Some((tools, with)) => {
                    group.0.extend(tools);
                    group.1.extend(with);
                }
                None => group.1.push(b),
            }
        }
        groups.push(group);
    }
    let mut made: Vec<Mesh> = Vec::new();
    let count = groups.len() as f64;
    for (i, (with_tools, with)) in groups.iter().enumerate() {
        let own_tools: Vec<Mesh> = with_tools.iter().map(|&t| tools[t].clone()).collect();
        if with.is_empty() {
            made.extend(own_tools);
            continue;
        }
        let own = super::concat(&with.iter().map(|&b| &bodies[b].0).collect::<Vec<_>>())
            .map_err(RepairError::Failed)?;
        let mut one = control.sub(i as f64 / count, (i + 1) as f64 / count);
        match try_body(
            &own,
            &Solid::new(&own),
            &own_tools,
            Keep::Union,
            whole,
            &mut one,
        )? {
            Ok(mesh) => made.push(mesh),
            Err(why) => return Ok(Err(why)),
        }
    }
    let grown: HashSet<usize> = groups.iter().flat_map(|g| g.1.iter().copied()).collect();
    let rest = (0..bodies.len())
        .filter(|b| !grown.contains(b))
        .map(|b| &bodies[b].0);
    super::concat(&made.iter().chain(rest).collect::<Vec<_>>())
        .map(Ok)
        .map_err(RepairError::Failed)
}

/// The triangles of `part` that the boxes round `tools` reach.
fn near_tools(part: &Solid, tools: &[Mesh]) -> Vec<bool> {
    let mut near = vec![false; part.tris.len()];
    for b in tools.iter().filter_map(crate::mesh::bounds) {
        let b = [
            b[0].map(|x| f64::from(x) - 0.01),
            b[1].map(|x| f64::from(x) + 0.01),
        ];
        part.tree.query(&b, |t| near[t as usize] = true);
    }
    near
}

/// True when triangles of the part that take part in a cut by `tools` cross each other.
fn crosses_itself(
    part: &Mesh,
    part_solid: &Solid,
    tools: &[Mesh],
    control: &mut Control,
) -> RepairResult<bool> {
    let near = near_tools(part_solid, tools);
    let tris = part.indices.as_chunks::<3>().0;
    let indices = (tris.iter().zip(&near)).filter(|x| *x.1).flat_map(|x| *x.0);
    let near = super::compact(&part.positions, indices.collect());
    // Pieces that only touch do not cross: their points are joined first.
    let near = crate::mesh::join_coincident(&near).unwrap_or(near);
    Ok(!tritri::intersecting_pairs(&near, control)?.is_empty())
}

const CROSSING: &str = msg!("with crossing triangles");

/// One cut, checked: closed, oriented and free of new crossings, or what is wrong with it.
fn try_body(
    part: &Mesh,
    part_solid: &Solid,
    tools: &[Mesh],
    keep: Keep,
    whole: bool,
    control: &mut Control,
) -> RepairResult<Result<Mesh, Text>> {
    let mut made = match cut(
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
    let (mut what, mut pairs) = made.faults(&mut control.sub(0.7, 0.75))?;
    if what == CROSSING {
        made.redraw_folds();
        (what, pairs) = made.faults(&mut control.sub(0.75, 0.8))?;
    }
    // Such a crossing comes from rounding alone and is no deeper than that. In a part that crosses itself
    // there anyway it does no harm, and mending would move points of the part.
    if what.is_empty()
        || what == CROSSING && crosses_itself(part, part_solid, tools, &mut control.sub(0.8, 0.8))?
    {
        return Ok(Ok(made.mesh));
    }
    if what != CROSSING {
        return Ok(Err(what));
    }
    let mut mended = mend_rounding(&made, &pairs, &mut control.sub(0.8, 0.9))?;
    mended.mesh = touching_apart(mended.mesh, &mut control.sub(0.9, 0.9))?;
    let (what, _) = mended.faults(&mut control.sub(0.9, 1.0))?;
    Ok(if what.is_empty() {
        Ok(mended.mesh)
    } else {
        Err(what)
    })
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
) -> RepairResult<Result<Mesh, Text>> {
    let mut last = Text::default();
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

/// What to say when a cut was refused with `why`: `what` could not be done, for the part's own surface
/// when a body of it crosses itself where the tools (in the box `at`) are, else with `advice`.
pub(crate) fn refusal(
    part: &Mesh,
    at: &Aabb,
    what: &'static str,
    why: &Text,
    advice: &'static str,
    control: &mut Control,
) -> RepairResult<RepairError> {
    let mut own = Vec::new();
    for body in super::shells::split_bodies(part) {
        control.check()?;
        // The triangles the tools take part in, first, and those they can cross.
        let boxes = bvh::triangle_boxes(&body);
        let (mut near, mut round) = (Vec::new(), bvh::EMPTY);
        for (t, b) in boxes
            .iter()
            .enumerate()
            .filter(|(_, b)| bvh::overlap(b, at))
        {
            near.push(t);
            bvh::grow(&mut round, b);
        }
        let count = near.len() as u32;
        if count > 0 {
            let beside = |b: &Aabb| !bvh::overlap(b, at) && bvh::overlap(b, &round);
            near.extend((0..boxes.len()).filter(|&t| beside(&boxes[t])));
            let corners = |t: usize| [0, 1, 2].map(|k| body.indices[3 * t + k]);
            let near = super::compact(
                &body.positions,
                near.into_iter().flat_map(corners).collect(),
            );
            own = tritri::intersecting_pairs(&near, &mut control.sub(0.0, 0.0))?;
            own.retain(|&(a, b)| a.min(b) < count);
        }
        if !own.is_empty() {
            break;
        }
    }
    Ok(RepairError::Failed(if own.is_empty() {
        text!(
            "{what} (the result was {why}). {advice}",
            what = Text::from(what),
            why = why,
            advice = Text::from(advice)
        )
    } else {
        text!(
            "{what}, since the part's own surface crosses itself there. Run Extended repair on the part first, then try again.",
            what = Text::from(what)
        )
    }))
}

/// The box round all of `tools`.
pub(crate) fn box_round<'a>(tools: impl IntoIterator<Item = &'a Mesh>) -> Aabb {
    let mut out = bvh::EMPTY;
    for b in tools.into_iter().filter_map(crate::mesh::bounds) {
        bvh::grow(&mut out, &b.map(|p| p.map(f64::from)));
    }
    out
}
