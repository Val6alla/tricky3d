//! Repair › Bridge a gap: joins two open edges the user picked with a strip of two triangles, or
//! with one triangle when the edges meet at a corner. The window lights the open edges up and
//! sends the two that were clicked (src/repair/bridge.ts).

use crate::{msg, text};
use rayon::prelude::*;

use super::edit::triangles;
use super::exact::{P3, cross, dot, normal, sub, vertex};
use super::open_edges::{OpenSide, appended, open_sides};
use super::topology::Edges;
use super::{Control, Outcome, RepairError, RepairResult};
use crate::mesh::Mesh;

/// The two open edges to join, each by its two vertices, in either order.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct BridgePick {
    pub first: [u32; 2],
    pub second: [u32; 2],
}

const SAME_EDGE: &str = msg!("That is the same edge twice. Pick two different open edges.");
const AGAINST: &str = msg!(
    "The two edges run the same way, so a strip between them would be twisted. Pick two edges that face each other. If these do, one side is turned round: run Fix flipped triangles first."
);
const THERE: &str = msg!("There is a triangle between these two edges already.");
const NO_WIDTH: &str = msg!(
    "The two edges touch or lie on one line, so a triangle between them would have no area. Stitch triangles joins edges that touch."
);
const ON_SURFACE: &str = msg!(
    "The strip would lie on the surface that is there already: there is no gap between these edges."
);
const THIRD: &str =
    msg!("The strip would run along an edge that has two triangles already, and give it a third.");

/// Joins the picked edges. The strip is added only when the edges face each other across a gap;
/// otherwise nothing changes and the message says why. Fails when a picked edge is not open.
pub fn run(mesh: &Mesh, pick: &BridgePick, control: &mut Control) -> RepairResult<Outcome> {
    control.check()?;
    let edges = Edges::new(mesh);
    control.progress(0.5);
    control.check()?;
    let sides = open_sides(mesh, &edges, &[]);
    drop(edges);
    let side = |[u, v]: [u32; 2]| {
        sides
            .iter()
            .copied()
            .find(|s| (s.a, s.b) == (u, v) || (s.a, s.b) == (v, u))
            .ok_or_else(|| {
                RepairError::Failed(text!(
                    "One of the two edges is not open any more. Pick again."
                ))
            })
    };
    let (e, f) = (side(pick.first)?, side(pick.second)?);
    control.progress(0.8);
    control.check()?;
    match strip(mesh, e, f) {
        Err(why) => Ok(Outcome::unchanged(mesh, why)),
        Ok(added) => {
            let mut out = mesh.clone();
            out.indices.extend(added.iter().flatten());
            control.progress(1.0);
            let message = text!(
                "Joined the two edges with {triangles}.",
                triangles = triangles(added.len())
            );
            Ok(appended(mesh, out, message))
        }
    }
}

