//! Repair › Clean jagged seams, on a part that is not repaired yet: where a small body (a post) is pushed
//! into a larger one (a wall) so that their surfaces nearly coincide, the two cross again and again
//! and joining them leaves small teeth and star shapes. This sinks the small body's surface under
//! the large one's there, by at most twice the limit, so that joining keeps the large one's clean
//! surface.
//! - Only points within `limit` of a larger body's surface that faces the same way move, straight
//!   into it. Half the limit out and below goes to `limit` under it; from there the push fades out.
//! - Where the larger body is thinner than three times the limit, nothing moves: it would come out
//!   on the other side.
//! - Bodies are told apart as the parts of the mesh joined over edges, so a damaged body stays one.

use crate::{msg, text};
use std::collections::HashSet;

use rayon::prelude::*;

use super::exact::{self, P3, add, dot, scale, sub};
use super::topology::{Edges, Link, components};
use super::{Control, Origin, Outcome, RepairResult, bvh, levelset, tritri};
use crate::mesh::{Mesh, fmt_count};
use crate::ops::collapse::{normal, rounded};
use crate::ops::shell::field::closest_on_triangle;

/// The limits the window offers, mm.
pub const LEAST_LIMIT: f64 = 0.01;
pub const MOST_LIMIT: f64 = 0.5;

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct SeamParams {
    /// Surfaces closer than this nearly coincide, mm.
    pub limit: f64,
}

const ONE_BODY: &str = msg!(
    "Nothing was changed: the part is one body, so it has no seams to clean. Use this before the repair, which joins the bodies."
);
const NOTHING_CLOSE: &str = msg!(
    "Nothing was changed: no two bodies of the part nearly coincide. Use this before the repair, which joins the bodies."
);

/// Cosine of the most two surfaces that nearly coincide may lean apart (25 degrees).
const FACING: f64 = 0.906;

/// Where a point goes and the body it sinks into; None when it stays.
type Move = Option<(P3, u32)>;

