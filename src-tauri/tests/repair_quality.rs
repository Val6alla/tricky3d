//! What a repair must never do to a part: lose a piece of it, grow one, fill a hollow, or drop
//! something without saying so. "Closed, oriented, no crossings" is not enough: a result that lost
//! a whole deck passes that. So every test here compares the repaired surface and volume with the
//! part as it was meant, on ship-like models built in code (decks, walls with windows, terraces,
//! rails), damaged the way real exports are: torn holes, doubled and flipped triangles.
//!
//! Run optimized, without the release build's link-time optimization, which takes minutes:
//! `cargo test --profile quick --test repair_quality -- --nocapture`. A debug build skips the slow
//! ones.

use std::sync::atomic::AtomicBool;
use std::time::{Duration, Instant};

use rayon::prelude::*;
use tricky3d_lib::analysis::compare::closest_on_triangle;
use tricky3d_lib::mesh::{Mesh, stats};
use tricky3d_lib::ops::concat;
use tricky3d_lib::repair::bvh::{Bvh, boxes_of};
use tricky3d_lib::repair::{self, Control, ScriptOutcome, defaults, scripts, status};

type P3 = [f64; 3];

// ---------------------------------------------------------------------------------------------
// Models

/// `breaks` with every gap cut into equal pieces no longer than `e`, and into `LEAST` at least when
/// `e` is small: thin plates and posts get narrow triangles, as they do in dense exports.
fn cuts(breaks: &[f64], e: f64) -> Vec<f64> {
    const LEAST: f64 = 6.0;
    let least = if e < 5.0 { LEAST } else { 1.0 };
    let mut out = vec![breaks[0]];
    for w in breaks.windows(2) {
        let n = ((w[1] - w[0]) / e).ceil().max(least) as usize;
        out.extend((1..=n).map(|i| w[0] + (w[1] - w[0]) * i as f64 / n as f64));
    }
    out
}

/// The closed surface of the cells of the grid `axes` that `filled` accepts (by cell centre).
fn cells(axes: [Vec<f64>; 3], filled: impl Fn(P3) -> bool) -> Mesh {
    let n = [axes[0].len(), axes[1].len(), axes[2].len()];
    let mid = |k: usize, i: usize| (axes[k][i] + axes[k][i + 1]) / 2.0;
    let full = |c: [isize; 3]| {
        (0..3).all(|k| c[k] >= 0 && (c[k] as usize) + 1 < n[k])
            && filled([0, 1, 2].map(|k| mid(k, c[k] as usize)))
    };
    let mut ids = vec![u32::MAX; n[0] * n[1] * n[2]];
    let mut mesh = Mesh {
        positions: Vec::new(),
        indices: Vec::new(),
    };
    for i in 0..n[0] as isize - 1 {
        for j in 0..n[1] as isize - 1 {
            for k in 0..n[2] as isize - 1 {
                let c = [i, j, k];
                if !full(c) {
                    continue;
                }
                for a in 0..3 {
                    for up in [false, true] {
                        let mut beside = c;
                        beside[a] += if up { 1 } else { -1 };
                        if full(beside) {
                            continue;
                        }
                        let (u, v) = ((a + 1) % 3, (a + 2) % 3);
                        let mut quad = [(0, 0), (1, 0), (1, 1), (0, 1)].map(|(p, q)| {
                            let mut g = c.map(|x| x as usize);
                            g[a] += up as usize;
                            g[u] += p;
                            g[v] += q;
                            let slot = &mut ids[(g[0] * n[1] + g[1]) * n[2] + g[2]];
                            if *slot == u32::MAX {
                                *slot = (mesh.positions.len() / 3) as u32;
                                mesh.positions
                                    .extend([0, 1, 2].map(|k| axes[k][g[k]] as f32));
                            }
                            *slot
                        });
                        if !up {
                            quad.reverse();
                        }
                        let [p, q, r, s] = quad;
                        mesh.indices.extend([p, q, r, p, r, s]);
                    }
                }
            }
        }
    }
    mesh
}

/// A closed box from its centre and size, its faces cut into squares no larger than `e`.
fn block(c: P3, s: P3, e: f64) -> Mesh {
    cells(
        [0, 1, 2].map(|k| cuts(&[c[k] - s[k] / 2.0, c[k] + s[k] / 2.0], e)),
        |_| true,
    )
}