/// The triangles between two open sides, or why there are none. Each runs against the open side
/// it covers, so that edge gets its second triangle and both face the same way.
fn strip(mesh: &Mesh, e: OpenSide, f: OpenSide) -> Result<Vec<[u32; 3]>, &'static str> {
    if e == f {
        return Err(SAME_EDGE);
    }
    let at = |v: u32| vertex(mesh, v);
    // Edges that meet at a corner need one triangle; there one edge must go on where the other
    // ends, whatever the angle.
    let added = if e.b == f.a {
        vec![[e.b, e.a, f.b]]
    } else if e.a == f.b {
        vec![[e.b, e.a, f.a]]
    } else if e.a == f.a || e.b == f.b || dot(sub(at(e.b), at(e.a)), sub(at(f.b), at(f.a))) >= 0.0 {
        return Err(AGAINST);
    } else {
        vec![[e.b, e.a, f.b], [e.b, f.b, f.a]]
    };
    let flat = |t: &[u32; 3]| {
        let n = normal(at(t[0]), at(t[1]), at(t[2]));
        dot(n, n) == 0.0
    };
    if added.iter().any(flat) {
        return Err(NO_WIDTH);
    }
    let mut corners = vec![e.a, e.b, f.a, f.b];
    corners.sort_unstable();
    corners.dedup();
    // The triangles along the strip: those with two of its corners or more.
    let beside: Vec<[u32; 3]> = mesh
        .indices
        .as_chunks::<3>()
        .0
        .par_iter()
        .copied()
        .filter(|t| t.iter().filter(|v| corners.contains(v)).count() >= 2)
        .collect();
    if beside
        .iter()
        .any(|t| added.iter().any(|n| n.iter().all(|v| t.contains(v))))
    {
        return Err(THERE);
    }
    let middle: P3 =
        [0, 1, 2].map(|k| corners.iter().map(|&v| at(v)[k]).sum::<f64>() / corners.len() as f64);
    if (0..mesh.triangle_count() as u32)
        .into_par_iter()
        .any(|t| on_triangle(mesh, t, middle))
    {
        return Err(ON_SURFACE);
    }
    // No edge may end up with three triangles: the picked ones have one, the others are counted.
    let crowded = |u: u32, v: u32| {
        let has = |t: &&[u32; 3]| t.contains(&u) && t.contains(&v);
        beside.iter().filter(has).count() + added.iter().filter(has).count() > 2
    };
    if added
        .iter()
        .any(|&[a, b, c]| crowded(a, b) || crowded(b, c) || crowded(c, a))
    {
        return Err(THIRD);
    }
    Ok(added)
}

