# Level of detail
Draws big parts with fewer triangles, so the view turns smoothly.

1. Select the parts that make the view slow.
2. Open **Level of detail** in the View menu.
3. Choose **Automatic**, or a share of the triangles: 50%, 25% or 10%.
4. Go on working while the lighter copy is made. The status bar shows it and can cancel it.

The parts list shows the level beside the part's name. **100%** draws everything again.

## What the levels do
- **Automatic** draws the lighter copy only while the view moves, and only for parts with 200,000 triangles or more.
- A fixed share always draws the lighter copy.

## Watch out for
- Only the picture changes. Clicks, measurements, tools and exports use the whole part.
- At 10%, fine details look rough or vanish in the view. Go to 100% before you judge a surface by eye.
- To really make a part lighter, use Triangle reduction in [Changing the mesh](changing-the-mesh).