/// A piece of a ship's superstructure as a modeller builds it, every piece a closed shell of its
/// own that runs into its neighbours: `decks` thin decks that stick out as terraces, walls with
/// window openings, terrace dividers, rails and posts. `length` mm long, 1:200-ish sizes.
fn ship(length: f64, width: f64, decks: usize, e: f64) -> Vec<Mesh> {
    let height = 3.2;
    let mut parts = Vec::new();
    for d in 0..decks {
        let (z, w, l) = (
            d as f64 * height,
            width - 1.2 * d as f64,
            length - 2.0 * d as f64,
        );
        parts.push(block([0.0, 0.0, z], [l, w + 3.0, 0.4], e));
        let windows = ((l - 4.0) / 2.4) as usize;
        let window = |i: usize| -l / 2.0 + 3.0 + i as f64 * 2.4;
        for side in [-1.0, 1.0] {
            let y = side * (w / 2.0 + 0.3);
            let mut xs = vec![-l / 2.0];
            (0..windows).for_each(|i| xs.extend([window(i) - 0.65, window(i) + 0.65]));
            xs.push(l / 2.0);
            let zm = z + height / 2.0;
            let zs = [zm - 1.75, zm - 0.8, zm + 0.8, zm + 1.75];
            parts.push(cells(
                [cuts(&xs, e), cuts(&[y - 0.3, y + 0.3], e), cuts(&zs, e)],
                |p| {
                    (p[2] - zm).abs() > 0.8 || (0..windows).all(|i| (p[0] - window(i)).abs() > 0.65)
                },
            ));
            for i in 0..=windows {
                let x = -l / 2.0 + 1.8 + i as f64 * 2.4;
                parts.push(block(
                    [x, side * (w / 2.0 + 0.75), zm],
                    [0.3, 1.6, height + 0.2],
                    e,
                ));
            }
            let y = side * (w / 2.0 + 1.4);
            for up in [0.55, 0.9, 1.25] {
                parts.push(block([0.0, y, z + up], [l, 0.2, 0.15], e));
            }
            for i in 0..(l / 0.8) as usize {
                parts.push(block(
                    [-l / 2.0 + 0.4 + i as f64 * 0.8, y, z + 0.7],
                    [0.15, 0.2, 1.4],
                    e,
                ));
            }
        }
    }
    parts
}

/// A deterministic pseudo-random generator.
struct Rng(u64);

impl Rng {
    fn next(&mut self) -> f64 {
        self.0 = self
            .0
            .wrapping_mul(6_364_136_223_846_793_005)
            .wrapping_add(1_442_695_040_888_963_407);
        (self.0 >> 11) as f64 / (1u64 << 53) as f64
    }
}

/// The part as the app gets it from an STL file: every triangle on its own, corners welded where
/// their f32 coordinates are equal, across pieces too.
fn from_stl(mesh: &Mesh) -> Mesh {
    use tricky3d_lib::formats::{ExportFormat, NamedMesh, export_file, import_file};
    let dir = tricky3d_lib::test_dir::temp_dir("repair-quality");
    let path = dir.join("ship.stl");
    export_file(
        &path,
        ExportFormat::StlBinary,
        &[NamedMesh { name: "ship", mesh }],
    )
    .unwrap();
    import_file(&path, true, &mut tricky3d_lib::progress::Progress::silent())
        .unwrap()
        .parts
        .remove(0)
        .mesh
}

/// The ship in triangles of at most `e` mm, posed.
fn dense_ship(length: f64, width: f64, decks: usize, e: f64) -> Mesh {
    posed(joined(&ship(length, width, decks, e)))
}

/// Turned off the axes, as a posed part is, so no face stays exactly level after rounding to f32.
fn posed(mut mesh: Mesh) -> Mesh {
    let (sz, cz) = 0.3f64.sin_cos();
    let (sx, cx) = 0.05f64.sin_cos();
    for p in mesh.positions.as_chunks_mut::<3>().0 {
        let [x, y, z] = p.map(f64::from);
        let (x, y) = (cz * x - sz * y, sz * x + cz * y);
        *p = [x, cx * y - sx * z, sx * y + cx * z].map(|v| v as f32);
    }
    mesh
}

