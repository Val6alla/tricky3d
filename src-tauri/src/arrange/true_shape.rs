//! Packing › 2D True Shape: one layer on the platform like 2D Scanline, by the parts' real outline,
//! but on a finer grid, with more turns, and with the parts in many different orders. The best try
//! wins: the fewest parts left over, then the least of the platform's depth used.
//!
//! - The first tries are 2D Scanline's own, so the result is never worse than that.
//! - Every other try places the parts one by one, each where its far edge ends nearest to the
//!   front (or the middle of its area does: tries differ in that too), over all its turns. An order is tried on a coarse grid; the best of each round is
//!   placed again on a grid half as big. New orders are made from the best one by swapping parts,
//!   and now and then from scratch.
//! - The orders come from a seeded generator and are judged in rounds of a fixed size, so the same
//!   parts give the same tries in the same sequence. How many there is time for depends on the
//!   computer.
//! - A part is its outline seen from above, everything inside a cell it touches included, so no two
//!   parts overlap or go under each other and each can be lifted straight out. A small part may
//!   stand in the open middle of a ring.

use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use rayon::prelude::*;

use super::orient::{BoxAxes, Turn, min_box};
use super::pack::{Field, Item, Method, Random, ask_scanline, split, z_turns};
use super::{IDENTITY_ROT, Rot, V3, World, add, apply, compose, sub};
use crate::repair::{Control, RepairResult};

#[derive(Clone, Copy, Debug)]
pub struct Settings {
    pub align: bool,
    pub z_steps: u32,
    pub wall: f64,
    pub distance: f64,
    pub seconds: f64,
    pub seed: u64,
}

/// How good a packing is: parts left over, then the depth used (mm from the front).
#[derive(Clone, Copy, Debug, PartialEq, PartialOrd)]
pub struct Score {
    pub left: usize,
    pub depth: f64,
}

/// What the window may ask and hear while the search runs.
pub struct Watch<'a> {
    /// Set to end the search with the best so far.
    pub finish: &'a AtomicBool,
    /// The best score so far, each time it gets better.
    pub best: &'a dyn Fn(Score),
}

impl Watch<'_> {
    /// For a run nobody watches.
    pub fn none() -> Watch<'static> {
        static NEVER: AtomicBool = AtomicBool::new(false);
        Watch {
            finish: &NEVER,
            best: &|_| {},
        }
    }
}

/// The tries judged together. Fixed, so that a computer with more cores makes the same tries.
const ROUND: usize = 16;
/// The finer grid's cell, mm, on platforms up to half a metre.
const FINE: f64 = 0.25;
/// Never less room between parts than this, so that no two touch.
const LEAST_GAP: f64 = 0.05;

/// The parts' turns; None for a part that is left over.
type Turns = Vec<Option<Turn>>;

/// A part turned one way, on cells: the runs of cells it covers in each row, and those with the
/// distance to other parts round them.
struct Mask {
    rot: Rot,
    /// The turned part's lowest box corner, from the part's box centre.
    min: V3,
    nx: usize,
    ny: usize,
    /// The turned part's size in Y, mm.
    depth: f64,
    /// Where the middle of its area lies in Y, mm from its front.
    middle: f64,
    /// (row, first cell, last cell), from the middle rows outwards: those meet a neighbour first.
    runs: Vec<(u16, u16, u16)>,
    /// The same with `ring` cells round it, the rows and cells starting `ring` earlier.
    grown: Vec<(u16, u16, u16)>,
    ring: usize,
}

