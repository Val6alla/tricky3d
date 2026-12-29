# Merge and split shells
A shell is a body whose triangles hang together. One part can hold many.

## Split
1. Select the part and press **Split shells into parts** in the Modify tab.
2. Every shell becomes a part of its own, exactly where it was.
3. If there would be very many parts, tricky3D asks first.

## Merge
1. Select two or more parts.
2. Press **Merge selected parts**. They become one part with several shells, and the triangles stay as they are.

## Take out only some shells
**Extract shells manually** opens repair with the Shell tool. Click the shells, then use **Selected shells to new part**. The **Shells** tab lists them with their size.

## Watch out for
- A damaged mesh falls apart into many small pieces when you split it. Repair it first.
- Merging does not fuse overlapping bodies. Use [Boolean](boolean) or Extended repair for that.
- **Turn inside-out shells back** also turns the wall of a cavity, which fills a hollow part.