#[derive(Clone, Copy)]
struct Damage {
    /// Spots where every triangle within 0.4 mm is missing.
    tears: usize,
    /// Share of triangles that are there twice, and that face the wrong way.
    doubled: f64,
    flipped: f64,
}

fn damaged(mesh: &Mesh, damage: Damage, seed: u64) -> Mesh {
    let mut rng = Rng(seed.wrapping_mul(0x9E37_79B9_7F4A_7C15) | 1);
    let points = points(mesh);
    let tris = mesh.indices.as_chunks::<3>().0;
    let centre = |t: &[u32; 3]| {
        let c = t.map(|v| points[v as usize]);
        [0, 1, 2].map(|k| (c[0][k] + c[1][k] + c[2][k]) / 3.0)
    };
    let holes: Vec<P3> = (0..damage.tears)
        .map(|_| centre(&tris[(rng.next() * tris.len() as f64) as usize]))
        .collect();
    let mut indices = Vec::with_capacity(mesh.indices.len());
    let mut again = Vec::new();
    for t in tris {
        let c = centre(t);
        let gone = holes
            .iter()
            .any(|h| (0..3).map(|k| (h[k] - c[k]).powi(2)).sum::<f64>() < 0.16);
        let (flip, double) = (rng.next() < damage.flipped, rng.next() < damage.doubled);
        let t = if flip { [t[0], t[2], t[1]] } else { *t };
        if !gone {
            indices.extend(t);
        }
        if double {
            again.extend(t);
        }
    }
    indices.extend(again);
    from_stl(&Mesh {
        positions: mesh.positions.clone(),
        indices,
    })
}

fn joined(parts: &[Mesh]) -> Mesh {
    concat(&parts.iter().collect::<Vec<_>>()).unwrap()
}

/// A UV sphere, facing out, or in for a cavity.
fn sphere(radius: f64, n: usize, inward: bool) -> Mesh {
    let mut mesh = Mesh {
        positions: vec![0.0, 0.0, radius as f32],
        indices: Vec::new(),
    };
    for i in 1..n {
        for j in 0..2 * n {
            let (t, f) = (
                std::f64::consts::PI * i as f64 / n as f64,
                std::f64::consts::PI * j as f64 / n as f64,
            );
            mesh.positions.extend(
                [t.sin() * f.cos(), t.sin() * f.sin(), t.cos()].map(|x| (x * radius) as f32),
            );
        }
    }
    mesh.positions.extend([0.0, 0.0, -radius as f32]);
    let last = (mesh.positions.len() / 3 - 1) as u32;
    let at = |i: usize, j: usize| (1 + (i - 1) * 2 * n + j % (2 * n)) as u32;
    for j in 0..2 * n {
        mesh.indices.extend([0, at(1, j), at(1, j + 1)]);
        mesh.indices.extend([last, at(n - 1, j + 1), at(n - 1, j)]);
        for i in 1..n - 1 {
            let (a, b, c, d) = (at(i, j), at(i + 1, j), at(i + 1, j + 1), at(i, j + 1));
            mesh.indices.extend([a, b, c, a, c, d]);
        }
    }
    if inward {
        mesh.indices
            .as_chunks_mut::<3>()
            .0
            .iter_mut()
            .for_each(|t| t.swap(1, 2));
    }
    mesh
}

// ---------------------------------------------------------------------------------------------
// Running and measuring

fn repair(mesh: &Mesh, script: &str) -> (ScriptOutcome, Duration) {
    let script = defaults::builtin_scripts()
        .into_iter()
        .find(|s| s.id == script)
        .unwrap();
    let actions: Vec<_> = script
        .actions
        .iter()
        .map(|s| {
            (
                scripts::parse_action(s).unwrap(),
                defaults::label_of(s.action).to_string(),
            )
        })
        .collect();
    let started = Instant::now();
    let never = AtomicBool::new(false);
    let out = repair::run_script(&actions, mesh, &[], &never, |_, _| {}, |_, _| {}, |_, _| {});
    (out.unwrap(), started.elapsed())
}

fn warnings(out: &ScriptOutcome) -> Vec<String> {
    out.reports
        .iter()
        .flat_map(|r| r.warnings.iter().map(ToString::to_string))
        .collect()
}

fn points(mesh: &Mesh) -> Vec<P3> {
    mesh.positions
        .as_chunks::<3>()
        .0
        .iter()
        .map(|p| p.map(f64::from))
        .collect()
}

