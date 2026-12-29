# Import and export
## Import
1. Drop files on the window, or use **Add part…** in the File menu.
2. If tricky3D asks whether to place the part on the platform, choose **No, keep its position** for parts that belong together.
3. For a file in inches, set the unit in **Import options…** first.

**Import file as separate parts** makes a part of every separate piece in a file.

## Export
1. Select the parts, or select none to export all that are shown.
2. Press {key:file.export} and choose the file type.
3. For several parts choose one file, one file per part, or one file per shell.

## Watch out for
- Parts are written exactly where they stand. They fit together again when you load them.
- STL, OBJ, PLY and OFF files do not say their unit. tricky3D reads them as millimetres, and asks when one is so small that it may be in metres.
- STL puts all parts of one file into one mesh.
- Hidden parts and no-build zones are left out.

**Supported formats…** in the Help menu lists every type.
