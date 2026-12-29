# Packing
Lays out many parts on the platform by itself, without touching.

1. Choose a method under **Pack** in the Home tab or under Packing in the Arrange tab.
2. Set the distances, and whether to pack only the selected parts.
3. Press **Pack platform**. It is one step you can undo.

## Methods
- **2D packing: Scanline** lays parts beside each other by their outline. The usual choice for resin.
- **2D packing: True Shape** does that tighter, for as long as **Time limit** says. **Use the best so far** ends it early.
- **3D packing: Bounding box** is the fastest.
- **3D packing: Scanline** also stacks parts.
- **3D packing: Monte Carlo** shakes parts into the gaps.

**Auto-arrange** packs all shown parts with the last method, and adds platforms for what does not fit.

## Settings
- **Minimum part distance**, or **Distance between parts** in 2D, leaves room for supports.
- Right-click a part, **Packing settings…**, sets its priority and turns, or locks its place.

## Watch out for
- **Optimise alignment** first turns each part onto its smallest footprint. Switch it off to keep parts as they stand.
- Parts that do not fit are put beside the platform and named.
- Locked parts and [no-build zones](platforms) stay clear.
