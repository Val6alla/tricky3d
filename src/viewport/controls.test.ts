import { Box3, BoxGeometry, Mesh, MOUSE, Raycaster, Sphere, Vector2, Vector3 } from "three";
import { describe, expect, it } from "vitest";
import { applyView, createCameras, fitView, FOV, PRESETS, rayFromCamera, readView, setAspect, zoomLimits, type ViewCamera } from "./cameras";
import { attachOptionDragPan, attachWheelNavigation, createControls, isTrackpadScroll, type ScrollAction } from "./controls";
import { worldPerPixel } from "./gizmoMath";
import { fitClipPlanes } from "./scene";

const TAN_HALF_FOV = Math.tan((FOV * Math.PI) / 360);
const W = 800;
const H = 600;

/** Just enough of a canvas for OrbitControls; `fire` sends an event to its listeners. */
function fakeCanvas(width = W, height = H) {
  const listeners = new Map<string, (e: unknown) => void>();
  const root = { addEventListener() {}, removeEventListener() {} };
  const canvas = {
    style: {},
    clientWidth: width,
    clientHeight: height,
    addEventListener: (type: string, fn: (e: unknown) => void) => listeners.set(type, fn),
    removeEventListener() {},
    ownerDocument: root,
    getRootNode: () => root,
    getBoundingClientRect: () => ({ left: 0, top: 0, width, height }),
  };
  return { canvas: canvas as unknown as HTMLCanvasElement, fire: (type: string, e: object) => listeners.get(type)?.(e) };
}

function cameras() {
  const all = createCameras();
  setAspect(all, W / H);
  return all;
}

const wheel = (deltaY: number, clientX: number, clientY: number) => ({ deltaY, deltaMode: 0, clientX, clientY, ctrlKey: false, preventDefault() {} });

/** Controls on `camera` (aspect set), looking at A in iso from the distance of a 20 mm half-height. */
function setUp(camera: ViewCamera) {
  const { canvas, fire } = fakeCanvas();
  const controls = createControls(camera, canvas);
  Object.assign(controls, zoomLimits(300));
  applyView(camera, { target: new Vector3(100, 100, 10), ...PRESETS.iso, halfHeight: 20 }, controls.target);
  controls.update();
  camera.updateMatrixWorld();
  let changes = 0;
  controls.addEventListener("change", () => changes++);
  return { controls, fire, changes: () => changes };
}

describe("createControls, orthographic wheel zoom", () => {
  it("keeps the camera at the distance of its zoom, and the point under the cursor in place", () => {
    const camera = cameras().orthographic;
    const { controls, fire, changes } = setUp(camera);
    // The world point under the cursor at (200, 150) px.
    const under = new Vector3((200 / W) * 2 - 1, -(150 / H) * 2 + 1, 0).unproject(camera);

    for (let i = 0; i < 5; i++) fire("wheel", wheel(300, 200, 150));
    expect(changes()).toBe(5);
    const { halfHeight } = readView(camera, controls.target);
    // Each 300-unit step zooms out by 1 / 0.95³.
    expect(halfHeight).toBeCloseTo(20 / Math.pow(0.95, 15), 9);
    expect(camera.position.distanceTo(controls.target)).toBeCloseTo(halfHeight / TAN_HALF_FOV, 6);
    // The target stays on the line of sight.
    const toTarget = controls.target.clone().sub(camera.position).normalize();
    expect(toTarget.distanceTo(camera.getWorldDirection(new Vector3()))).toBeLessThan(1e-9);
    // Zoom to cursor: the same point is still under the cursor.
    camera.updateMatrixWorld();
    const p = under.clone().project(camera);
    expect(p.x).toBeCloseTo((200 / W) * 2 - 1, 9);
    expect(p.y).toBeCloseTo(-(150 / H) * 2 + 1, 9);

    // The move is recorded as the controls' own: nothing changed, so no further event.
    controls.update();
    expect(changes()).toBe(5);
  });

  it("leaves the perspective camera to OrbitControls", () => {
    const camera = cameras().perspective;
    const { controls, fire } = setUp(camera);
    const before = camera.position.distanceTo(controls.target);
    fire("wheel", wheel(300, W / 2, H / 2));
    // Zooming out at the centre moves the camera straight back by the wheel's factor.
    expect(camera.position.distanceTo(controls.target) / before).toBeCloseTo(1 / Math.pow(0.95, 3), 9);
  });
});

