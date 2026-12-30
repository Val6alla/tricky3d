import { useStore } from "../store";
import { Dialog } from "./Dialog";
import { msg, t } from "../texts";

interface FormatRow {
  name: string;
  detail: string;
  ext: string;
}

const IMPORT: FormatRow[] = [
  { name: "STL", detail: msg("Binary and ASCII"), ext: ".stl" },
  { name: "OBJ", detail: msg("Can split objects into parts"), ext: ".obj" },
  { name: "PLY", detail: msg("ASCII and binary"), ext: ".ply" },
  { name: "3MF", detail: msg("Objects, placement and units"), ext: ".3mf" },
  { name: "AMF", detail: msg("Plain or zipped, with units"), ext: ".amf" },
  { name: "OFF", detail: msg("Text, polygons split into triangles"), ext: ".off" },
  { name: "VRML", detail: msg("VRML 2.0 and 97, gzipped too, with colours"), ext: ".wrl" },
  { name: "X3D", detail: msg("XML and classic, with units and colours"), ext: ".x3d" },
  { name: "3DS", detail: msg("Objects with their material colours"), ext: ".3ds" },
  { name: "GTS", detail: msg("GNU Triangulated Surface, text"), ext: ".gts" },
];

const EXPORT: FormatRow[] = [
  { name: msg("STL (binary)"), detail: msg("Parts merged into one mesh"), ext: ".stl" },
  { name: msg("STL (ASCII)"), detail: msg("Parts merged into one mesh"), ext: ".stl" },
  { name: "OBJ", detail: msg("One object per part"), ext: ".obj" },
  { name: msg("PLY (binary)"), detail: msg("Parts merged into one mesh"), ext: ".ply" },
  { name: "3MF", detail: msg("One object per part, in mm"), ext: ".3mf" },
  { name: "AMF", detail: msg("One object per part, in mm"), ext: ".amf" },
  { name: "OFF", detail: msg("Parts merged into one mesh"), ext: ".off" },
  { name: "VRML", detail: msg("One shape per part"), ext: ".wrl" },
  { name: "X3D", detail: msg("One shape per part, in mm"), ext: ".x3d" },
  { name: "3DS", detail: msg("One object per part"), ext: ".3ds" },
  { name: "GTS", detail: msg("Parts merged into one surface"), ext: ".gts" },
];

const IMPORT_SOON = [msg("Colour STL"), "STEP", "IGES"];
const EXPORT_SOON = [msg("Colour STL"), "BINVOX", msg("Compressed mesh"), msg("Formlabs"), msg("Slice")];

function FormatSection({ title, rows, soon, hideSoon }: { title: string; rows: FormatRow[]; soon: string[]; hideSoon: boolean }) {
  return (
    <section className="dlg-formats-col">
      <h3 className="dlg-section-title">{title}</h3>
      <ul className="dlg-formats">
        {rows.map((r) => (
          <li key={r.name} className="dlg-format">
            <span className="dlg-format-name">{t(r.name)}</span>
            <span className="dlg-format-detail">{t(r.detail)}</span>
            <span className="dlg-format-ext">{r.ext}</span>
          </li>
        ))}
      </ul>
      {!hideSoon && (
        <div className="dlg-formats-later">
          <span className="dlg-formats-later-label">{t("Coming later")}</span>
          <ul className="dlg-formats-soon" aria-label={t("{title} formats coming later", { title })}>
            {soon.map((name) => (
              <li key={name} className="dlg-format-soon">
                {t(name)}
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}

/** File › Supported formats…: what tricky3D reads and writes, and what is planned. */
export function FormatsDialog({ onClose }: { onClose(): void }) {
  const hideSoon = useStore((s) => s.hideSoon);
  return (
    <Dialog title={t("Supported file formats")} onClose={onClose} className="dlg-formats-dialog">
      {/* Focusable so the keyboard can scroll it if a short window cuts it off; Close is the dialog's only other control. */}
      <div className="dlg-formats-scroll" role="region" aria-label={t("Format lists")} tabIndex={0}>
        <div className="dlg-formats-cols">
          <FormatSection title={t("Import")} rows={IMPORT} soon={IMPORT_SOON} hideSoon={hideSoon} />
          <FormatSection title={t("Export")} rows={EXPORT} soon={EXPORT_SOON} hideSoon={hideSoon} />
        </div>
        <p className="dlg-note">
          {t("STL, OBJ, PLY, OFF, VRML, 3DS and GTS files have no units, so tricky3D reads and writes them as millimetres; X3D files say their unit or are read as millimetres too. File › Import options can read any file in another unit. Every export writes each part where it sits on the platform.")}
        </p>
      </div>
    </Dialog>
  );
}