/// Moves the points. The triangles round them are selected afterwards, so the view shows where.
pub fn run(mesh: &Mesh, s: &SeamParams, control: &mut Control) -> RepairResult<Outcome> {
    control.stage(msg!("Looking for jagged seams"));
    let tris = mesh.indices.as_chunks::<3>().0;
    let (body, bodies) = components(mesh, &Edges::new(mesh), Link::Edge);
    if bodies < 2 {
        return Ok(Outcome::unchanged(mesh, ONE_BODY));
    }
    control.check()?;
    let points: Vec<P3> = (0..mesh.vertex_count() as u32)
        .map(|v| exact::vertex(mesh, v))
        .collect();
    let normals: Vec<P3> = tris
        .par_iter()
        .map(|t| normal(&t.map(|v| points[v as usize])))
        .collect();
    let mut area = vec![0.0; bodies];
    for (t, n) in normals.iter().enumerate() {
        area[body[t] as usize] += exact::length(*n);
    }
    // Under the surface of a body that is inside out is outside it, so nothing sinks into those.
    let volume = volumes(tris, &points, &body, bodies);
    // The bodies by size, largest first; a tie goes by number.
    let larger = |a: u32, b: u32| (area[a as usize], b) > (area[b as usize], a);
    // Each point's body, and the ways its triangles face; a point two bodies share stays.
    const NONE: u32 = u32::MAX;
    const SHARED: u32 = u32::MAX - 1;
    let mut owner = vec![NONE; points.len()];
    let mut starts = vec![0u32; points.len() + 1];
    for (t, tri) in tris.iter().enumerate() {
        for &v in tri {
            let o = &mut owner[v as usize];
            *o = if *o == NONE || *o == body[t] {
                body[t]
            } else {
                SHARED
            };
            starts[v as usize + 1] += 1;
        }
    }
    for i in 0..points.len() {
        starts[i + 1] += starts[i];
    }
    let mut fill = starts.clone();
    let mut around = vec![0u32; mesh.indices.len()];
    for (t, tri) in tris.iter().enumerate() {
        for &v in tri {
            around[fill[v as usize] as usize] = t as u32;
            fill[v as usize] += 1;
        }
    }
    control.check()?;
    let tree = bvh::Bvh::new(&bvh::boxes_of(&points, tris));
    let limit = s.limit;
    let cancel = control.cancel_flag();
    let mut moved: Vec<Move> = (0..points.len())
        .into_par_iter()
        .map(|v| {
            if owner[v] >= SHARED || cancel.load(std::sync::atomic::Ordering::Relaxed) {
                return None;
            }
            let p = points[v];
            let own = &around[starts[v] as usize..starts[v + 1] as usize];
            let mut best: Option<(f64, P3, P3, u32)> = None;
            let query = [p.map(|x| x - limit), p.map(|x| x + limit)];
            tree.query(&query, |t| {
                let t = t as usize;
                if body[t] == owner[v]
                    || volume[body[t] as usize] <= 0.0
                    || !larger(body[t], owner[v])
                {
                    return;
                }
                let n = normals[t];
                let l = exact::length(n);
                if l == 0.0 {
                    return;
                }
                let faces = own.iter().any(|&o| {
                    let m = normals[o as usize];
                    dot(m, n) > FACING * l * exact::length(m)
                });
                if !faces {
                    return;
                }
                let [a, b, c] = tris[t].map(|w| points[w as usize]);
                let q = closest_on_triangle(p, a, b, c);
                let d = exact::length(sub(p, q));
                if d <= limit && best.is_none_or(|(e, ..)| d < e) {
                    best = Some((d, q, scale(n, 1.0 / l), body[t]));
                }
            });
            let (_, q, n, into) = best?;
            let height = dot(sub(p, q), n);
            // To `limit` under it up to half the limit out, then fading out to none at the limit.
            let to = if height <= 0.5 * limit {
                -limit
            } else {
                4.0 * height - 3.0 * limit
            };
            if to >= height {
                return None;
            }
            // Its own surface has to carry on along the larger body's. Where the two only sit side by
            // side with their faces level, sinking the rim would cut a groove between them.
            let along = |&o: &u32| {
                let m = normals[o as usize];
                if dot(m, n) <= FACING * exact::length(m) {
                    return true;
                }
                let corners = tris[o as usize].map(|w| points[w as usize]);
                let middle = [0, 1, 2].map(|k| corners.iter().map(|c| c[k]).sum::<f64>() / 3.0);
                let query = [middle.map(|x| x - limit), middle.map(|x| x + limit)];
                let mut covered = false;
                tree.query(&query, |t| {
                    if covered || body[t as usize] != into {
                        return;
                    }
                    let [a, b, c] = tris[t as usize].map(|w| points[w as usize]);
                    let d = sub(middle, closest_on_triangle(middle, a, b, c));
                    covered = exact::length(d) <= limit;
                });
                covered
            };
            if !own.iter().all(along) {
                return None;
            }
            // Three limits of solid under the surface there, in the larger body and in its own.
            let under = scale(n, -3.0 * limit);
            let start = add(q, scale(n, -1e-3 * limit));
            let mut thin = false;
            tree.segment(start, add(q, under), |t| {
                let t = t as usize;
                if thin || body[t] == owner[v] || dot(normals[t], n) >= 0.0 {
                    return;
                }
                let [a, b, c] = tris[t].map(|w| points[w as usize]);
                thin = levelset::segment_hit(start, sub(add(q, under), start), a, b, c).is_some();
            });
            let query = [p.map(|x| x - 3.0 * limit), p.map(|x| x + 3.0 * limit)];
            tree.query(&query, |t| {
                let t = t as usize;
                // The sides of a post stand along the push, so only what faces back counts.
                if thin
                    || body[t] != owner[v]
                    || dot(normals[t], n) >= -0.5 * exact::length(normals[t])
                {
                    return;
                }
                let [a, b, c] = tris[t].map(|w| points[w as usize]);
                thin = exact::length(sub(p, closest_on_triangle(p, a, b, c))) < 3.0 * limit;
            });
            (!thin).then(|| (rounded(add(p, scale(n, to - height))), into))
        })
        .collect();
    control.check()?;
    control.progress(0.7);
    hold_folds(tris, &points, &normals, &body, &tree, limit, &mut moved);
    hold_contacts(tris, &points, &body, &tree, &mut moved, control)?;
    let count = moved.iter().flatten().count();
    if count == 0 {
        return Ok(Outcome::unchanged(mesh, NOTHING_CLOSE));
    }
    let mut furthest = 0.0f64;
    let mut positions = mesh.positions.clone();
    for (v, x) in moved.iter().enumerate() {
        if let Some((x, _)) = x {
            furthest = furthest.max(exact::length(sub(*x, points[v])));
            for k in 0..3 {
                positions[3 * v + k] = x[k] as f32;
            }
        }
    }
    let round: Vec<u32> = (0..tris.len() as u32)
        .filter(|&t| {
            tris[t as usize]
                .iter()
                .any(|&v| moved[v as usize].is_some())
        })
        .collect();
    control.progress(1.0);
    Ok(Outcome {
        mesh: Mesh {
            positions,
            indices: mesh.indices.clone(),
        },
        changed: true,
        origin: Origin::Same,
        message: text!(
            "Moved {n} point by at most {furthest} mm, under the surface they nearly touch."
                | "Moved {n} points by at most {furthest} mm, under the surface they nearly touch.",
            n = fmt_count(count as u64),
            furthest = format!("{furthest:.3}")
        ),
        warnings: Vec::new(),
        concerns: Vec::new(),
        highlight: None,
        select: Some(round),
    })
}

