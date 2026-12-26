//! Level of detail: a copy of a part with fewer triangles, only to draw it with. Any mesh will do, open or damaged:
//! edges collapse cheapest first (src/ops/collapse.rs), and where that cannot reach the count wanted (open or crossed
//! surfaces), or the part is too big for it to be quick, points close together are merged on a grid.

use rayon::prelude::*;

use super::collapse::{self, Plan, Quadric, Rounds, Rules, Scratch, Work, rounded, shape_fits};
use crate::mesh::Mesh;
use crate::repair::exact::{self, P3, add, scale, sub};
use crate::repair::{Control, RepairResult};

/// Collapsing goes through the triangles many times; a part over this many is merged on a grid down to it first.
const COLLAPSED: usize = 1_500_000;

/// The copy, and the triangle of the part each of its triangles comes from (for its colour).
pub struct Light {
    pub mesh: Mesh,
    pub origin: Vec<u32>,
}

/// A copy of `mesh` with at most `target` triangles.
pub fn lighten(mesh: &Mesh, target: usize, control: &mut Control) -> RepairResult<Light> {
    let n = mesh.triangle_count();
    let mut light = Light {
        mesh: mesh.clone(),
        origin: (0..n as u32).collect(),
    };
    if n <= target {
        return Ok(light);
    }
    if n > COLLAPSED.max(target) {
        light = merged(&light, COLLAPSED.max(target), &mut control.sub(0.0, 0.3))?;
    }
    if light.mesh.triangle_count() > target {
        light = collapsed(&light, target, &mut control.sub(0.3, 0.9))?;
    }
    if light.mesh.triangle_count() > target {
        light = merged(&light, target, &mut control.sub(0.9, 1.0))?;
    }
    control.progress(1.0);
    Ok(light)
}

// ---------------------------------------------------------------------------------------------
// Collapsing

/// Cheapest first, wherever the surface stays one: the picture is all that counts, so no distance is held.
struct Look {
    /// Vertices on an edge without exactly two triangles.
    rim: Vec<bool>,
}

/// A long edge costs a little even in a flat place, so flat places are thinned evenly.
const EVEN: f64 = 1e-6;

impl Look {
    fn best(&self, work: &Work, q: &[Quadric], u: u32, v: u32) -> (P3, f64) {
        let both = q[u as usize].plus(&q[v as usize]);
        let (pu, pv) = (work.pos[u as usize], work.pos[v as usize]);
        let mid = scale(add(pu, pv), 0.5);
        let length = exact::length(sub(pu, pv));
        let best = both.optimum(mid).0;
        let x = if exact::length(sub(best, mid)) <= length {
            best
        } else {
            mid
        };
        [x, pu, pv]
            .map(|x| (x, both.cost(x) + EVEN * length * length))
            .into_iter()
            .min_by(|a, b| a.1.total_cmp(&b.1))
            .unwrap_or((mid, 0.0))
    }
}

impl Rules for Look {
    fn price(&self, work: &Work, q: &[Quadric], u: u32, v: u32) -> Option<f64> {
        (!self.rim[u as usize] && !self.rim[v as usize]).then(|| self.best(work, q, u, v).1)
    }

    fn plan(&self, work: &Work, q: &[Quadric], u: u32, v: u32, k: &mut Scratch) -> Option<Plan> {
        if !collapse::linked(work, u, v, k) {
            return None;
        }
        let x = rounded(self.best(work, q, u, v).0);
        shape_fits(work, u, v, x, k).then_some(Plan { u, v, x })
    }
}

fn collapsed(from: &Light, target: usize, control: &mut Control) -> RepairResult<Light> {
    let mut rules = Look {
        rim: crate::modify::on_open_edges(&from.mesh),
    };
    control.check()?;
    let mut work = Work::new(&from.mesh, f64::INFINITY);
    work.relaxed = true;
    let mut q = collapse::plane_quadrics(&work);
    let how = Rounds {
        ordered: true,
        half: true,
        target,
    };
    collapse::collapse_rounds(&mut work, &mut q, &mut rules, how, control)?;
    Ok(Light {
        origin: work
            .survivors()
            .iter()
            .map(|&t| from.origin[t as usize])
            .collect(),
        mesh: work.finish(),
    })
}

// ---------------------------------------------------------------------------------------------
// Merging on a grid

/// Cells along the longest side: 2^20 at most, so a cell fits in 63 bits.
const MOST_CELLS: f64 = 1_048_576.0;
/// Steps of the search for the finest grid that gives few enough triangles.
const STEPS: usize = 12;

