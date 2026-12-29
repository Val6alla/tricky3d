# Clean jagged seams
Removes the small teeth and stars a repair leaves where two bodies lie almost level, such as a post pushed a hair into a wall. Use it **before** the repair.

1. Open the part with **Repair part**.
2. Press **Clean jagged seams…** on the **Repair** tab.
3. Set **Limit**: surfaces closer together than this are cleaned.
4. Press **Clean**. The changed places are selected, and the message says how many points moved and how far.
5. Press **Run Extended repair** in the message.

## What it does
The small body's surface sinks a little under the larger one's, so the larger one's clean surface is what stays. Points move by at most twice the limit. Undo takes it back in one step.

## Watch out for
- Details raised less than the limit, such as very low letters, can disappear into the surface under them. Use a smaller limit then.
- On a part that is one body, or was repaired already, it changes nothing.
- Thin plates, and bodies that only stand side by side, are left as they are.