/// Six times each body's signed volume, taken about a point of its own so that a hole matters little.
fn volumes(tris: &[[u32; 3]], points: &[P3], body: &[u32], bodies: usize) -> Vec<f64> {
    let mut sum = vec![[0.0; 3]; bodies];
    let mut n = vec![0.0; bodies];
    for (t, tri) in tris.iter().enumerate() {
        let b = body[t] as usize;
        for &v in tri {
            sum[b] = add(sum[b], points[v as usize]);
        }
        n[b] += 3.0;
    }
    let mut volume = vec![0.0; bodies];
    for (t, tri) in tris.iter().enumerate() {
        let b = body[t] as usize;
        let [p, q, r] = tri.map(|v| sub(points[v as usize], scale(sum[b], 1.0 / n[b])));
        volume[b] += dot(p, exact::cross(q, r));
    }
    volume
}

/// The corners of a triangle once its points moved.
fn after(tri: &[u32; 3], points: &[P3], moved: &[Move]) -> [P3; 3] {
    tri.map(|v| moved[v as usize].map_or(points[v as usize], |(x, _)| x))
}

/// Keeps the points where they are round every triangle that would turn by more than 60 degrees or
/// fold over. Such a fold comes loose as a speck when a repair takes the outer surface. A fold that
/// lies under the larger body's surface as a whole, such as the rim of a post's side, is harmless:
/// the repair takes it away with the rest of what is inside.
fn hold_folds(
    tris: &[[u32; 3]],
    points: &[P3],
    normals: &[P3],
    body: &[u32],
    tree: &bvh::Bvh,
    limit: f64,
    moved: &mut [Move],
) {
    // Whether a point is under the surface of `into`, by the nearest of it within two limits.
    let under = |p: P3, into: u32| {
        let query = [p.map(|x| x - 2.0 * limit), p.map(|x| x + 2.0 * limit)];
        let mut best: Option<(f64, f64)> = None;
        tree.query(&query, |t| {
            if body[t as usize] != into {
                return;
            }
            let [a, b, c] = tris[t as usize].map(|w| points[w as usize]);
            let away = sub(p, closest_on_triangle(p, a, b, c));
            let d = exact::length(away);
            if best.is_none_or(|(e, _)| d < e) {
                best = Some((d, dot(away, normals[t as usize])));
            }
        });
        best.is_some_and(|(_, side)| side < 0.0)
    };
    let buried = |tri: &[u32; 3], moved: &[Move]| {
        let Some(into) = tri.iter().find_map(|&v| moved[v as usize].map(|(_, b)| b)) else {
            return false;
        };
        tri.iter().all(|&v| match moved[v as usize] {
            Some((x, b)) => b == into && under(x, into),
            None => under(points[v as usize], into),
        })
    };
    let mut left: Vec<u32> = (0..tris.len() as u32)
        .filter(|&t| {
            tris[t as usize]
                .iter()
                .any(|&v| moved[v as usize].is_some())
        })
        .collect();
    loop {
        let folded: Vec<u32> = (left.par_iter().copied())
            .filter(|&t| {
                let tri = &tris[t as usize];
                let (was, is) = (normals[t as usize], normal(&after(tri, points, moved)));
                tri.iter().any(|&v| moved[v as usize].is_some())
                    && dot(was, is) < 0.5 * exact::length(was) * exact::length(is)
                    && !buried(tri, moved)
            })
            .collect();
        if folded.is_empty() {
            return;
        }
        for t in folded {
            for v in tris[t as usize] {
                moved[v as usize] = None;
            }
        }
        left.retain(|&t| {
            tris[t as usize]
                .iter()
                .any(|&v| moved[v as usize].is_some())
        });
    }
}