struct Grid {
    lo: P3,
    cell: f64,
}

impl Grid {
    fn of(&self, p: &[f32]) -> u64 {
        [0, 1, 2]
            .map(|k| ((f64::from(p[k]) - self.lo[k]) / self.cell).max(0.0) as u64)
            .iter()
            .fold(0, |key, &c| (key << 21) | c.min((1 << 21) - 1))
    }
}

/// All points of a cell become one: the best place for the planes round them, kept inside the cell.
fn merged(from: &Light, target: usize, control: &mut Control) -> RepairResult<Light> {
    let mesh = &from.mesh;
    let points = mesh.positions.as_chunks::<3>().0;
    let tris = mesh.indices.as_chunks::<3>().0;
    let empty = Light {
        mesh: Mesh::default(),
        origin: Vec::new(),
    };
    let Some([lo, hi]) = crate::mesh::bounds(mesh) else {
        return Ok(empty);
    };
    let lo = lo.map(f64::from);
    let side = (0..3).map(|k| f64::from(hi[k]) - lo[k]).fold(0.0, f64::max);
    if side <= 0.0 {
        return Ok(empty);
    }
    let cells_of = |n: f64| -> Vec<u64> {
        let grid = Grid { lo, cell: side / n };
        points.par_iter().map(|p| grid.of(p)).collect()
    };
    let left = |cells: &[u64]| {
        let apart = |t: &&[u32; 3]| {
            let [a, b, c] = t.map(|v| cells[v as usize]);
            a != b && b != c && c != a
        };
        tris.par_iter().filter(apart).count()
    };
    // The finest grid found that leaves few enough triangles; one cell leaves none.
    let (mut coarse, mut fine) = (1.0f64, MOST_CELLS);
    let mut cells = vec![0; points.len()];
    for step in 0..STEPS {
        control.check()?;
        control.progress(step as f64 / STEPS as f64);
        let n = (coarse * fine).sqrt();
        let tried = cells_of(n);
        let count = left(&tried);
        if count > target {
            fine = n;
            continue;
        }
        coarse = n;
        cells = tried;
        if count as f64 > 0.9 * target as f64 {
            break;
        }
    }
    let grid = Grid {
        lo,
        cell: side / coarse,
    };
    let mut order: Vec<(u64, u32)> = cells
        .par_iter()
        .copied()
        .zip(0..points.len() as u32)
        .collect();
    order.par_sort_unstable();
    control.check()?;
    let groups: Vec<&[(u64, u32)]> = order.chunk_by(|a, b| a.0 == b.0).collect();
    let mut home = vec![0u32; points.len()];
    for (g, group) in groups.iter().enumerate() {
        for &(_, v) in *group {
            home[v as usize] = g as u32;
        }
    }
    let mut planes = vec![Quadric::default(); groups.len()];
    for t in tris {
        let c = t.map(|v| points[v as usize].map(f64::from));
        let n = collapse::normal(&c);
        let area = exact::length(n) / 2.0;
        if area > 0.0 {
            let q = Quadric::plane(scale(n, 0.5 / area), c[0], area);
            for v in t {
                let p = &mut planes[home[*v as usize] as usize];
                *p = p.plus(&q);
            }
        }
    }
    control.check()?;
    let positions: Vec<f32> = groups
        .par_iter()
        .zip(&planes)
        .flat_map_iter(|(group, q)| {
            let sum = group.iter().fold([0.0; 3], |s, &(_, v)| {
                add(s, points[v as usize].map(f64::from))
            });
            let mean = scale(sum, 1.0 / group.len() as f64);
            let best = q.optimum(mean).0;
            let near = (0..3).all(|k| (best[k] - mean[k]).abs() <= grid.cell);
            (if near { best } else { mean }).map(|x| x as f32)
        })
        .collect();
    let mut indices = Vec::new();
    let mut origin = Vec::new();
    for (t, tri) in tris.iter().enumerate() {
        let [a, b, c] = tri.map(|v| home[v as usize]);
        if a != b && b != c && c != a {
            indices.extend([a, b, c]);
            origin.push(from.origin[t]);
        }
    }
    Ok(Light {
        mesh: super::compact(&positions, indices),
        origin,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::mesh::{bounds, make_box, stats};
    use crate::repair::silent;

    /// A ball of radius 50 with 2 · segments · (rings - 1) triangles, wavy so no place is flat.
    fn ball(segments: u32, rings: u32) -> Mesh {
        let mut positions = vec![0.0, 0.0, 50.0];
        for r in 1..rings {
            let a = std::f64::consts::PI * f64::from(r) / f64::from(rings);
            for s in 0..segments {
                let b = std::f64::consts::TAU * f64::from(s) / f64::from(segments);
                let radius = 50.0 + (9.0 * a).sin() * (7.0 * b).cos();
                positions.extend(
                    [a.sin() * b.cos(), a.sin() * b.sin(), a.cos()].map(|x| (radius * x) as f32),
                );
            }
        }
        positions.extend([0.0, 0.0, -50.0]);
        let last = (positions.len() / 3 - 1) as u32;
        let at = |r: u32, s: u32| 1 + (r - 1) * segments + s % segments;
        let mut indices = Vec::new();
        for s in 0..segments {
            indices.extend([0, at(1, s), at(1, s + 1)]);
            for r in 1..rings - 1 {
                indices.extend([
                    at(r, s),
                    at(r + 1, s),
                    at(r + 1, s + 1),
                    at(r, s),
                    at(r + 1, s + 1),
                    at(r, s + 1),
                ]);
            }
            indices.extend([last, at(rings - 1, s + 1), at(rings - 1, s)]);
        }
        Mesh { positions, indices }
    }

    /// The furthest a corner of a light triangle lies from the triangle it says it comes from.
    fn furthest(mesh: &Mesh, light: &Light) -> f64 {
        light
            .origin
            .iter()
            .enumerate()
            .map(|(t, &o)| {
                let middle = |m: &Mesh, t: u32| collapse::centre(&exact::corners(m, t));
                exact::length(sub(middle(&light.mesh, t as u32), middle(mesh, o)))
            })
            .fold(0.0, f64::max)
    }

    #[test]
    fn a_copy_has_the_shape_and_at_most_the_triangles_asked() {
        let part = ball(200, 101);
        let n = part.triangle_count();
        for share in [2, 4, 10] {
            let light = silent(|c| lighten(&part, n / share, c)).unwrap();
            let left = light.mesh.triangle_count();
            assert!(
                left <= n / share && left > n / share * 9 / 10,
                "{left} of {n}"
            );
            assert_eq!(light.origin.len(), left);
            let (a, b) = (stats(&part).volume, stats(&light.mesh).volume);
            assert!((a - b).abs() < 0.002 * a, "{a} {b}");
            assert!(furthest(&part, &light) < 8.0);
        }
    }

    #[test]
    fn open_and_loose_triangles_are_thinned_on_a_grid() {
        // Every triangle with corners of its own: nothing can collapse.
        let whole = ball(100, 51);
        let positions = whole
            .indices
            .iter()
            .flat_map(|&v| whole.vertex(v))
            .collect::<Vec<f32>>();
        let soup = Mesh {
            indices: (0..positions.len() as u32 / 3).collect(),
            positions,
        };
        let n = soup.triangle_count();
        let light = silent(|c| lighten(&soup, n / 10, c)).unwrap();
        let left = light.mesh.triangle_count();
        assert!(left <= n / 10 && left > n / 20, "{left} of {n}");
        assert!(furthest(&soup, &light) < 15.0);
        for (a, b) in bounds(&soup)
            .unwrap()
            .iter()
            .flatten()
            .zip(bounds(&light.mesh).unwrap().iter().flatten())
        {
            assert!((a - b).abs() < 5.0);
        }
    }

    #[test]
    fn a_part_that_is_light_enough_stays() {
        let part = make_box([0.0; 3], [10.0; 3]);
        let light = silent(|c| lighten(&part, 12, c)).unwrap();
        assert_eq!(light.mesh, part);
    }

    /// The finish line's part: 5 million triangles, 10 % of them drawn. Run by hand:
    /// cargo test --profile quick --lib five_million -- --ignored --nocapture
    #[test]
    #[ignore = "slow: 5 million triangles"]
    fn five_million_triangles() {
        let part = ball(2500, 1001);
        let n = part.triangle_count();
        let start = std::time::Instant::now();
        let light = silent(|c| lighten(&part, n / 10, c)).unwrap();
        println!(
            "{n} to {} in {:.1} s",
            light.mesh.triangle_count(),
            start.elapsed().as_secs_f64()
        );
        assert!(n >= 5_000_000 && light.mesh.triangle_count() <= n / 10);
        let (a, b) = (stats(&part).volume, stats(&light.mesh).volume);
        assert!((a - b).abs() < 0.001 * a);
    }
}
