# Repair by hand
For damage a script does not fix the way you want.

1. Open the part with **Repair part**. The **Status** tab counts holes and errors and marks them in the view.
2. In the **Actions** tab, press one action at a time, such as **Trivial** under Close holes, or **Stitch triangles**.
3. To work on one spot, select triangles there first. {key:repair.select-triangle} picks single ones, {key:repair.select-surface} a surface, {key:repair.select-shell} a whole shell.
4. {key:repair.remove-triangles} deletes the selected triangles. Then close the hole again.
5. Press **Apply repair** to keep the result.

## More tools
Right-click the part for every tool, among them [Bridge a gap](bridge-a-gap), **Close holes along the curvature** and **Fill cavities**. **Move nodes** drags a single point.

## Watch out for
- With triangles selected, some actions work on those only. The first line of the **Actions** tab says how many are selected.
- **Hide selected triangles** hides them only. They are still in the part.
- Each step can be undone with {key:modify.undo} while repair is open.