/// Keeps the points where they are round a crossing that holds two bodies together, when the moves
/// would leave the two without any. A body that sinks into the other one stays held by that.
fn hold_contacts(
    tris: &[[u32; 3]],
    points: &[P3],
    body: &[u32],
    tree: &bvh::Bvh,
    moved: &mut [Move],
    control: &mut Control,
) -> RepairResult<()> {
    let mut near: Vec<(u32, u32)> = Vec::new();
    let mut into: HashSet<(u32, u32)> = HashSet::new();
    for (t, tri) in tris.iter().enumerate() {
        for &v in tri {
            if let Some((_, b)) = moved[v as usize] {
                into.insert(pair(body[t], b));
            }
        }
    }
    let crossing: Vec<Vec<(u32, u32)>> = (0..tris.len() as u32)
        .into_par_iter()
        .filter(|&t| {
            tris[t as usize]
                .iter()
                .any(|&v| moved[v as usize].is_some())
        })
        .map(|t| {
            let a = tris[t as usize].map(|v| points[v as usize]);
            let mut found = Vec::new();
            tree.query(&bvh::boxes_of(points, &[tris[t as usize]])[0], |u| {
                let apart = body[t as usize] != body[u as usize];
                if apart
                    && !into.contains(&pair(body[t as usize], body[u as usize]))
                    && tritri::intersect(&a, &tris[u as usize].map(|v| points[v as usize]))
                {
                    found.push((t, u));
                }
            });
            found
        })
        .collect();
    near.extend(crossing.into_iter().flatten());
    control.check()?;
    loop {
        // Only crossings there were before count: a pair of bodies that keeps one of them is held.
        let held: HashSet<(u32, u32)> = (near.par_iter())
            .filter(|&&(t, u)| {
                tritri::intersect(
                    &after(&tris[t as usize], points, moved),
                    &after(&tris[u as usize], points, moved),
                )
            })
            .map(|&(t, u)| pair(body[t as usize], body[u as usize]))
            .collect();
        let mut back = 0;
        for &(t, u) in &near {
            if held.contains(&pair(body[t as usize], body[u as usize])) {
                continue;
            }
            for v in tris[t as usize].into_iter().chain(tris[u as usize]) {
                back += usize::from(moved[v as usize].take().is_some());
            }
        }
        if back == 0 {
            return Ok(());
        }
        control.check()?;
    }
}

fn pair(a: u32, b: u32) -> (u32, u32) {
    (a.min(b), a.max(b))
}
