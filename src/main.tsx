// First: moves settings saved under the app's old name before any module reads them.
import "./settingsRename";
import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import { useRepair } from "./repair/store";
import { useStore } from "./store";
import { startLanguage } from "./texts";
import { useUi } from "./ui";
import { viewport } from "./viewport/api";
import "./theme.css";

// Development builds only: a handle for driving the app from devtools or a CDP test script.
if (import.meta.env.DEV) Object.assign(window, { __tricky3d: { useStore, useUi, useRepair, viewport } });

const draw = () =>
  ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
    <React.StrictMode>
      <App />
    </React.StrictMode>,
  );
// English draws at once; another language reads its file first, so that nothing flashes in English.
const reading = startLanguage();
if (reading) void reading.finally(draw);
else draw();