impl Mask {
    fn new(world: &World, rot: &Rot, voxel: f64, gap: f64) -> Option<Mask> {
        let pivot = super::centre(&world.bounds()?);
        let points: Vec<V3> = (world.points.iter())
            .map(|&p| apply(rot, sub(p, pivot)))
            .collect();
        let b = super::bounds(&points)?;
        let nx = ((b[1][0] - b[0][0]) / voxel).floor() as usize + 1;
        let ny = ((b[1][1] - b[0][1]) / voxel).floor() as usize + 1;
        if nx.max(ny) > 30_000 || nx * ny > 16_000_000 {
            return None;
        }
        let mut on = vec![false; nx * ny];
        let cell =
            |v: f64, o: f64, n: usize| (((v - o) / voxel).floor().max(0.0) as usize).min(n - 1);
        let mut mark = |p: V3, q: V3, r: V3| {
            let [x, y] = [0, 1].map(|k| [p[k].min(q[k]).min(r[k]), p[k].max(q[k]).max(r[k])]);
            for j in cell(y[0], b[0][1], ny)..=cell(y[1], b[0][1], ny) {
                let (i0, i1) = (cell(x[0], b[0][0], nx), cell(x[1], b[0][0], nx));
                on[j * nx + i0..=j * nx + i1].fill(true);
            }
        };
        for &t in &world.triangles {
            let [p, q, r] = t.map(|i| points[i as usize]);
            split(p, q, r, voxel, 0, &mut mark);
        }
        // Cells whose nearest points are closer than the distance: `reach[dy]` cells to each side.
        let reach: Vec<usize> = (0..)
            .map_while(|dy: usize| {
                let y = dy.saturating_sub(1) as f64 * voxel;
                (0..)
                    .take_while(|&dx: &usize| (dx.saturating_sub(1) as f64 * voxel).hypot(y) < gap)
                    .last()
            })
            .collect();
        let ring = reach.len() - 1;
        let mut runs = Vec::new();
        for (j, row) in on.chunks(nx).enumerate() {
            runs.extend(row_runs(row).map(|(a, b)| (j as u16, a as u16, b as u16)));
        }
        let mut rows: Vec<Vec<(usize, usize)>> = vec![Vec::new(); ny + 2 * ring];
        for &(j, a, b) in &runs {
            for (dy, &w) in reach.iter().enumerate() {
                let run = (a as usize + ring - w, b as usize + ring + w);
                rows[j as usize + ring + dy].push(run);
                if dy > 0 {
                    rows[j as usize + ring - dy].push(run);
                }
            }
        }
        let mut grown = Vec::new();
        for (j, row) in rows.iter_mut().enumerate() {
            row.sort_unstable();
            let mut open: Option<(usize, usize)> = None;
            for &(a, b) in row.iter() {
                match &mut open {
                    Some(o) if a <= o.1 + 1 => o.1 = o.1.max(b),
                    _ => {
                        grown.extend(open.map(|(a, b)| (j as u16, a as u16, b as u16)));
                        open = Some((a, b));
                    }
                }
            }
            grown.extend(open.map(|(a, b)| (j as u16, a as u16, b as u16)));
        }
        let cells = |b: u16, a: u16| f64::from(b - a) + 1.0;
        let area: f64 = runs.iter().map(|&(_, a, b)| cells(b, a)).sum();
        let middle: f64 = (runs.iter())
            .map(|&(j, a, b)| (f64::from(j) + 0.5) * cells(b, a))
            .sum::<f64>()
            / area.max(1.0);
        runs.sort_by_key(|&(j, a, _)| ((2 * j as usize).abs_diff(ny), j, a));
        Some(Mask {
            rot: *rot,
            min: b[0],
            nx,
            ny,
            depth: b[1][1] - b[0][1],
            middle: middle * voxel,
            runs,
            grown,
            ring,
        })
    }
}

/// The runs of cells that are on, as (first, last).
fn row_runs(row: &[bool]) -> impl Iterator<Item = (usize, usize)> + '_ {
    let mut at = 0;
    std::iter::from_fn(move || {
        let a = at + row[at..].iter().position(|&c| c)?;
        let b = row[a..]
            .iter()
            .position(|&c| !c)
            .map_or(row.len(), |n| a + n);
        at = b;
        Some((a, b - 1))
    })
}

/// The platform's cells while a try fills them: for each cell, the first taken one at or after it
/// in its row (`nx` when there is none).
#[derive(Clone)]
struct Board {
    voxel: f64,
    nx: usize,
    ny: usize,
    next: Vec<u16>,
}

impl Board {
    fn new(platform: V3, wall: f64, gap: f64, voxel: f64, obstacles: &[World]) -> Board {
        let field = Field::new(
            platform,
            voxel,
            wall,
            (gap / voxel).ceil() as usize,
            obstacles,
        );
        let (nx, ny) = (field.nx, field.ny);
        let mut next = vec![nx as u16; nx * ny];
        for (row, top) in next.chunks_mut(nx.max(1)).zip(field.top.chunks(nx.max(1))) {
            let mut first = nx as u16;
            for i in (0..nx).rev() {
                if top[i] != f64::NEG_INFINITY {
                    first = i as u16;
                }
                row[i] = first;
            }
        }
        Board {
            voxel,
            nx,
            ny,
            next,
        }
    }

