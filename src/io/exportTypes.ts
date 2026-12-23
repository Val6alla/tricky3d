import type { ExportType } from "./ipc";

/** Export's types in the order its windows list them (src-tauri/src/save_dialog.rs); each is also its extension. */
export const EXPORT_TYPES: readonly ExportType[] = ["stl", "3mf", "obj", "ply", "amf", "off", "wrl", "x3d", "3ds", "gts"];
