import { useEffect } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { Ribbon } from "./ribbon/Ribbon";
import { Sidebar } from "./layout/Sidebar";
import { RightPanel } from "./layout/RightPanel";
import { StatusBar } from "./layout/StatusBar";
import { Toaster } from "./layout/Toaster";
import { Viewport } from "./viewport/Viewport";
import { ContextMenu } from "./menus/ContextMenu";
import { DialogHost } from "./dialogs/DialogHost";
import { ArrangeBusy } from "./arrange/ArrangeBusy";
import { AnalysisBusy } from "./analysis/AnalysisBusy";
import { ModifyBusy } from "./modify/ModifyBusy";
import { offerRecovery, startAutosave } from "./io/autosave";
import { useCloseGuard, useFileDrop } from "./io/hooks";
import { refreshRecent } from "./io/recent";
import { useKeyboardShortcuts } from "./keyboard";
import { startCopies } from "./lod/copies";
import { startLoosePieces } from "./loose/pieces";
import { startBadgeChecks } from "./repair/badges";
import { isDirty, useStore } from "./store";
import "./App.css";
import { useLanguage } from "./texts";

function useWindowTitle() {
  const projectName = useStore((s) => s.projectName);
  const dirty = useStore(isDirty);
  useEffect(() => {
    const title = `tricky3D — ${projectName}${dirty ? " *" : ""}`;
    document.title = title;
    if (isTauri()) getCurrentWindow().setTitle(title).catch(() => {});
  }, [projectName, dirty]);
}

export default function App() {
  // Everything below draws again in the new language.
  useLanguage();
  useWindowTitle();
  useKeyboardShortcuts();
  useFileDrop();
  useCloseGuard();
  // The parts tree's damage badges: every part mesh is checked in the background, now and after each change.
  useEffect(() => startBadgeChecks(), []);
  useEffect(() => startLoosePieces(), []);
  useEffect(() => startCopies(), []);
  // Autosave runs while the app does; at start it offers what a crashed run left, and reads the recent files.
  useEffect(() => startAutosave(), []);
  useEffect(() => {
    void offerRecovery();
    void refreshRecent();
  }, []);

  return (
    <div className="app">
      <Ribbon />
      <div className="main-row">
        <Sidebar />
        <Viewport />
        <RightPanel />
      </div>
      <StatusBar />
      <ContextMenu />
      <DialogHost />
      <ArrangeBusy />
      <AnalysisBusy />
      <ModifyBusy />
      <Toaster />
    </div>
  );
}