    /// The place nearest the front, then nearest the left, where `mask` has room and ends in fewer
    /// than `rows` rows.
    fn place(&self, mask: &Mask, rows: usize) -> Option<(usize, usize)> {
        if mask.nx > self.nx || mask.ny > self.ny {
            return None;
        }
        let last = self.nx - mask.nx;
        for iy in 0..=(self.ny - mask.ny) {
            if iy + mask.ny >= rows {
                return None;
            }
            let mut ix = 0;
            // `ok` runs in turn have room at `ix`; any that has not moves it past what is in the way.
            let (mut at, mut ok) = (0, 0);
            while ok < mask.runs.len() {
                let (j, a, b) = mask.runs[at];
                let taken = self.next[(iy + j as usize) * self.nx + ix + a as usize] as usize;
                if taken <= ix + b as usize {
                    ix = taken - a as usize + 1;
                    ok = 0;
                    if ix > last {
                        break;
                    }
                } else {
                    ok += 1;
                }
                at += 1;
                if at == mask.runs.len() {
                    at = 0;
                }
            }
            if ok == mask.runs.len() {
                return Some((ix, iy));
            }
        }
        None
    }

    fn stamp(&mut self, mask: &Mask, ix: usize, iy: usize) {
        for &(j, a, b) in &mask.grown {
            let Some(row) = (iy + j as usize)
                .checked_sub(mask.ring)
                .filter(|&r| r < self.ny)
            else {
                continue;
            };
            let a = (ix + a as usize).saturating_sub(mask.ring);
            let Some(b) = (ix + b as usize).checked_sub(mask.ring) else {
                continue;
            };
            let b = b.min(self.nx - 1);
            if a > b {
                continue;
            }
            let row = &mut self.next[row * self.nx..][..self.nx];
            for (i, n) in row[a..=b].iter_mut().enumerate() {
                *n = (a + i) as u16;
            }
            // The cells before it up to the taken one before see this one first.
            for n in row[..a].iter_mut().rev() {
                if (*n as usize) < a {
                    break;
                }
                *n = a as u16;
            }
        }
    }
}

/// The parts in the order they are placed, and what makes a place good: 0, that the part's far
/// edge ends near the front, 1, that the middle of its area does, or something between.
#[derive(Clone)]
struct Plan {
    order: Vec<usize>,
    lean: f64,
}

/// One try: each part's turn (into its masks) and cell.
struct Try {
    score: Score,
    spots: Vec<Option<(usize, usize, usize)>>,
}

/// Places the parts as `plan` says. Gives up once it cannot come out better than `beat`, or when `stop`.
fn attempt(
    plan: &Plan,
    masks: &[&[Mask]],
    board: &Board,
    beat: Option<Score>,
    stop: &(dyn Fn() -> bool + Sync),
) -> Option<Try> {
    let mut board = board.clone();
    let mut spots = vec![None; masks.len()];
    let mut score = Score {
        left: 0,
        depth: 0.0,
    };
    // With nothing left over in the best try, a part that would end past its depth ends this one.
    let rows = match beat {
        Some(b) if b.left == 0 => ((b.depth / board.voxel).ceil() as usize + 1).min(board.ny + 1),
        _ => board.ny + 1,
    };
    for &i in &plan.order {
        if stop() {
            return None;
        }
        let mut best: Option<(f64, usize, usize, usize)> = None;
        for (m, mask) in masks[i].iter().enumerate() {
            let back = mask.depth + plan.lean * (mask.middle - mask.depth);
            let most = best.map_or(rows, |(end, ..)| {
                let iy = ((end - back) / board.voxel).floor() + 1.0;
                rows.min((iy + mask.ny as f64 + 1.0).max(0.0) as usize)
            });
            if let Some((ix, iy)) = board.place(mask, most) {
                let end = iy as f64 * board.voxel + back;
                if best.is_none_or(|(e, x, ..)| (end, ix) < (e, x)) {
                    best = Some((end, ix, iy, m));
                }
            }
        }
        match best {
            Some((_, ix, iy, m)) => {
                board.stamp(&masks[i][m], ix, iy);
                spots[i] = Some((m, ix, iy));
                let mask = &masks[i][m];
                score.depth = (score.depth).max(iy as f64 * board.voxel + mask.depth);
            }
            None => score.left += 1,
        }
        if beat.is_some_and(|b| score >= b) {
            return None;
        }
    }
    Some(Try { score, spots })
}