describe("isTrackpadScroll", () => {
  const scroll = (e: Partial<{ deltaX: number; deltaY: number; deltaMode: number; wheelDeltaX: number; wheelDeltaY: number }>) =>
    isTrackpadScroll({ deltaX: 0, deltaY: 0, deltaMode: 0, ...e });

  /** As WebKit on macOS reports a wheel: `lines` is NSEvent.deltaY (16.16 fixed point), the delta 40 × that. */
  const wheel = (lines: number) => {
    const fixed = Math.round(lines * 65536) / 65536;
    return { deltaY: -fixed * 40, wheelDeltaY: Math.trunc(fixed * 120) };
  };

  it("tells a trackpad's two-finger scroll by its whole points", () => {
    for (const points of [1, 2, 3, 5, 7, 10, 24, 39, 41, 130]) {
      expect(scroll({ deltaY: points, wheelDeltaY: -3 * points })).toBe(true);
      expect(scroll({ deltaY: -points, wheelDeltaY: 3 * points })).toBe(true);
    }
    // The legacy value is cut to whole units.
    expect(scroll({ deltaY: 0.5, wheelDeltaY: -1 })).toBe(true);
    expect(scroll({ deltaX: 3, deltaY: 40, wheelDeltaX: -9, wheelDeltaY: -120 })).toBe(true);
    expect(scroll({ deltaX: -7, wheelDeltaX: 21, wheelDeltaY: 0 })).toBe(true);
  });

  it("leaves a mouse wheel's notches to zoom", () => {
    // WebKit on macOS: the legacy value is -3 × the delta here too.
    expect(wheel(0.1)).toEqual({ deltaY: -4.000244140625, wheelDeltaY: 12 });
    for (const lines of [0.1, 0.2, 0.3, 0.7, 0.9, 1, 1.3, 2, 2.6, 3.4, 5, 9.1, 17.7]) {
      expect(scroll(wheel(lines))).toBe(false);
      expect(scroll(wheel(-lines))).toBe(false);
    }
    // Chromium: a notch is 120 legacy units, whatever the accelerated delta.
    expect(scroll({ deltaY: 4.000244140625, wheelDeltaY: -120 })).toBe(false);
    expect(scroll({ deltaY: -12, wheelDeltaY: 360 })).toBe(false);
    // Lines or pages only come from a wheel.
    expect(scroll({ deltaY: 3, deltaMode: 1, wheelDeltaY: -9 })).toBe(false);
    // Without the legacy fields only a sideways scroll counts.
    expect(scroll({ deltaY: 100 })).toBe(false);
    expect(scroll({ deltaX: 5 })).toBe(true);
  });
});

/** A host element that keeps its capture listeners, for attachWheelNavigation and attachOptionDragPan. */
function fakeHost() {
  const listeners = new Map<string, (e: unknown) => void>();
  const host = {
    addEventListener: (type: string, fn: (e: unknown) => void) => listeners.set(type, fn),
    removeEventListener: (type: string) => listeners.delete(type),
  };
  return { host: host as unknown as HTMLElement, fire: (type: string, e: object) => listeners.get(type)?.(e) };
}

/** A wheel event that records whether it was taken. */
function wheelEvent(e: Partial<WheelEvent> & { wheelDeltaX?: number; wheelDeltaY?: number }) {
  const event = { deltaX: 0, deltaY: 0, deltaMode: 0, ctrlKey: false, shiftKey: false, taken: false, ...e };
  return Object.assign(event, {
    preventDefault() {
      event.taken = true;
    },
    stopImmediatePropagation() {},
  });
}

