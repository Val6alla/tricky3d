//! Slice analysis (Analyze › Slice analysis): how much area each printed layer has. The area is measured on the plane
//! through the middle of the layer, from the lines the triangles leave on it, so nothing is sliced or filled.

use crate::text;
use serde::Serialize;

use crate::arrange::World;
use crate::repair::{Control, RepairError, RepairResult};

/// Most layers one run measures.
const MOST_LAYERS: f64 = 50_000.0;

/// `LayerAreas` in src/report/layers.ts.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct LayerAreas {
    /// Height the first layer starts at, mm.
    pub from: f64,
    /// Layer height, mm.
    pub height: f64,
    /// mm² of each layer, from the bottom up. Cavities count as empty.
    pub areas: Vec<f64>,
}

/// The layers of closed parts together, from the lowest point of all of them. Where parts overlap both count.
pub fn layer_areas(
    parts: &[World],
    height: f64,
    control: &mut Control,
) -> RepairResult<LayerAreas> {
    let ends = parts
        .iter()
        .filter_map(World::bounds)
        .fold((f64::INFINITY, f64::NEG_INFINITY), |(lo, hi), b| {
            (lo.min(b[0][2]), hi.max(b[1][2]))
        });
    let mut out = LayerAreas {
        from: ends.0,
        height,
        areas: Vec::new(),
    };
    if ends.0 >= ends.1 {
        return Err(RepairError::Failed(text!("The parts have no height.")));
    }
    // A last layer thinner than a thousandth of the others is rounding.
    let count = ((ends.1 - ends.0) / height - 1e-3).ceil().max(1.0);
    if count > MOST_LAYERS {
        return Err(RepairError::Failed(text!(
            "That makes {n} layers. Enter a thicker layer.",
            n = crate::mesh::fmt_count(count as u64)
        )));
    }
    out.areas = vec![0.0; count as usize];
    let total = parts
        .iter()
        .map(|p| p.triangles.len())
        .sum::<usize>()
        .max(1);
    let mut done = 0usize;
    for part in parts {
        let Some(origin) = part.points.first().copied() else {
            continue;
        };
        for &t in &part.triangles {
            if done.is_multiple_of(1 << 16) {
                control.check()?;
                control.progress(done as f64 / total as f64);
            }
            done += 1;
            let p = part.corners(t);
            let (lo, hi) = (
                p[0][2].min(p[1][2]).min(p[2][2]),
                p[0][2].max(p[1][2]).max(p[2][2]),
            );
            let first = ((lo - out.from) / height - 0.5).floor().max(0.0) as usize;
            for (i, area) in out.areas.iter_mut().enumerate().skip(first) {
                let z = out.from + (i as f64 + 0.5) * height;
                if z > hi {
                    break;
                }
                // Where the plane leaves the triangle going up and going down: the outline runs from one to the other.
                let (mut up, mut down) = (None, None);
                for k in 0..3 {
                    let (a, b) = (p[k], p[(k + 1) % 3]);
                    if (a[2] >= z) == (b[2] >= z) {
                        continue;
                    }
                    let s = (z - a[2]) / (b[2] - a[2]);
                    let at = [0, 1].map(|c| a[c] + s * (b[c] - a[c]) - origin[c]);
                    *(if b[2] >= z { &mut up } else { &mut down }) = Some(at);
                }
                if let (Some(to), Some(from)) = (up, down) {
                    *area += (from[0] * to[1] - from[1] * to[0]) / 2.0;
                }
            }
        }
    }
    for area in &mut out.areas {
        *area = area.max(0.0);
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::mesh::{IDENTITY, make_box};
    use crate::repair::silent;

    #[test]
    fn a_hollow_box_has_the_area_of_its_walls_and_the_layers_add_up_to_the_volume() {
        let solid = World::new(&make_box([5.0, 7.0, 2.0], [25.0, 17.0, 12.0]), &IDENTITY);
        let mut cavity = make_box([6.0, 8.0, 3.0], [24.0, 16.0, 11.0]);
        for t in cavity.indices.as_chunks_mut::<3>().0 {
            t.swap(1, 2);
        }
        let cavity = World::new(&cavity, &IDENTITY);
        let got = silent(|c| layer_areas(&[solid, cavity], 0.05, c)).unwrap();
        assert_eq!((got.from, got.areas.len()), (2.0, 200));
        assert!((got.areas[0] - 200.0).abs() < 1e-9);
        assert!((got.areas[100] - (200.0 - 144.0)).abs() < 1e-9);
        let volume: f64 = got.areas.iter().sum::<f64>() * 0.05;
        assert!((volume - (2000.0 - 144.0 * 8.0)).abs() < 1e-6);
        // Too fine a layer says so.
        let tall = World::new(&make_box([0.0; 3], [1.0, 1.0, 200.0]), &IDENTITY);
        assert!(silent(|c| layer_areas(&[tall], 0.001, c)).is_err());
    }
}