/// How far `from`'s surface is from `to`'s: the farthest of `SAMPLES` points spread evenly over
/// its area (mm), and the share of its area more than 0.05 mm away (%).
fn away(from: &Mesh, to: &Mesh) -> (f64, f64) {
    const SAMPLES: usize = 60_000;
    let (p, q) = (points(from), points(to));
    let target = to.indices.as_chunks::<3>().0;
    let bvh = Bvh::new(&boxes_of(&q, target));
    let step = stats(from).area / SAMPLES as f64;
    let mut at = Vec::new();
    let mut left = 0.0;
    for t in from.indices.as_chunks::<3>().0 {
        let [a, b, c] = t.map(|v| p[v as usize]);
        let (u, v) = (
            [0, 1, 2].map(|k| b[k] - a[k]),
            [0, 1, 2].map(|k| c[k] - a[k]),
        );
        let n =
            [0, 1, 2].map(|k| u[(k + 1) % 3] * v[(k + 2) % 3] - u[(k + 2) % 3] * v[(k + 1) % 3]);
        left += n.iter().map(|x| x * x).sum::<f64>().sqrt() / 2.0;
        while left >= step {
            left -= step;
            let i = at.len() as f64 + 1.0;
            let (mut s, mut r) = ((i * 0.754_877_666).fract(), (i * 0.569_840_291).fract());
            if s + r > 1.0 {
                (s, r) = (1.0 - s, 1.0 - r);
            }
            at.push([0, 1, 2].map(|k| a[k] + s * u[k] + r * v[k]));
        }
    }
    let far: Vec<f64> = at
        .par_iter()
        .map(|&x| {
            let near = bvh.nearest(x, f64::INFINITY, |i| {
                let [a, b, c] = target[i as usize].map(|v| q[v as usize]);
                let y = closest_on_triangle(x, a, b, c);
                (0..3).map(|k| (x[k] - y[k]).powi(2)).sum()
            });
            near.map_or(f64::INFINITY, |n| n.1.sqrt())
        })
        .collect();
    let over = far.iter().filter(|&&d| d > 0.05).count() as f64;
    (
        far.iter().copied().fold(0.0, f64::max),
        100.0 * over / far.len() as f64,
    )
}

/// What is wrong with `out` as a repair of a part meant to be `meant`, as one line; None when
/// nothing is. `allowed`: how much of the meant surface may be lost and of the result's be new (more
/// than 0.05 mm from the other), and how far the volume may be off, all in %.
fn faults(out: &Mesh, meant: &Mesh, allowed: [f64; 3]) -> Option<String> {
    let never = AtomicBool::new(false);
    let s = status::analyze(out, &mut Control::new(&never, |_| {}))
        .unwrap()
        .status;
    let (lost, lost_share) = away(meant, out);
    let (grown, grown_share) = away(out, meant);
    let (is, was) = (stats(out).volume, stats(meant).volume);
    let volume = 100.0 * (is - was) / was;
    let line = format!(
        "closed {}, oriented {}; lost {lost_share:.2}% (up to {lost:.2} mm), grew {grown_share:.2}% \
         (up to {grown:.2} mm), volume {volume:+.2}%",
        s.closed, s.oriented
    );
    let fine = s.closed
        && s.oriented
        && lost_share <= allowed[0]
        && grown_share <= allowed[1]
        && volume.abs() <= allowed[2];
    (!fine).then_some(line)
}

const ALL: [&str; 3] = [
    defaults::SIMPLE_ID,
    defaults::DEFAULT_ID,
    defaults::EXTENDED_ID,
];

// ---------------------------------------------------------------------------------------------
// Tests

/// A sound hollow print: outer surface facing out, sealed cavity facing in. The Status tab calls
/// it closed and oriented, so there is nothing to repair and nothing may change.
#[test]
fn a_hollow_part_stays_hollow() {
    let part = joined(&[sphere(20.0, 48, false), sphere(18.0, 48, true)]);
    let bad: Vec<String> = ALL
        .iter()
        .filter_map(|id| {
            Some(format!(
                "{id}: {}",
                faults(&repair(&part, id).0.mesh, &part, [0.0, 0.0, 0.01])?
            ))
        })
        .collect();
    assert!(bad.is_empty(), "\n{}", bad.join("\n"));
}