describe("attachWheelNavigation", () => {
  const trackpad = { deltaX: -30, deltaY: 12, wheelDeltaX: 90, wheelDeltaY: -36 };

  function navigate(isMac: boolean, action?: ScrollAction) {
    const camera = cameras().perspective;
    const { controls } = setUp(camera);
    const { host, fire } = fakeHost();
    let moves = 0;
    attachWheelNavigation(host, controls, () => moves++, isMac, undefined, action && (() => action));
    const offset = () => camera.position.clone().sub(controls.target);
    return { controls, fire, offset, moves: () => moves };
  }

  it("orbits on a Mac trackpad's two-finger scroll, as far as a right-drag of the same length", () => {
    const { controls, fire, offset, moves } = navigate(true);
    const before = offset();
    const target = controls.target.clone();
    const e = wheelEvent(trackpad);
    fire("wheel", e);
    expect(e.taken).toBe(true);
    expect(moves()).toBe(1);
    const after = offset();
    // The target and the distance stay; the view turned by 2π × 30 / 600 about the vertical axis.
    expect(controls.target.distanceTo(target)).toBe(0);
    expect(after.length()).toBeCloseTo(before.length(), 9);
    const azimuth = (v: Vector3) => Math.atan2(v.y, v.x);
    const turned = azimuth(after) - azimuth(before);
    expect(Math.abs(Math.abs(turned) - (2 * Math.PI * 30) / H)).toBeLessThan(1e-9);
    expect(after.z).not.toBeCloseTo(before.z, 6);
  });

  it("leaves a mouse wheel, a pinch and other platforms' trackpads to zoom", () => {
    const mac = navigate(true);
    const wheel = wheelEvent({ deltaY: 4.000244140625, wheelDeltaY: -120 });
    const pinch = wheelEvent({ ...trackpad, ctrlKey: true });
    mac.fire("wheel", wheel);
    mac.fire("wheel", pinch);
    expect([wheel.taken, pinch.taken, mac.moves()]).toEqual([false, false, 0]);

    const windows = navigate(false);
    const e = wheelEvent(trackpad);
    windows.fire("wheel", e);
    expect([e.taken, windows.moves()]).toEqual([false, 0]);
  });

  it("keeps to what a scroll began as", () => {
    const mac = navigate(true);
    // A swipe that passes exactly 40 points, then a pause and a wheel notch.
    mac.fire("wheel", wheelEvent({ deltaY: 3, wheelDeltaY: -9, timeStamp: 1000 }));
    mac.fire("wheel", wheelEvent({ deltaY: 40, wheelDeltaY: -120, timeStamp: 1016 }));
    expect(mac.moves()).toBe(2);
    mac.fire("wheel", wheelEvent({ deltaY: 4.000244140625, wheelDeltaY: -12, timeStamp: 1300 }));
    expect(mac.moves()).toBe(2);
  });

  /** Fires `deltas` one frame apart, as WebKit reports them, and says how many turned the view. */
  function scrolls(deltas: number[], axis: "X" | "Y" = "Y") {
    const mac = navigate(true);
    deltas.forEach((d, i) =>
      mac.fire("wheel", wheelEvent({ [`delta${axis}`]: d, [`wheelDelta${axis}`]: Math.trunc(-3 * d), timeStamp: 1000 + 16 * i })),
    );
    return mac.moves();
  }

  it("turns the view through a trackpad's slow start and its glide after the fingers lift", () => {
    expect(scrolls([1, 1, 2, 1, 3, 5])).toBe(6);
    // The glide passes whole lines (120, 80, 40) and dies out point by point.
    expect(scrolls([18, 64, 120, 80, 40, 21, 9, 3, 1, 1])).toBe(10);
  });

  it("zooms through a whole spin of a mouse wheel, upright or sideways", () => {
    const line = (lines: number) => (Math.round(lines * 65536) / 65536) * 40;
    const spin = [0.1, 0.4, 1, 3.7, 12.2, 17.7, 5, 0.6].map(line);
    expect(scrolls(spin)).toBe(0);
    expect(scrolls(spin.map((d) => -d))).toBe(0);
    expect(scrolls(spin, "X")).toBe(0);
    const mac = navigate(true);
    mac.fire("wheel", wheelEvent({ deltaY: 3, deltaMode: 1, timeStamp: 1000 }));
    expect(mac.moves()).toBe(0);
  });

  it("does what Settings says when it is not automatic", () => {
    const notch = { deltaY: 4.000244140625, wheelDeltaY: -12 };
    const zooms = navigate(true, "zoom");
    zooms.fire("wheel", wheelEvent(trackpad));
    zooms.fire("wheel", wheelEvent(notch));
    expect(zooms.moves()).toBe(0);
    const orbits = navigate(true, "orbit");
    orbits.fire("wheel", wheelEvent(trackpad));
    orbits.fire("wheel", wheelEvent(notch));
    expect(orbits.moves()).toBe(2);
    // Pinching still zooms.
    orbits.fire("wheel", wheelEvent({ ...trackpad, ctrlKey: true }));
    expect(orbits.moves()).toBe(2);
  });

  it("pans on Shift + scroll everywhere", () => {
    for (const isMac of [true, false]) {
      const { controls, fire, offset, moves } = navigate(isMac);
      const before = offset();
      const target = controls.target.clone();
      const e = wheelEvent({ ...trackpad, shiftKey: true });
      fire("wheel", e);
      expect(e.taken).toBe(true);
      expect(moves()).toBe(1);
      expect(controls.target.distanceTo(target)).toBeGreaterThan(0);
      expect(offset().distanceTo(before)).toBeLessThan(1e-9);
    }
  });
});

