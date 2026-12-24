import { MOUSE, OrthographicCamera, Vector3 } from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { holdOrthoDistance, type ViewCamera } from "./cameras";

export type ViewControls = OrbitControls<ViewCamera>;

/** Right-drag orbits, middle-drag pans, the wheel zooms towards the cursor. Left is kept for picking. */
export function createControls(camera: ViewCamera, canvas: HTMLCanvasElement): ViewControls {
  const controls = new OrbitControls<ViewCamera>(camera, canvas);
  // OrbitControls maps an unknown action to "no state", so null leaves the left button alone.
  controls.mouseButtons = { LEFT: null, MIDDLE: MOUSE.PAN, RIGHT: MOUSE.ROTATE };
  controls.enableDamping = false;
  controls.zoomToCursor = true;
  controls.screenSpacePanning = true;
  // Orthographic zoom changes only `zoom`; keep the camera at the distance that zoom stands for.
  // update() sends "change" before it records the camera position, so this move never sends another.
  controls.addEventListener("change", () => {
    if (controls.object instanceof OrthographicCamera) holdOrthoDistance(controls.object, controls.target);
  });
  return controls;
}

type WheelInput = Pick<WheelEvent, "deltaX" | "deltaY" | "deltaMode"> & { wheelDeltaX?: number; wheelDeltaY?: number };

/**
 * True for a trackpad's two-finger scroll, false for a mouse wheel's notches. WebKit and Chromium on macOS give a
 * trackpad's legacy wheelDelta as -3 × its delta, and a wheel's as multiples of 120 whatever the delta; without the
 * legacy fields, only a trackpad scrolls sideways (Shift + wheel is handled before this is asked).
 */
export function isTrackpadScroll(e: WheelInput): boolean {
  if (e.deltaMode !== 0) return false;
  if (e.wheelDeltaY !== undefined && e.deltaY !== 0) return Math.abs(e.wheelDeltaY + 3 * e.deltaY) < 1;
  if (e.wheelDeltaX !== undefined && e.deltaX !== 0) return Math.abs(e.wheelDeltaX + 3 * e.deltaX) < 1;
  return e.deltaX !== 0;
}

const forward = new Vector3();
/** How long the surface point under a still cursor stays good for the next wheel step, ms. */
const SURFACE_KEPT = 400;

/**
 * Puts the orbit point at `depth` mm in front of the camera; the picture does not change. In perspective OrbitControls
 * zooms by a share of the distance to that point and stops short of it, so at the surface's depth a step is right for
 * the surface, and it can come as close as anywhere else. An orthographic camera keeps its distance to the point, so
 * it stays in front of the surface.
 */
export function orbitAtDepth(controls: ViewControls, depth: number): void {
  const camera = controls.object;
  camera.getWorldDirection(forward);
  if (camera instanceof OrthographicCamera) {
    controls.target.copy(camera.position).addScaledVector(forward, depth);
    holdOrthoDistance(camera, controls.target);
    return;
  }
  controls.target.copy(camera.position).addScaledVector(forward, Math.min(Math.max(depth, controls.minDistance), controls.maxDistance));
}

/**
 * Before a zoom step: the orbit point goes to the depth of the surface under the cursor (`surfaceDepth`,
 * which reads the screen). The step zooms towards the cursor, so the surface point stays under it: while the cursor
 * keeps still, the point found first serves the steps that follow.
 */
function zoomOnSurface(controls: ViewControls, surfaceDepth: (clientX: number, clientY: number) => number | null) {
  const point = new Vector3();
  let last: { x: number; y: number; time: number } | null = null;
  return (e: WheelEvent) => {
    const camera = controls.object;
    const still = last && last.x === e.clientX && last.y === e.clientY && e.timeStamp - last.time < SURFACE_KEPT;
    if (!still) {
      const depth = surfaceDepth(e.clientX, e.clientY);
      last = null;
      if (depth === null) return;
      camera.updateMatrixWorld();
      const rect = controls.domElement!.getBoundingClientRect();
      camera.getWorldDirection(forward);
      point.set(((e.clientX - rect.left) / rect.width) * 2 - 1, 1 - ((e.clientY - rect.top) / rect.height) * 2, 0.5).unproject(camera);
      const ahead = forward.dot(point) - forward.dot(camera.position);
      if (camera instanceof OrthographicCamera) point.addScaledVector(forward, depth - ahead);
      else point.sub(camera.position).multiplyScalar(depth / ahead).add(camera.position);
    }
    last = { x: e.clientX, y: e.clientY, time: e.timeStamp };
    orbitAtDepth(controls, camera.getWorldDirection(forward).dot(point) - forward.dot(camera.position));
  };
}

/**
 * Wheel gestures OrbitControls does not know. Shift + wheel (Shift + two-finger scroll on a trackpad) pans in screen
 * space instead of zooming. On macOS a trackpad's two-finger scroll orbits, as a right-drag of the same length would.
 * Listens in the capture phase on `host` so OrbitControls on the canvas never sees these events. Pinch arrives as
 * ctrlKey + wheel, and a mouse wheel as plain wheel events: both are left to OrbitControls to zoom, on the surface under
 * the cursor (`surfaceDepth`: its depth there in mm, null for none).
 */
export function attachWheelNavigation(
  host: HTMLElement,
  controls: ViewControls,
  onMove: () => void,
  isMac: boolean,
  surfaceDepth: (clientX: number, clientY: number) => number | null = () => null,
): () => void {
  const beforeZoom = zoomOnSurface(controls, surfaceDepth);
  const onWheel = (e: WheelEvent) => {
    const orbit = !e.ctrlKey && !e.shiftKey && isMac && isTrackpadScroll(e);
    if (e.ctrlKey || (!e.shiftKey && !orbit)) {
      beforeZoom(e);
      return;
    }
    e.preventDefault();
    e.stopImmediatePropagation();
    if (orbit) {
      // The fingers move against the scroll delta (natural scrolling); the scene follows them.
      const turn = (2 * Math.PI * controls.rotateSpeed) / controls.domElement!.clientHeight;
      controls.rotateLeft(-e.deltaX * turn);
      controls.rotateUp(-e.deltaY * turn);
    } else {
      const scale = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 100 : 1;
      // Some platforms turn a Shift + vertical scroll into deltaX, so both deltas are used as given.
      // Negated so the scene moves like scrolled content.
      controls.pan(-e.deltaX * scale, -e.deltaY * scale);
    }
    onMove();
  };
  host.addEventListener("wheel", onWheel, { capture: true, passive: false });
  return () => host.removeEventListener("wheel", onWheel, { capture: true });
}

/**
 * macOS: Option + left-drag pans, for a trackpad without a middle button. Each press sets what the left button does
 * before OrbitControls on the canvas sees it (capture phase on `host`); a press `onGizmo` claims stays the gizmo's.
 */
export function attachOptionDragPan(host: HTMLElement, controls: ViewControls, onGizmo: () => boolean): () => void {
  const onDown = (e: PointerEvent) => {
    controls.mouseButtons.LEFT = e.button === 0 && e.altKey && !onGizmo() ? MOUSE.PAN : null;
  };
  host.addEventListener("pointerdown", onDown, { capture: true });
  return () => host.removeEventListener("pointerdown", onDown, { capture: true });
}