/// The same hollow part with a peg running into it from outside, so Extended has crossings to
/// resolve: the peg joins, the cavity stays.
#[test]
fn a_hollow_part_with_an_overlapping_piece_stays_hollow() {
    let shell = joined(&[sphere(20.0, 48, false), sphere(18.0, 48, true)]);
    let part = joined(&[shell.clone(), block([0.0, 0.0, 22.0], [4.0, 4.0, 6.0], 1.0)]);
    let out = repair(&part, defaults::EXTENDED_ID).0.mesh;
    let (hollow, is) = (stats(&shell).volume, stats(&out).volume);
    assert!(
        is > hollow && is < hollow + 96.0 && stats(&out).shells == 2,
        "volume {is:.0} mm³ in {} shells, hollow part alone {hollow:.0} mm³",
        stats(&out).shells
    );
}

/// Zero-thickness plates standing on a solid. No printer can build them, so a script may leave them
/// or remove them, but it must not remove them without a warning.
#[test]
fn thin_sheets_never_go_without_a_warning() {
    let mut parts = vec![block([0.0; 3], [60.0, 20.0, 3.0], 5.0)];
    for i in 0..10 {
        let x = -28.0 + 6.0 * i as f32;
        parts.push(Mesh {
            positions: vec![x, -8.0, 1.0, x, 8.0, 1.0, x, 8.0, 12.0, x, -8.0, 12.0],
            indices: vec![0, 1, 2, 0, 2, 3],
        });
    }
    let part = joined(&parts);
    let bad: Vec<String> = ALL
        .iter()
        .filter_map(|id| {
            let out = repair(&part, id).0;
            let top = out
                .mesh
                .positions
                .iter()
                .skip(2)
                .step_by(3)
                .copied()
                .fold(f32::MIN, f32::max);
            (top < 11.9 && warnings(&out).is_empty())
                .then(|| format!("{id}: 10 plates gone, no warning"))
        })
        .collect();
    assert!(bad.is_empty(), "\n{}", bad.join("\n"));
}

/// Damaged ships as (seed, tears). The first eight came out badly wrong, and called repaired, when
/// this test was written (up to 5.8% of the surface invented, 3.6% lost, 4.6% of the volume gone);
/// the rest came out right and must stay so.
const SHIPS: [(u64, usize); 12] = [
    (12, 30),
    (13, 30),
    (22, 30),
    (104, 30),
    (108, 30),
    (123, 30),
    (200, 12),
    (216, 12),
    (0, 30),
    (1, 30),
    (201, 12),
    (301, 12),
];

/// `SHIPS`, or, to try repairs on ships nobody tuned them on, TRICKY3D_SEEDS new ones from
/// TRICKY3D_FIRST (default 1000) on.
fn ships() -> Vec<(u64, usize)> {
    let number = |name: &str| std::env::var(name).ok().and_then(|s| s.parse::<u64>().ok());
    match number("TRICKY3D_SEEDS") {
        None => SHIPS.to_vec(),
        Some(n) => {
            let first = number("TRICKY3D_FIRST").unwrap_or(1000);
            (first..first + n)
                .map(|s| (s, if s % 2 == 0 { 12 } else { 30 }))
                .collect()
        }
    }
}

/// Extended repair of a damaged ship: one body, shaped as the undamaged ship is, whatever the
/// damage. The undamaged ship, wrapped, is what was meant (checked against an independent boolean
/// library: within 0.002 mm).
#[test]
#[cfg_attr(debug_assertions, ignore = "minutes in a debug build")]
fn a_damaged_ship_keeps_every_deck_wall_and_window() {
    let part = dense_ship(10.0, 6.0, 2, cell(0.8));
    let meant = repair(&part, defaults::EXTENDED_ID).0.mesh;
    assert!(stats(&meant).open_edges == 0 && stats(&meant).shells == 1);
    let (mut bad, cases) = (Vec::new(), ships());
    for &(seed, tears) in &cases {
        let flipped = if seed % 2 == 0 { 0.0 } else { 0.01 };
        let damage = Damage {
            tears,
            doubled: 0.05,
            flipped,
        };
        let (out, took) = repair(&damaged(&part, damage, seed), defaults::EXTENDED_ID);
        eprintln!(
            "ship {seed}: {} triangles in {took:.1?}",
            part.triangle_count()
        );
        // Where a tear lies on an edge or takes a post's end, no repair can know what was there:
        // the ships that came out right lost up to 1.05% and grew up to 0.46%.
        if let Some(line) = faults(&out.mesh, &meant, [1.2, 0.6, 0.7]) {
            bad.push(format!(
                "ship {seed}: {line}; warnings {:?}",
                warnings(&out)
            ));
        }
    }
    assert!(
        bad.is_empty(),
        "{} of {} failed\n{}",
        bad.len(),
        cases.len(),
        bad.join("\n")
    );
}