describe("attachOptionDragPan", () => {
  it("makes an Option + left-drag pan, unless the gizmo takes the press", () => {
    const { controls } = setUp(cameras().perspective);
    const { host, fire } = fakeHost();
    let onGizmo = false;
    attachOptionDragPan(host, controls, () => onGizmo);
    fire("pointerdown", { button: 0, altKey: true });
    expect(controls.mouseButtons.LEFT).toBe(MOUSE.PAN);
    // The next plain press is a click again.
    fire("pointerdown", { button: 0, altKey: false });
    expect(controls.mouseButtons.LEFT).toBeNull();
    onGizmo = true;
    fire("pointerdown", { button: 0, altKey: true });
    expect(controls.mouseButtons.LEFT).toBeNull();
    // Right-drag still orbits.
    expect(controls.mouseButtons.RIGHT).toBe(MOUSE.ROTATE);
  });
});

describe("wheel zoom on a long part", () => {
  const VIEW = [1600, 900] as const;
  const box = new Mesh(new BoxGeometry(600, 90, 120));
  box.position.set(300, 45, 60);
  box.updateMatrixWorld();
  const SPOTS: [string, Vector3][] = [
    ["near corner", new Vector3(599, 0, 119)],
    ["far end", new Vector3(1, 0, 60)],
    ["far deck", new Vector3(10, 80, 120)],
    ["middle of the near side", new Vector3(300, 0, 60)],
  ];

  /** Fits the box, puts the cursor on `spot`, turns the wheel in 200 notches; the pixels 0.05 mm covers there then. */
  function zoomIn(kind: "perspective" | "orthographic", spot: Vector3, readDepth: boolean) {
    const all = createCameras();
    setAspect(all, VIEW[0] / VIEW[1]);
    const camera = all[kind];
    const { canvas, fire } = fakeCanvas(...VIEW);
    const controls = createControls(camera, canvas);
    const sphere = new Box3().setFromObject(box).getBoundingSphere(new Sphere());
    const { minDistance, maxDistance, minZoom, maxZoom } = zoomLimits(sphere.radius);
    Object.assign(controls, { minDistance, maxDistance, minZoom, maxZoom });
    applyView(camera, fitView({ min: [0, 0, 0], max: [600, 90, 120] }, PRESETS.iso, VIEW[0] / VIEW[1], kind === "orthographic"), controls.target);
    controls.update();
    camera.updateMatrixWorld();
    const at = spot.clone().project(camera);
    const [clientX, clientY] = [((at.x + 1) / 2) * VIEW[0], ((1 - at.y) / 2) * VIEW[1]];
    let reads = 0;
    // The box's depth under the cursor, as the GPU gives it in the app.
    const depth = (x: number, y: number) => {
      reads++;
      const ray = new Raycaster();
      rayFromCamera(ray, new Vector2((x / VIEW[0]) * 2 - 1, 1 - (y / VIEW[1]) * 2), camera);
      const hit = ray.intersectObject(box)[0];
      return hit ? hit.point.clone().sub(camera.position).dot(camera.getWorldDirection(new Vector3())) : null;
    };
    const { host, fire: fireHost } = fakeHost();
    attachWheelNavigation(host, controls, () => {}, false, readDepth ? depth : undefined);
    for (let i = 0; i < 200; i++) {
      const event = { ...wheel(-100, clientX, clientY), deltaX: 0, shiftKey: false, timeStamp: i * 50 };
      fireHost("wheel", event);
      fire("wheel", event);
      camera.updateMatrixWorld();
    }
    fitClipPlanes(camera, sphere, camera.position.distanceTo(controls.target));
    camera.updateMatrixWorld();
    const ahead = spot.clone().sub(camera.position).dot(camera.getWorldDirection(new Vector3()));
    return { pixels: 0.05 / worldPerPixel(camera, spot, VIEW[1]), ahead, onScreen: spot.clone().project(camera), at, reads, near: camera.near };
  }

  it.each(SPOTS)("comes close enough for a 0.05 mm detail in both views: %s", (_name, spot) => {
    for (const kind of ["perspective", "orthographic"] as const) {
      const end = zoomIn(kind, spot, true);
      expect(end.pixels).toBeGreaterThanOrEqual(10);
      expect(end.ahead).toBeGreaterThan(Math.max(0, end.near));
      // Still under the cursor, and drawn: between the near and the far plane.
      expect(end.onScreen.x).toBeCloseTo(end.at.x, 3);
      expect(end.onScreen.y).toBeCloseTo(end.at.y, 3);
      expect(Math.abs(end.onScreen.z)).toBeLessThan(1);
      // One look at the surface serves the whole gesture.
      expect(end.reads).toBe(1);
    }
  });

  it("stopped far short of it while the orbit point stayed in the middle of the part", () => {
    expect(zoomIn("perspective", SPOTS[1][1], false).pixels).toBeLessThan(10);
  });
});
