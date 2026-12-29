# Plane cut
Cuts parts in two along a flat plane, for example to fit a long hull on the platform.

1. Select the part and press **Plane cut** in the Modify tab.
2. Set the plane: pick an axis and type or drag the position, use **Through 3 points** or **Along a face**, or take a clip plane.
3. Leave **Close cut surfaces** on to get closed parts.
4. Press **Cut**. Each side becomes a part of its own, in one step you can undo.

## Settings
- **Cut all parts** cuts every shown part, not only the selected ones.
- **Separate cut parts by** moves the halves apart. At 0 they stay exactly where they were.
- **Pins or a groove** makes the halves fit together. See [Pins and grooves](pins-and-grooves).

## Watch out for
- Repair a damaged part before you cut it. A cut through an open mesh cannot always be closed.
- This matters most for a hollow part: with a damaged inner wall, the cut surface may close over the hollow.
