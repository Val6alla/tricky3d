# Repair
Makes a damaged mesh printable: closed, with every triangle facing outward.

1. Select a part and press **Repair part**. You now work on a copy.
2. Press **Run repair script** at the bottom of the panel and pick a script.
3. Read the lines above the tabs and tick **Show changed areas** to see where.
4. Press **Apply repair**, and choose what becomes of the old part.

## The three scripts
- **Simple repair** turns flipped triangles and closes holes.
- **Default repair** also joins edges that lie close together and removes double, useless and tiny bits. Overlapping bodies stay as they are.
- **Extended repair** does the same, then makes one outer surface of everything. Use it when bodies cross each other.

## What the messages mean
- **The shape was kept**: nothing visible moved.
- **More changed than the damage explains**: look at the marked places before you print.
- **came loose**: a joint was too thin to keep. Press **Show piece**. See [Loose pieces](loose-pieces).
- **may have been filled**: check that a hollow part is still hollow.

## Watch out for
Extended repair fills air that is shut in between overlapping bodies. Where bodies lie almost level it can leave small teeth: see [Clean jagged seams](clean-jagged-seams).
