# Boolean
Joins parts into one body, takes one part out of another, or keeps only what they share.

1. Select the parts and press **Boolean** in the Home or Modify tab.
2. The parts to keep go in the green list, **Main parts**. Those to take away go in the red list. The arrows move a part from one to the other.
3. Press **Unify**, **Subtract** or **Intersect** and look at the result.
4. Press **OK** in the ribbon to keep it, or **Cancel** in the panel to throw it away.

## Settings
- **Remove original parts** leaves only the result.
- **Filter noise shells** drops tiny leftover bodies below the size you set.
- **Remove degenerate faces** cleans out triangles without area.

## Watch out for
- Every part must be closed. **Repair first** runs Extended repair on the one that is not.
- Surfaces that lie exactly on each other give thin leftovers. Let the parts overlap a little.
- To put parts together without joining their bodies, use [Merge](merge-and-split) instead.
