//! Fill cavities: make the part solid where a closed shell inside it faces inward. Every script and
//! Wrap part surface keep cavities, because a hollowed print needs them; this is the one action that
//! fills them, so only when the user picks it. Ignores the selection.

use super::tiny_shells::measure_shells;
use super::topology::keep_triangles;
use super::winding::nesting_windings;
use super::{Control, Origin, Outcome, RepairResult};
use crate::mesh::Mesh;
use crate::mesh::fmt_count;
use crate::{msg, text};

/// Deletes every closed shell that encloses negative volume inside a closed shell facing outward,
/// and whatever lies loose inside it. An inside-out shell on its own is no cavity and stays.
pub fn run(mesh: &Mesh, selection: &[u32], control: &mut Control) -> RepairResult<Outcome> {
    let _ = selection;
    control.check()?;
    let (sizes, shell_of) = measure_shells(mesh, &mut control.sub(0.0, 0.4))?;
    let mut shells: Vec<Vec<u32>> = vec![Vec::new(); sizes.len()];
    for (t, &s) in shell_of.iter().enumerate() {
        shells[s as usize].push(t as u32);
    }
    let solid: Vec<i32> = sizes
        .iter()
        .map(|s| i32::from(s.closed && s.volume > 0.0))
        .collect();
    let around = nesting_windings(mesh, &shells, &solid, &mut control.sub(0.4, 0.7))?;
    let cavity: Vec<i32> = (0..sizes.len())
        .map(|s| i32::from(sizes[s].closed && sizes[s].volume < 0.0 && around[s] > 0))
        .collect();
    let count = cavity.iter().sum::<i32>() as usize;
    if count == 0 {
        return Ok(Outcome::unchanged(mesh, msg!("No cavities to fill.")));
    }
    let inside = nesting_windings(mesh, &shells, &cavity, &mut control.sub(0.7, 1.0))?;
    let keep: Vec<bool> = shell_of
        .iter()
        .map(|&s| cavity[s as usize] == 0 && inside[s as usize] == 0)
        .collect();
    let volume: f64 = (0..sizes.len())
        .filter(|&s| cavity[s] == 1)
        .map(|s| -sizes[s].volume)
        .sum();
    let (out, kept) = keep_triangles(mesh, &keep);
    Ok(Outcome {
        mesh: out,
        changed: true,
        origin: Origin::Map(kept),
        message: text!(
            "Filled {n} cavity ({volume} mm³)." | "Filled {n} cavities ({volume} mm³).",
            n = fmt_count(count as u64),
            volume = format!("{volume:.1}")
        ),
        warnings: Vec::new(),
        highlight: None,
        select: None,
        concerns: Vec::new(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::mesh::{make_box, stats};
    use crate::ops::concat;
    use crate::repair::silent;

    fn inward(lo: f32, hi: f32) -> Mesh {
        let mut m = make_box([lo; 3], [hi; 3]);
        m.indices
            .as_chunks_mut::<3>()
            .0
            .iter_mut()
            .for_each(|t| t.swap(1, 2));
        m
    }

    #[test]
    fn cavities_and_what_lies_in_them_go() {
        let outer = make_box([0.0; 3], [20.0; 3]);
        let loose = make_box([8.0; 3], [12.0; 3]);
        let beside = make_box([30.0; 3], [35.0; 3]);
        let hollow = concat(&[&outer, &inward(5.0, 15.0), &loose, &beside]).unwrap();
        let out = silent(|c| run(&hollow, &[], c)).unwrap();
        assert_eq!(out.message, "Filled 1 cavity (1000.0 mm³).");
        let s = stats(&out.mesh);
        assert_eq!((s.shells, s.volume), (2, 8125.0));
        let again = silent(|c| run(&out.mesh, &[], c)).unwrap();
        assert!(!again.changed);
    }

    #[test]
    fn a_part_inside_out_is_no_cavity() {
        let out = silent(|c| run(&inward(0.0, 20.0), &[], c)).unwrap();
        assert!(!out.changed);
        assert_eq!(out.message, "No cavities to fill.");
    }
}
