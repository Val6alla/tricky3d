// Screenshots and the part report. Rust writes the files (src-tauri/src/report.rs); the pictures come from the view.
import { formatCount, formatFixed2, formatFixed3 } from "../info";
import { browserOnly, errorMessage, withExtension } from "../io/files";
import { pickSaveFile, type FileFilter } from "../io/ipc";
import { nextJob } from "../jobs";
import { treeOrder } from "../order/session";
import { CANCELLED, cancelRepair } from "../repair/ipc";
import { fetchPlatformStats, type PartStats } from "../stats/ipc";
import { realParts, useStore, type Part } from "../store";
import { startTask, toast } from "../ui";
import { viewport } from "../viewport/api";
import { exportPicture, exportReport, type Report } from "./ipc";
import { inEnglish, language, languageTag, msg, t, template, tn } from "../texts";

const NOTHING_DRAWN = msg("The 3D view is not on screen, so there is no picture to take.");
const fileName = (path: string) => path.split(/[\\/]/).pop();
/** A data URL's base64. */
const bare = (url: string) => url.slice(url.indexOf(",") + 1);

/** Screenshot to clipboard: the 3D view as it is, as a picture. */
export async function copyScreenshot(): Promise<void> {
  const picture = viewport.snapshot();
  if (!picture) return void toast(NOTHING_DRAWN, "warn");
  try {
    // The clipboard takes the promise, so the copy still counts as part of the click.
    const png = new Promise<Blob>((resolve, reject) => picture.toBlob((b) => (b ? resolve(b) : reject(new Error(t("The picture could not be made.")))), "image/png"));
    await navigator.clipboard.write([new ClipboardItem({ "image/png": png })]);
    toast(t("Copied a picture of the 3D view to the clipboard."));
  } catch (err) {
    toast(errorMessage(err, t("Could not copy the picture to the clipboard")), "error");
  }
}

/** The file picked, with its extension; null when cancelled or when the dialog failed (said in a toast). */
async function pick(title: string, name: string, filters: FileFilter[]): Promise<string | null> {
  try {
    const path = await pickSaveFile({ title, defaultPath: name, filters });
    if (!path) return null;
    const known = filters.flatMap((f) => f.extensions).find((e) => path.toLowerCase().endsWith(`.${e}`));
    return known ? path : withExtension(path, filters[0].extensions[0]);
  } catch (err) {
    toast(errorMessage(err, t("Could not show the save dialog")), "error");
    return null;
  }
}

/** Save screenshot: the 3D view as it was when the command was given, as a PNG file. */
export async function saveScreenshot(): Promise<void> {
  if (browserOnly(t("Save screenshot"))) return;
  const picture = viewport.snapshot();
  if (!picture) return void toast(NOTHING_DRAWN, "warn");
  const path = await pick(t("Save screenshot"), `${useStore.getState().projectName}.png`, [{ name: t("PNG picture (*.png)"), extensions: ["png"] }]);
  if (!path) return;
  try {
    await exportPicture(path, bare(picture.toDataURL("image/png")));
    toast(t("Saved {file}.", { file: fileName(path) ?? "" }));
  } catch (err) {
    toast(errorMessage(err, t("Could not save the screenshot")), "error");
  }
}

export interface ReportChoice {
  title: string;
  /** Only the selected parts. */
  selected: boolean;
  pictures: boolean;
}

/** "12 parts, 34.56 cm³", and how many parts the volume leaves out. */
function partsAndVolume(count: number, volume: string, open: number): string {
  const parts = tn("{n} part", "{n} parts", count, { n: formatCount(count) });
  if (open === 0) return `${parts}, ${volume} cm³`;
  return tn("{parts}, {volume} cm³ without {n} part that is not closed", "{parts}, {volume} cm³ without {n} parts that are not closed", open, { n: formatCount(open), parts, volume });
}

