import pkg from "../../package.json";
import { Dialog } from "./Dialog";
import { t } from "../texts";

export function AboutDialog({ onClose }: { onClose(): void }) {
  return (
    <Dialog title={t("About tricky3D")} onClose={onClose}>
      <div className="dlg-about">
        <p className="dlg-about-name">tricky3D</p>
        <p className="dlg-about-version">{t("Version {version}", { version: pkg.version })}</p>
        <p>{t("Free, open-source mesh preparation for 3D printing.")}</p>
        <p>{t("Copyright (C) 2026 the tricky3D contributors.")}</p>
        <p>
          {t("tricky3D is free software: you can redistribute it and/or modify it under the terms of the GNU General Public License, version 3 (gnu.org/licenses/gpl-3.0). It comes with ABSOLUTELY NO WARRANTY. Third-party licences are listed in THIRD_PARTY.md.")}
        </p>
        <p>{t("Works fully offline: no accounts, telemetry or analytics, and its code makes no network connections.")}</p>
        <p className="dlg-about-note">{t("Not affiliated with or endorsed by Autodesk. Netfabb is a trademark of Autodesk, Inc.")}</p>
      </div>
    </Dialog>
  );
}