/// The masks of every different part, and which of them each item has: copies share theirs.
fn different(items: &[Item]) -> (Vec<usize>, Vec<usize>) {
    let same = |a: &World, b: &World| {
        let d = sub(b.points[0], a.points[0]);
        a.points.len() == b.points.len()
            && a.triangles == b.triangles
            && a.points.iter().zip(&b.points).all(|(&p, &q)| {
                let e = sub(sub(q, p), d);
                e.iter().all(|x| x.abs() < 1e-6)
            })
    };
    let mut firsts: Vec<usize> = Vec::new();
    let mut which = vec![0; items.len()];
    for (i, item) in items.iter().enumerate() {
        if item.world.points.is_empty() {
            continue;
        }
        let known = firsts
            .iter()
            .position(|&f| same(&items[f].world, &item.world));
        which[i] = known.unwrap_or_else(|| {
            firsts.push(i);
            firsts.len() - 1
        });
    }
    (firsts, which)
}

/// Packs `items` (in `order`, by priority then size) and returns each one's turn.
pub fn search(
    items: &[Item],
    order: &[usize],
    obstacles: &[World],
    platform: V3,
    s: Settings,
    watch: &Watch,
    control: &mut Control,
) -> RepairResult<Turns> {
    let start = Instant::now();
    let limit = Duration::from_secs_f64(s.seconds);
    let score_of = |turns: &Turns| Score {
        left: order.iter().filter(|&&i| turns[i].is_none()).count(),
        depth: (order.iter())
            .filter_map(|&i| turns[i].map(|t| super::orient::moved(&items[i].world, &t)))
            .filter_map(|w| w.bounds())
            .fold(0.0, |d, b| f64::max(d, b[1][1])),
    };
    // 2D Scanline with these settings, as its window offers it, and once more at its most accurate.
    let mut best: Option<(Score, Turns)> = None;
    let spacing = (s.distance / 2.0).ceil() as u32;
    for (n, performance) in [5, 1].into_iter().enumerate() {
        let scan = Method::Scanline2d {
            performance,
            align: s.align,
            z_steps: s.z_steps,
            wall: s.wall,
            spacing,
            voxel: 1.0,
        };
        let n = n as f64 * 0.02;
        let turns = ask_scanline(
            items,
            order,
            obstacles,
            platform,
            &scan,
            &mut control.sub(n, n + 0.02),
        )?;
        let score = score_of(&turns);
        if best.as_ref().is_none_or(|b| score < b.0) {
            (watch.best)(score);
            best = Some((score, turns));
        }
    }
    let mut best = best.expect("two tries were made");
    let cancel = control.cancel_flag();
    let stop = || {
        cancel.load(Ordering::Relaxed)
            || watch.finish.load(Ordering::Relaxed)
            || start.elapsed() >= limit
    };

    // Every different part, every way round, on both grids.
    let gap = s.distance.max(LEAST_GAP);
    let fine = FINE.max((platform[0] * platform[1] / 4e6).sqrt());
    let (firsts, which) = different(items);
    let mut angles: Vec<Rot> = z_turns(s.z_steps).collect();
    if s.z_steps > 4 && !s.z_steps.is_multiple_of(4) {
        // Quarter turns fit parts to each other's sides and to the platform's.
        angles.extend(z_turns(4).skip(1));
    }
    let turns: Vec<(usize, Rot)> = firsts
        .iter()
        .flat_map(|&i| {
            let base = if s.align {
                min_box(&items[i].world, BoxAxes::Z).map_or(IDENTITY_ROT, |t| t.rotation)
            } else {
                IDENTITY_ROT
            };
            angles.iter().map(move |r| (i, compose(r, &base)))
        })
        .collect();
    let mut levels = Vec::with_capacity(2);
    for voxel in [2.0 * fine, fine] {
        let made: Vec<Option<Option<Mask>>> = (turns.par_iter())
            .map(|(i, r)| (!stop()).then(|| Mask::new(&items[*i].world, r, voxel, gap)))
            .collect();
        control.check()?;
        if made.iter().any(Option::is_none) {
            return Ok(best.1);
        }
        let mut made = made.into_iter().map(Option::flatten);
        let sets: Vec<Vec<Mask>> = (firsts.iter())
            .map(|_| made.by_ref().take(angles.len()).flatten().collect())
            .collect();
        levels.push((sets, Board::new(platform, s.wall, gap, voxel, obstacles)));
    }
    let masks: Vec<Vec<&[Mask]>> = (levels.iter())
        .map(|(sets, _)| which.iter().map(|&w| sets[w].as_slice()).collect())
        .collect();
    let [(_, coarse), (_, fine)] = &levels[..] else {
        unreachable!("two grids were made")
    };

    let mut random = Random(s.seed);
    // Parts change places only with others of their priority.
    let groups: Vec<std::ops::Range<usize>> = {
        let mut at = 0;
        order
            .chunk_by(|&a, &b| items[a].priority == items[b].priority)
            .map(|c| {
                at += c.len();
                at - c.len()..at
            })
            .collect()
    };
    let swappable: Vec<_> = groups.iter().filter(|g| g.len() > 1).cloned().collect();
    let plain = Plan {
        order: order.to_vec(),
        lean: 0.0,
    };
    let mut leader: (Option<Score>, Plan) = (None, plain.clone());
    // With few parts there are few orders: once each has had its chance, more tries find nothing.
    let orders = swappable.iter().try_fold(20usize, |n, g| {
        (1..=g.len()).try_fold(n, |n, k| n.checked_mul(k))
    });
    let (mut round, mut quiet) = (0usize, 0usize);
    while !stop() {
        let tries: Vec<Plan> = (0..ROUND)
            .map(|k| {
                if round == 0 && k == 0 {
                    return plain.clone();
                }
                let fresh = round == 0 || k % 8 == 0;
                let mut plan = if fresh {
                    plain.clone()
                } else {
                    leader.1.clone()
                };
                if fresh || random.below(8) == 0 {
                    plan.lean = random.below(5) as f64 / 4.0;
                }
                let o = &mut plan.order;
                let swaps = if fresh { o.len() } else { 1 + random.below(3) };
                for _ in 0..swaps {
                    let Some(g) =
                        (!swappable.is_empty()).then(|| &swappable[random.below(swappable.len())])
                    else {
                        break;
                    };
                    let (a, b) = (
                        g.start + random.below(g.len()),
                        g.start + random.below(g.len()),
                    );
                    if random.below(2) == 0 {
                        o.swap(a, b);
                    } else {
                        let part = o.remove(a);
                        o.insert(b, part);
                    }
                }
                plan
            })
            .collect();
        let made: Vec<Option<Try>> = (tries.par_iter())
            .map(|o| attempt(o, &masks[0], coarse, None, &stop))
            .collect();
        control.check()?;
        let mut ranked: Vec<(Score, usize)> = (made.iter().enumerate())
            .filter_map(|(k, t)| t.as_ref().map(|t| (t.score, k)))
            .collect();
        ranked.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
        quiet += ROUND;
        // The round's best few again on the finer grid.
        let finer: Vec<Option<Try>> = (ranked.par_iter().take(4))
            .map(|&(_, k)| attempt(&tries[k], &masks[1], fine, Some(best.0), &stop))
            .collect();
        control.check()?;
        let coarse_try = ranked
            .first()
            .and_then(|&(_, k)| made[k].as_ref().map(|t| (0, t)));
        let candidates = (finer.iter())
            .filter_map(|t| t.as_ref().map(|t| (1, t)))
            .chain(coarse_try);
        for (level, t) in candidates {
            if t.score < best.0 {
                let voxel = levels[level].1.voxel;
                let turns: Turns = (t.spots.iter().enumerate())
                    .map(|(i, spot)| {
                        spot.map(|(m, ix, iy)| {
                            let mask = &masks[level][i][m];
                            let pivot = super::centre(&items[i].world.bounds().unwrap_or_default());
                            let corner = [ix as f64 * voxel, iy as f64 * voxel, 0.0];
                            Turn {
                                rotation: mask.rot,
                                pivot,
                                shift: sub(corner, add(pivot, mask.min)),
                            }
                        })
                    })
                    .collect();
                best = (t.score, turns);
                (watch.best)(best.0);
                quiet = 0;
            }
        }
        if let Some(&(score, k)) = ranked.first()
            && leader.0.is_none_or(|b| score <= b)
        {
            // One as good leads too, so the search can wander off a plateau.
            if leader.0.is_none_or(|b| score < b) {
                quiet = 0;
            }
            leader = (Some(score), tries[k].clone());
        }
        round += 1;
        control.progress(0.04 + 0.96 * (start.elapsed().as_secs_f64() / s.seconds).min(1.0));
        if orders.is_some_and(|n| quiet >= n) {
            break;
        }
    }
    control.check()?;
    Ok(best.1)
}