/// Whether `p` lies on mesh triangle `t`, within the window's tolerances: inside its box grown by
/// 1e-4 mm, at most 1e-4 mm from its plane, and inside its edges by barycentric coordinates
/// down to −1e-6. A triangle without area holds no point.
fn on_triangle(mesh: &Mesh, t: u32, p: P3) -> bool {
    let i = t as usize * 3;
    let [a, b, c] = [0, 1, 2].map(|k| vertex(mesh, mesh.indices[i + k]));
    for k in 0..3 {
        let lo = a[k].min(b[k]).min(c[k]);
        let hi = a[k].max(b[k]).max(c[k]);
        if p[k] < lo - 1e-4 || p[k] > hi + 1e-4 {
            return false;
        }
    }
    let ab = sub(b, a);
    let ac = sub(c, a);
    let n = cross(ab, ac);
    let nn = dot(n, n);
    if nn == 0.0 {
        return false;
    }
    let ap = sub(p, a);
    if (dot(ap, n) * dot(ap, n)) / nn > 1e-8 {
        return false;
    }
    let d00 = dot(ab, ab);
    let d01 = dot(ab, ac);
    let d11 = dot(ac, ac);
    let d20 = dot(ap, ab);
    let d21 = dot(ap, ac);
    let denom = d00 * d11 - d01 * d01;
    if denom == 0.0 {
        return false;
    }
    let v = (d11 * d20 - d01 * d21) / denom;
    let w = (d00 * d21 - d01 * d20) / denom;
    let u = 1.0 - v - w;
    u >= -1e-6 && v >= -1e-6 && w >= -1e-6
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::AtomicBool;

    use super::*;
    use crate::mesh::{make_box, stats};
    use crate::repair::topology::is_consistent;
    use crate::repair::{NEW, Origin, silent};

    fn mesh(points: &[[f32; 3]], triangles: &[[u32; 3]]) -> Mesh {
        Mesh {
            positions: points.concat(),
            indices: triangles.concat(),
        }
    }

    fn bridged(m: &Mesh, first: [u32; 2], second: [u32; 2]) -> Outcome {
        silent(|c| run(m, &BridgePick { first, second }, c)).unwrap()
    }

    /// Nothing changed, and the message says `why`.
    fn refused(m: &Mesh, first: [u32; 2], second: [u32; 2], why: &str) {
        let out = bridged(m, first, second);
        assert_eq!((out.changed, out.message.as_str()), (false, why));
        assert_eq!(&out.mesh, m);
    }

    /// Every edge has at most two triangles, and those with two run opposite ways along it.
    fn assert_sound(m: &Mesh) {
        let edges = Edges::new(m);
        for e in 0..edges.len() as u32 {
            let n = edges.degree(e);
            assert!(
                n == 1 || (n == 2 && is_consistent(m, &edges, e)),
                "edge {e}"
            );
        }
    }

    /// Two 10 × 10 mm plates in the XY plane, 2 mm apart along x: vertices 0–3 and 4–7, each
    /// anticlockwise from its lower left corner. The gap is between edges 1–2 and 4–7.
    fn plates() -> Mesh {
        let plate = |x: f32| {
            [
                [x, 0.0, 0.0],
                [x + 10.0, 0.0, 0.0],
                [x + 10.0, 10.0, 0.0],
                [x, 10.0, 0.0],
            ]
        };
        mesh(
            &[plate(0.0), plate(12.0)].concat(),
            &[[0, 1, 2], [0, 2, 3], [4, 5, 6], [4, 6, 7]],
        )
    }

    #[test]
    fn two_plates_are_joined_across_their_gap() {
        let m = plates();
        // Either edge first, and either end of an edge first: the same strip.
        for (first, second) in [([1, 2], [4, 7]), ([2, 1], [7, 4]), ([4, 7], [1, 2])] {
            let out = bridged(&m, first, second);
            assert!(out.changed);
            assert_eq!(out.message, "Joined the two edges with 2 triangles.");
            assert_eq!(out.origin, Origin::Map(vec![0, 1, 2, 3, NEW, NEW]));
            assert_eq!(
                out.mesh.positions, m.positions,
                "the plates stay where they are"
            );
            assert_sound(&out.mesh);
            let s = stats(&out.mesh);
            assert_eq!((s.open_edges, s.area), (8, 220.0));
            // Both new triangles face up, as the plates do.
            for t in out.mesh.indices.as_chunks::<3>().0 {
                let [a, b, c] = t.map(|v| vertex(&out.mesh, v));
                assert!(normal(a, b, c)[2] > 0.0);
            }
        }
    }

    #[test]
    fn a_strip_round_a_sharp_fold_still_runs_with_both_plates() {
        // The second plate comes back under the first: the strip turns by more than a right angle.
        let mut m = plates();
        for v in 4..8 {
            let x = m.positions[v * 3];
            m.positions[v * 3] = 21.0 - x;
            m.positions[v * 3 + 2] = -1.0;
        }
        let out = bridged(&m, [1, 2], [4, 7]);
        assert!(out.changed, "{}", out.message);
        assert_sound(&out.mesh);
    }

    #[test]
    fn a_slit_in_a_cylinder_wall_closes_strip_by_strip() {
        // 24 columns round, 5 rings up, one column of quads left out.
        const ROUND: u32 = 24;
        const UP: u32 = 4;
        let mut m = Mesh::default();
        for j in 0..=UP {
            for i in 0..ROUND {
                let a = i as f32 / ROUND as f32 * std::f32::consts::TAU;
                m.positions
                    .extend([10.0 * a.cos(), 10.0 * a.sin(), 5.0 * j as f32]);
            }
        }
        for j in 0..UP {
            for i in 1..ROUND {
                let (a, b) = (j * ROUND + i, j * ROUND + (i + 1) % ROUND);
                m.indices.extend([a, b, b + ROUND, a, b + ROUND, a + ROUND]);
            }
        }
        for j in 0..UP {
            let (a, b) = (j * ROUND, j * ROUND + 1);
            let out = bridged(&m, [a, a + ROUND], [b, b + ROUND]);
            assert!(out.changed, "{j}: {}", out.message);
            m = out.mesh;
            assert_sound(&m);
        }
        // Only the two rims are open, and the wall is whole.
        let s = stats(&m);
        assert_eq!((s.triangles, s.open_edges), (2 * 24 * 4, 48));
        let chord = 2.0 * 10.0 * (std::f64::consts::PI / 24.0).sin();
        assert!((s.area - 24.0 * chord * 20.0).abs() < 1e-3, "{}", s.area);
    }

    #[test]
    fn edges_that_meet_at_a_corner_get_one_triangle() {
        // A cube without one triangle: any two of the hole's three edges fill it.
        let cube = make_box([0.0; 3], [20.0; 3]);
        let mut m = cube.clone();
        let [a, b, c] = [0, 1, 2].map(|k| cube.indices[k]);
        m.indices.drain(..3);
        for (first, second) in [([a, b], [b, c]), ([a, b], [c, a]), ([c, b], [a, c])] {
            let out = bridged(&m, first, second);
            assert_eq!(out.message, "Joined the two edges with 1 triangle.");
            assert_sound(&out.mesh);
            let s = stats(&out.mesh);
            assert_eq!((s.open_edges, s.volume), (0, 8000.0));
        }
    }

    #[test]
    fn it_says_why_two_edges_cannot_be_joined() {
        let m = plates();
        refused(&m, [1, 2], [1, 2], SAME_EDGE);
        refused(&m, [1, 2], [2, 1], SAME_EDGE);
        // Two edges on one side of the gap run the same way: 1–2 up, 5–6 up.
        refused(&m, [1, 2], [5, 6], AGAINST);
        // The second plate turned over.
        let mut turned = m.clone();
        turned.indices.truncate(6);
        turned.indices.extend([4, 6, 5, 4, 7, 6]);
        refused(&turned, [1, 2], [4, 7], AGAINST);
        // Two edges of one triangle.
        refused(&m, [0, 1], [1, 2], THERE);
        // The two sides of one plate, over the plate itself.
        refused(&m, [0, 3], [1, 2], THERE);
        // The far sides of two plates that are joined: over the strip.
        let joined = bridged(&m, [1, 2], [4, 7]).mesh;
        refused(&joined, [0, 3], [5, 6], ON_SURFACE);
        // Edges on one line, and edges that touch without being joined.
        refused(&joined, [0, 1], [1, 4], NO_WIDTH);
        let mut touching = m.clone();
        for v in 4..8 {
            touching.positions[v * 3] -= 2.0;
        }
        refused(&touching, [1, 2], [4, 7], NO_WIDTH);
    }

    #[test]
    fn no_edge_gets_a_third_triangle() {
        // Two fins stand up from the edge 0–1, which has two triangles; joining their sides at 0
        // and 1 would need that edge once more.
        let m = mesh(
            &[
                [0.0, 0.0, 0.0],
                [10.0, 0.0, 0.0],
                [5.0, 5.0, 0.0],
                [5.0, -5.0, 0.0],
                [0.0, 0.0, 10.0],
                [10.0, 0.0, 10.0],
                [-5.0, 0.0, 5.0],
                [15.0, 0.0, 5.0],
            ],
            &[[0, 1, 2], [1, 0, 3], [0, 4, 6], [5, 1, 7]],
        );
        refused(&m, [0, 4], [5, 1], THIRD);
    }

    #[test]
    fn an_edge_that_is_not_open_is_an_error_and_cancel_stops_it() {
        let m = plates();
        for second in [[0, 2], [1, 4], [0, 99]] {
            let pick = BridgePick {
                first: [1, 2],
                second,
            };
            assert!(matches!(
                silent(|c| run(&m, &pick, c)),
                Err(RepairError::Failed(_))
            ));
        }
        let pick = BridgePick {
            first: [1, 2],
            second: [4, 7],
        };
        let cancel = AtomicBool::new(true);
        assert_eq!(
            run(&m, &pick, &mut Control::new(&cancel, |_| {})),
            Err(RepairError::Cancelled)
        );
    }
}