/// Default repair does not join pieces, but every shell it leaves is closed and faces out, or a
/// warning says what is left.
#[test]
#[cfg_attr(debug_assertions, ignore = "minutes in a debug build")]
fn default_repair_closes_and_orients_a_damaged_ship_or_says_it_could_not() {
    let part = dense_ship(10.0, 6.0, 2, cell(0.8));
    let never = AtomicBool::new(false);
    let (mut bad, cases) = (Vec::new(), ships());
    for &(seed, tears) in &cases {
        let damage = Damage {
            tears,
            doubled: 0.05,
            flipped: 0.01,
        };
        let out = repair(&damaged(&part, damage, seed), defaults::DEFAULT_ID).0;
        let s = status::analyze(&out.mesh, &mut Control::new(&never, |_| {}))
            .unwrap()
            .status;
        if !(s.closed && s.oriented) && warnings(&out).is_empty() {
            bad.push(format!(
                "ship {seed}: closed {}, oriented {}, no warning",
                s.closed, s.oriented
            ));
        }
    }
    assert!(
        bad.is_empty(),
        "{} of {} failed\n{}",
        bad.len(),
        cases.len(),
        bad.join("\n")
    );
}

/// The triangle size for a ship, mm: TRICKY3D_CELL, or `default`.
fn cell(default: f64) -> f64 {
    std::env::var("TRICKY3D_CELL")
        .ok()
        .and_then(|s| s.parse().ok())
        .unwrap_or(default)
}

/// Few triangles, but long ones that dozens of dividers, posts and windows share a plane with: the
/// time must grow with the model, not with its square. Prints each length's time.
#[test]
#[cfg_attr(debug_assertions, ignore = "minutes in a debug build")]
fn long_flat_walls_wrap_in_seconds() {
    let mut times = Vec::new();
    for length in [30.0, 60.0, 120.0] {
        let part = joined(&ship(length, 30.0, 3, 1e9));
        let (out, took) = repair(&part, defaults::EXTENDED_ID);
        assert!(stats(&out.mesh).open_edges == 0);
        eprintln!(
            "{length} mm: {} triangles in {took:.2?}",
            part.triangle_count()
        );
        times.push(took.as_secs_f64());
        // Only catches a stall: CI machines are slower.
        assert!(took.as_secs_f64() < 40.0, "{length} mm took {took:.2?}");
    }
    assert!(
        times[2] < 6.0 * times[1].max(0.2),
        "{times:?}: worse than linear"
    );
}

/// The full-size case, a 220 mm ship of eight decks in millions of triangles, damaged:
/// `cargo test --profile quick --test repair_quality -- --ignored --nocapture full_size`. TRICKY3D_CELL
/// sets the triangle size in mm (default 2.5; thin plates are cut finer, which makes 4.5 million).
#[test]
#[ignore]
fn full_size_ship() {
    let e = cell(2.5);
    let part = dense_ship(220.0, 30.0, 8, e);
    let damage = Damage {
        tears: 60,
        doubled: 0.01,
        flipped: 0.01,
    };
    let input = damaged(&part, damage, 1);
    eprintln!("{} triangles", input.triangle_count());
    let (out, took) = repair(&input, defaults::EXTENDED_ID);
    for r in &out.reports {
        eprintln!(
            "  {} ({} ms): {} {:?}",
            r.label, r.millis, r.message, r.warnings
        );
    }
    let (lost, lost_share) = away(&input, &out.mesh);
    eprintln!(
        "{took:.1?}, {} triangles, {} shells; input surface more than 0.05 mm from the result: \
         {lost_share:.2}% (inner faces included), up to {lost:.2} mm",
        out.mesh.triangle_count(),
        stats(&out.mesh).shells
    );
    let text = warnings(&out).join(" ");
    assert!(!text.contains("rebuilt on a"), "{text}");
}