/** The report without its pictures: a row per part in the parts tree's order, and what they come to together. */
export function reportOf(title: string, parts: readonly Pick<Part, "name" | "group">[], stats: readonly PartStats[], date: string): Report {
  const known = stats.filter((s) => s.volume !== null);
  const volume = known.reduce((sum, s) => sum + (s.volume ?? 0), 0) / 1000;
  const open = stats.length - known.length;
  return {
    title,
    language: languageTag(language()),
    columns: [t("Part"), t("Size (mm)"), t("Volume (cm³)"), t("Triangles"), t("Mesh")],
    page: template("{done} of {all}"),
    lines: [date, partsAndVolume(parts.length, formatFixed2(volume), open)],
    picture: null,
    rows: parts.map((p, i) => {
      const s = stats[i];
      const size = (axis: number) => (s.min && s.max ? formatFixed2(s.max[axis] - s.min[axis]) : "—");
      return {
        picture: null,
        name: p.name,
        group: p.group ?? "",
        cells: [`${size(0)} × ${size(1)} × ${size(2)}`, s.volume === null ? "—" : formatFixed3(s.volume / 1000), formatCount(s.triangles), s.closed && s.oriented ? t("Sound", {}, "mesh") : t("Repair")],
      };
    }),
  };
}

/** Whether the font inside the PDF has the letters of the window's language; without them the PDF is written in English. */
export const pdfHasLetters = (): boolean => !["zh", "ja"].includes(language());

/** Today as the language writes it. English follows the system, as it always did. */
const today = () => new Date().toLocaleDateString(language() === "en" ? undefined : languageTag(language()), { dateStyle: "long" });

/** Parts drawn before the window gets a turn, so it stays usable. */
const BATCH = 8;

/** Generate report: asks for a PDF or HTML file, measures the parts in Rust, takes their pictures and writes the file. */
export async function runReport(choice: ReportChoice): Promise<boolean> {
  if (browserOnly(t("Generate report"))) return false;
  const s = useStore.getState();
  const chosen = new Set(choice.selected ? s.selection : s.parts.map((p) => p.id));
  const parts = treeOrder(realParts(s.parts)).filter((p) => chosen.has(p.id));
  if (parts.length === 0) return false;
  const title = choice.title.trim() || s.projectName;
  const path = await pick(t("Generate report"), `${title.replace(/[\\/:*?"<>|]/g, "-")}.pdf`, [
    { name: "PDF (*.pdf)", extensions: ["pdf"] },
    { name: t("Web page (*.html)"), extensions: ["html"] },
  ]);
  if (!path) return false;
  const job = nextJob();
  let stopped = false;
  const task = startTask(t("Generate report"), () => {
    stopped = true;
    cancelRepair(job).catch(() => {});
  });
  try {
    const measured = parts.map(({ name, mesh, matrix }) => ({ name, mesh, matrix }));
    const stats = await fetchPlatformStats(measured, [...s.platform], [], job, (f) => task.progress(f / 2));
    const words = () => reportOf(title, parts, stats.parts, today());
    const report = path.toLowerCase().endsWith(".pdf") && !pdfHasLetters() ? inEnglish(words) : words();
    if (choice.pictures) {
      // A part deleted meanwhile has no picture; the report still lists it as it was.
      const all = viewport.partPictures([parts.map((p) => p.id)], 1200, 620)[0];
      report.picture = all ? bare(all) : null;
      for (let i = 0; i < parts.length && !stopped; i += BATCH) {
        const urls = viewport.partPictures(parts.slice(i, i + BATCH).map((p) => [p.id]), 240, 240);
        urls.forEach((url, k) => (report.rows[i + k].picture = url ? bare(url) : null));
        task.progress(0.5 + (0.45 * i) / parts.length);
        await new Promise((resolve) => setTimeout(resolve));
      }
    }
    if (stopped) throw CANCELLED;
    await exportReport(path, report);
    toast(choice.pictures && !report.picture ? t("Saved {file}. It has no pictures, because the 3D view was not on screen.", { file: fileName(path) ?? "" }) : t("Saved {file}.", { file: fileName(path) ?? "" }));
    return true;
  } catch (err) {
    if (err === CANCELLED) toast(t("Generate report was cancelled. No file was written."));
    else toast(errorMessage(err, t("Could not make the report")), "error");
    return false;
  } finally {
    task.end();
  }
}
