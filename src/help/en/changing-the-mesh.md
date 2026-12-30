# Changing the mesh
**Manipulate mesh** changes a part's triangles: fewer, smoother, finer or moved.

1. Select a part and press {key:modify.manipulate-mesh}, or use **Manipulate mesh** in the Modify tab.
2. Pick a tab, such as Triangle reduction, Smoothing or Remesh, and set its values.
3. Press **Calculate** to see the result. Hold **Show original** to compare.
4. Press **OK** to keep it, or **Close** to leave the part as it was.

## Settings
- **Max. deformation** is the furthest a reduction may move the surface, in mm.
- **Keep sharp edges** stops smoothing from rounding real edges.
- **Z-compensation** raises surfaces that face down, for a printer that cures too deep.

## A part of the surface
Extrude and Offset move selected triangles. Select them in repair first, then open the tool from there.

## Watch out for
- A new mesh has none of the file's colours or pictures.
- The Manifold method of Remesh makes the part about half an edge length thicker.
