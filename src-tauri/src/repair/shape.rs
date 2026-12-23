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
//! Zero-thickness plates, filled cavities and filled air pockets all count as lost surface: air
//! touched them.

use std::sync::atomic::Ordering;

use serde::Serialize;

use super::arrangement::par_chunks;
use super::bvh::{self, Aabb, Bvh};
use super::exact::{self, P3, add, dot, scale, sub};
use super::levelset::segment_hit;
use super::topology::Edges;
use super::{Control, RepairResult, doubles, flipped};
use crate::analysis::compare::closest_on_triangle;
use crate::mesh::{self, Mesh, fmt_count};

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

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Shape {
    /// mm² of each kind.
    pub lost: f64,
    pub new: f64,
    pub filled: f64,
    pub torn: f64,
    /// Before and after: mm³, mm² and shells. Before, overlapping pieces count one by one.
    pub volume: [f64; 2],
    pub area: [f64; 2],
    pub shells: [u64; 2],
    /// What the damage does not explain first, the largest first; at most `MOST_PLACES`.
    pub places: Vec<Place>,
    pub place_count: usize,
    /// More changed than the damage explains.
    pub alarming: bool,
    /// One or two sentences for the repair panel.
    pub summary: Vec<String>,
    /// Per triangle of the result: 0 as it was, 1 new, 2 over a hole, 3 beside lost surface.
    #[serde(skip)]
    pub codes: Vec<u32>,
}

/// Compares `after`, a repair's result, with the part `before` it.
pub fn check(before: &Mesh, after: &Mesh, control: &mut Control) -> RepairResult<Shape> {
    control.check()?;
    let single = doubles::remove_doubles(before).0;
    let part = Surface::new(flipped::orient(&single, &mut control.sub(0.0, 0.05))?.0);
    control.check()?;
    let result = Surface::new(after.clone());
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
        codes[g.triangle as usize] = if g.kind == Kind::New { 1 } else { 2 };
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
        if let Some(c) = codes.get_mut(l.nearest as usize)
            && *c == 0
        {
            *c = 3;
        }
    }

    let mut places = places_of(after, &gains);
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
    let (was, is) = (mesh::stats(&part.mesh), mesh::stats(after));
    let (lost, new) = (total(Kind::Lost), total(Kind::New));
    let mut shape = Shape {
        lost,
        new,
        filled: total(Kind::Filled),
        torn: total(Kind::Torn),
        volume: [was.volume, is.volume],
        area: [was.area, is.area],
        shells: [was.shells, is.shells],
        alarming: lost > MOST_SHARE * was.area
            || new > MOST_SHARE * is.area
            || places
                .iter()
                .any(|p| p.kind.unexplained() && p.area > MOST_PLACE),
        place_count: places.len(),
        summary: Vec::new(),
        places,
        codes,
    };
    shape.places.truncate(MOST_PLACES);
    shape.summary = summary(&shape);
    control.check()?;
    control.progress(1.0);
    Ok(shape)
}

fn summary(s: &Shape) -> Vec<String> {
    let part = |x: f64, whole: f64, what: &str| {
        let share = 100.0 * x / whole.max(f64::MIN_POSITIVE);
        (x >= 0.005).then(|| format!("{x:.2} mm² {what} ({share:.2}%)"))
    };
    let parts: Vec<String> = [
        part(s.lost, s.area[0], "of the outer surface lost"),
        part(s.new, s.area[1], "of surface added"),
        part(s.filled, s.area[1], "added over holes"),
        part(s.torn, s.area[0], "of loose ends gone round holes"),
    ]
    .into_iter()
    .flatten()
    .collect();
    let first = if parts.is_empty() {
        format!("The shape was kept: nothing moved more than {TOLERANCE} mm.")
    } else if s.alarming {
        format!(
            "More changed than the damage explains: {}.",
            parts.join(", ")
        )
    } else {
        format!("The shape was kept, apart from {}.", parts.join(", "))
    };
    let counted = if s.shells[0] > 1 {
        " counting each piece"
    } else {
        ""
    };
    vec![
        first,
        format!(
            "Volume {:.2} mm³ (before{counted}: {:.2}), area {:.2} mm² (before: {:.2}), shells {} \
             (before: {}).",
            s.volume[1],
            s.volume[0],
            s.area[1],
            s.area[0],
            fmt_count(s.shells[1]),
            fmt_count(s.shells[0]),
        ),
    ]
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
        let Some([lo, hi]) = self.tree.bounds() else {
            return true;
        };
        // What the short way from front to back crosses is what the two winding numbers differ by.
        let step = self.crossings(front, sub(back, front));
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
                return count == 0 || count == step;
            }
        }
        true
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
