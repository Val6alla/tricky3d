// Typed wrappers for the export_report and export_picture commands (src-tauri/src/report.rs).
import { invoke } from "../rust";

/** `Report` in src-tauri/src/report.rs. Pictures are JPEG files in base64, without the "data:" start. */
export interface Report {
  title: string;
  /** For the page's lang. */
  language: string;
  /** The table's heads after the picture. */
  columns: [part: string, size: string, volume: string, triangles: string, mesh: string];
  /** "{done} of {all}", for the foot of a PDF page. */
  page: string;
  lines: string[];
  picture: string | null;
  rows: { picture: string | null; name: string; group: string; cells: [size: string, volume: string, triangles: string, mesh: string] }[];
}

/** Writes the report to `path`, a file picked in the save dialog that ends in .pdf or .html. */
export function exportReport(path: string, report: Report): Promise<void> {
  return invoke("export_report", { path, report });
}

/** Writes a PNG, given in base64, to `path`, a file picked in the save dialog. */
export function exportPicture(path: string, png: string): Promise<void> {
  return invoke("export_picture", { path, png });
}
