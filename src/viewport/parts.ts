import {
  BackSide,
  Box3,
  BufferAttribute,
  BufferGeometry,
  DoubleSide,
  FrontSide,
  Group,
  LineBasicMaterial,
  LineSegments,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  Plane,
  RepeatWrapping,
  SRGBColorSpace,
  Texture,
  type Material,
  type Object3D,
  type Side,
} from "three";
import { isBoxCut, type PlaneSpec } from "../clip";
import { lightCopy } from "../lod/copies";
import { partBounds } from "../mesh";
import { cachedProblemEdges } from "../meshCache";
import type { MeshData, Part, Shading } from "../store";
import { featureEdgePositions, problemEdgePositions } from "./edges";
import { bitmapOf, flatColours, NO_PICTURE, showsColours, type Paint, type PictureFile } from "../texture/paint";
import type { VpTheme } from "./theme";

const TRANSPARENT_OPACITY = 0.35;
/** Opacity of the clipped-away part of a part when "Transparent cuts" is on. */
export const GHOST_OPACITY = 0.14;
const FEATURE_EDGE_ANGLE = 20;
/** Opacity of the parts a mode dims (PartsLook.dimOthers). */
const DIMMED_OPACITY = 0.25;
/**
 * Render order of dimmed parts: after everything the repair layer draws (up to 9), so a dimmed part in front of the
 * working copy blends over its wireframe and highlight lines too.
 */
const DIMMED_ORDER = 20;

/** How much of the selection colour is added to a selected part that shows the colours of its file. */
const SELECTED_GLOW = 0.05;

/** No-build zones: see-through red. */
const ZONE_COLOR = "#d64541";

/** GPU-side data derived from one MeshData, shared by every part that uses it. */
interface GeometryEntry {
  mesh: MeshData;
  surface: BufferGeometry;
  openEdges: BufferGeometry;
  featureEdges: BufferGeometry | null;
  /** Its triangles with a picture, by picture, and the others (Part.paint). */
  skins: { picture: PictureFile; geometry: BufferGeometry }[];
  rest: BufferGeometry | null;
  users: number;
}

interface PartView {
  part: Part;
  entry: GeometryEntry;
  /** The triangle colours `entry` is drawn with: the part's, while they show. */
  colors?: Uint8Array;
  /** The triangles with a picture, one mesh per picture. */
  skins: Mesh<BufferGeometry, MeshStandardMaterial>[];
  /** Its lighter copy, when it has one to draw with (src/lod/copies.ts). */
  light: GeometryEntry | null;
  lightColors?: Uint8Array;
  root: Group;
  front: Mesh<BufferGeometry, MeshStandardMaterial>;
  back: Mesh<BufferGeometry, MeshStandardMaterial>;
  wire: Mesh<BufferGeometry, MeshBasicMaterial>;
  openEdges: LineSegments<BufferGeometry, LineBasicMaterial>;
  featureEdges: LineSegments<BufferGeometry, LineBasicMaterial> | null;
  /** Never drawn; double-sided so clicks hit inner faces too. */
  pick: Mesh;
  /** The clipped-away region, drawn faintly for "Transparent cuts". Created the first time it is shown. */
  ghost: Mesh<BufferGeometry, MeshStandardMaterial> | null;
  /** The inside shows as red back faces; see showsRedInside. */
  redInside: boolean;
}

/**
 * How a mode changes the drawing. Repair mode hides its part (the repair layer draws its working copy) and dims the
 * rest; Boolean operations draws its two lists green and red and dims the rest.
 */
export interface PartsLook {
  /** Not drawn here. */
  hidden: string | null;
  /** More parts not drawn here (mesh compare draws both compared parts itself). */
  hiddenMore?: ReadonlySet<string>;
  /** Parts drawn in these colours instead of their own or the selection colour. */
  colors: ReadonlyMap<string, string>;
  /** Every other drawn part is dimmed: see-through and without edges. */
  dimOthers: boolean;
  /** Parts drawn as they are (their own colours, per triangle too) and never dimmed: Manipulate mesh's stand-in. */
  keep?: ReadonlySet<string>;
  /** Parts drawn with every triangle's edges over their surface (Manipulate mesh's Highlight triangles). */
  wire?: ReadonlySet<string>;
  /** The parts a click can hit; null for every drawn part. */
  pickable: ReadonlySet<string> | null;
}

export const PLAIN_LOOK: PartsLook = { hidden: null, colors: new Map(), dimOthers: false, pickable: null };

export interface PartsLayer {
  group: Group;
  /** Brings the scene in line with the store and the mode's look. Cheap to call: unchanged parts only get their materials re-set. */
  sync(parts: Part[], selection: string[], shading: Shading, look: PartsLook): void;
  applyTheme(theme: VpTheme): void;
  /** The view is moving: parts at Automatic level of detail draw their lighter copy. True when that changed the drawing. */
  setMoving(moving: boolean): boolean;
  /** Raycast targets for the visible, pickable parts; `userData.partId` names the part. */
  pickTargets(): Object3D[];
  /**
   * For pictures of parts: `show` draws only the parts named, plainly (own colours, no selection, no cuts), and gives
   * their world box; `end` puts the drawing back as it was.
   */
  portraits(): { show(ids: readonly string[]): Box3; end(): void };
  /** Union of the drawn parts' world boxes (loose for rotated parts). Empty when none are drawn. */
  visibleBox(out: Box3): Box3;
  /**
   * Clips every part drawing (surfaces, red back faces, wireframe, edges) with world-space `planes`,
   * which keep the points where dot(normal, p) + constant >= 0. With `ghost`, the removed region is drawn
   * faintly. Parts added later get the same clipping. The planes are copied.
   */
  setClipping(planes: readonly PlaneSpec[], ghost: boolean): void;
  /**
   * Lets another layer clip like the parts: calls `listener` now and after every setClipping with the planes in
   * three.js form, the same planes negated (with clipIntersection they keep the removed region, for a ghost), and
   * whether the removed region is drawn as a ghost. The two arrays are edited in place, so a material that holds
   * them follows every later change by itself. Returns the function that stops the calls.
   */
  watchClipping(listener: (planes: Plane[], ghostPlanes: Plane[], ghost: boolean) => void): () => void;
  dispose(): void;
}

/** A part surface's material: flat shaded, pushed back a little so edges drawn on it do not z-fight. */
export const surfaceMaterial = (side: Side) =>
  new MeshStandardMaterial({
    side,
    flatShading: true,
    roughness: 0.8,
    metalness: 0,
    // Pushes surfaces back a little so edges drawn on them do not z-fight.
    polygonOffset: true,
    polygonOffsetFactor: 1,
    polygonOffsetUnits: 1,
  });

export function createPartsLayer(theme: VpTheme): PartsLayer {
  const group = new Group();
  const views = new Map<string, PartView>();
  // Keyed by MeshData so duplicates and transform-only updates reuse one geometry. Entries outlive
  // their GPU buffers while the MeshData is alive (an undo can bring the part back). A part with a colour per
  // triangle has a geometry of its own, keyed by its colours.
  const entries = new WeakMap<MeshData, GeometryEntry>();
  const painted = new WeakMap<Uint8Array, GeometryEntry>();
  const textures = new Map<PictureFile, { texture: Texture; users: number }>();
  const shared = {
    back: surfaceMaterial(BackSide),
    /** Back faces of see-through parts while a plane cuts them, so the cut shows red there too. */
    backSeeThrough: surfaceMaterial(BackSide),
    openEdge: new LineBasicMaterial(),
    featureEdge: new LineBasicMaterial(),
    pick: new MeshBasicMaterial({ side: DoubleSide }),
  };
  const state = { theme, selection: new Set<string>(), shading: "shaded" as Shading, look: PLAIN_LOOK, moving: false };
  const scratch = new Box3();
  const clipWatchers = new Set<(planes: Plane[], ghostPlanes: Plane[], ghost: boolean) => void>();
  // Every clipped material holds one of these two arrays, so setClipping() edits them in place.
  // three.js re-reads them each frame and recompiles a shader by itself when the plane count changes.
  const clip = {
    planes: [] as Plane[],
    /** The planes negated, with clipIntersection: keeps exactly the union of the removed half-spaces. */
    ghostPlanes: [] as Plane[],
    ghost: false,
    /** The planes as given, to test part boxes against. */
    specs: [] as PlaneSpec[],
  };
  for (const material of [shared.back, shared.backSeeThrough, shared.openEdge, shared.featureEdge]) {
    material.clippingPlanes = clip.planes;
  }
  setTransparent(shared.backSeeThrough, true);

  /** `bare`: a lighter copy, whose problem edges are never drawn (the part's own are). */
  function acquire(mesh: MeshData, colors?: Uint8Array, bare = false, paint?: Paint): GeometryEntry {
    const problems = () => (bare ? new Float32Array(0) : (cachedProblemEdges(mesh) ?? problemEdgePositions(mesh.positions, mesh.indices)));
    if (colors) {
      let entry = painted.get(colors);
      if (!entry) {
        const edges = problems();
        const surface = paintedSurface(mesh, colors);
        entry = { mesh, surface, openEdges: segmentGeometry(edges), featureEdges: null, ...skinsOf(surface, paint), users: 0 };
        painted.set(colors, entry);
      }
      entry.users++;
      return entry;
    }
    let entry = entries.get(mesh);
    if (!entry) {
      // The attributes wrap the store's typed arrays directly; nothing is copied.
      const surface = new BufferGeometry();
      surface.setAttribute("position", new BufferAttribute(mesh.positions, 3));
      surface.setIndex(new BufferAttribute(mesh.indices, 1));
      surface.computeBoundingBox();
      surface.computeBoundingSphere();
      // Imported meshes arrive with their problem edges from Rust; computing them here would stall big imports.
      const edges = problems();
      const openEdges = segmentGeometry(edges);
      entry = { mesh, surface, openEdges, featureEdges: null, skins: [], rest: null, users: 0 };
      entries.set(mesh, entry);
    }
    entry.users++;
    return entry;
  }

  function release(entry: GeometryEntry) {
    entry.users--;
    if (entry.users > 0) return;
    // Frees GPU buffers only; three.js re-uploads them if the geometry is used again.
    entry.surface.dispose();
    entry.openEdges.dispose();
    entry.featureEdges?.dispose();
    entry.rest?.dispose();
    for (const s of entry.skins) s.geometry.dispose();
  }

  function takeTexture(picture: PictureFile): Texture {
    let held = textures.get(picture);
    if (!held) {
      const texture = new Texture(bitmapOf(picture));
      texture.colorSpace = SRGBColorSpace;
      texture.wrapS = texture.wrapT = RepeatWrapping;
      // The bitmap is stored bottom row first already.
      texture.flipY = false;
      texture.needsUpdate = true;
      textures.set(picture, (held = { texture, users: 0 }));
    }
    held.users++;
    return held.texture;
  }

  function dropSkins(view: PartView) {
    view.skins.forEach((skin, i) => {
      view.root.remove(skin);
      skin.material.dispose();
      const held = textures.get(view.entry.skins[i].picture);
      if (held && --held.users === 0) {
        held.texture.dispose();
        textures.delete(view.entry.skins[i].picture);
      }
    });
    view.skins = [];
  }

  function makeSkins(view: PartView) {
    view.skins = view.entry.skins.map(({ picture, geometry }) => {
      const material = surfaceMaterial(FrontSide);
      material.map = takeTexture(picture);
      material.clippingPlanes = clip.planes;
      const skin = new Mesh(geometry, material);
      skin.matrixAutoUpdate = false;
      view.root.add(skin);
      return skin;
    });
  }

  function createView(part: Part): PartView {
    const colors = showsColours(part) ? flatColours(part) : undefined;
    const entry = acquire(part.mesh, colors, false, part.paint);
    const root = new Group();
    root.matrixAutoUpdate = false;
    const front = new Mesh(entry.surface, surfaceMaterial(FrontSide));
    front.material.clippingPlanes = clip.planes;
    const back = new Mesh(entry.surface, shared.back);
    const wire = new Mesh(entry.surface, new MeshBasicMaterial({ wireframe: true, clippingPlanes: clip.planes }));
    const openEdges = new LineSegments(entry.openEdges, shared.openEdge);
    openEdges.renderOrder = 1; // drawn over feature edges along the same segment
    const pick = new Mesh(entry.surface, shared.pick);
    pick.visible = false;
    pick.userData.partId = part.id;
    for (const child of [front, back, wire, openEdges, pick]) child.matrixAutoUpdate = false;
    root.add(front, back, wire, openEdges, pick);
    group.add(root);
    const view: PartView = { part, entry, colors, skins: [], light: null, root, front, back, wire, openEdges, featureEdges: null, pick, ghost: null, redInside: true };
    makeSkins(view);
    return view;
  }

  function swapMesh(view: PartView, part: Part, colors?: Uint8Array) {
    const entry = acquire(part.mesh, colors, false, part.paint);
    dropSkins(view);
    release(view.entry);
    view.entry = entry;
    view.colors = colors;
    makeSkins(view);
    view.pick.geometry = entry.surface;
    view.openEdges.geometry = entry.openEdges;
  }

  /** What the part is drawn with now: its lighter copy at a level below 100%, at Automatic only while the view moves. */
  const drawnEntry = (view: PartView) => (view.light && (view.part.lod !== "auto" || state.moving) ? view.light : view.entry);

  /** Points the drawings at drawnEntry(); clicks (`pick`) always hit the part itself. */
  function applyLevel(view: PartView) {
    const copy = lightCopy(view.part);
    if (copy?.mesh !== view.light?.mesh || copy?.colors !== view.lightColors) {
      const light = copy && acquire(copy.mesh, copy.colors, true);
      if (view.light) release(view.light);
      view.light = light;
      view.lightColors = copy?.colors;
    }
    const drawn = drawnEntry(view);
    const { surface } = drawn;
    // Triangles with a picture are drawn by the skins; everything is drawn plain in a mode's own colour.
    const skinned = drawn.skins.length > 0 && !state.look.colors.has(view.part.id);
    view.front.geometry = skinned ? drawn.rest! : surface;
    for (const skin of view.skins) skin.visible = skinned;
    for (const m of [view.back, view.wire, view.ghost]) if (m) m.geometry = surface;
  }

  /** Feature edges are costly on big meshes, so they are built the first time "shaded-edges" needs them. */
  function showFeatureEdges(view: PartView) {
    const entry = drawnEntry(view);
    entry.featureEdges ??= segmentGeometry(featureEdgePositions(entry.mesh.positions, entry.mesh.indices, FEATURE_EDGE_ANGLE));
    if (view.featureEdges) {
      view.featureEdges.geometry = entry.featureEdges;
      return;
    }
    const lines = new LineSegments(entry.featureEdges, shared.featureEdge);
    lines.matrixAutoUpdate = false;
    view.root.add(lines);
    view.featureEdges = lines;
  }

  // A part with its own triangle colours shows them as they are (white multiplies by 1), selected or not: the
  // selection colour would turn blue into black. Its glow, its brackets and its row in the tree show that it is selected.
  const colorOf = (part: Part) =>
    state.look.colors.get(part.id) ?? (showsColours(part) ? "#ffffff" : state.selection.has(part.id) ? state.theme.selected : part.color);
  const glows = (part: Part) => state.selection.has(part.id) && showsColours(part) && !state.look.colors.has(part.id);
  /** A part the mode does not draw in its own colours, while it dims the others. */
  const isDimmed = (part: Part) => state.look.dimOthers && !state.look.colors.has(part.id) && !state.look.keep?.has(part.id);
  const isSeeThrough = (part: Part) => part.transparent || !!part.zone || isDimmed(part);

  /**
   * A see-through part shows its far walls in its own colour rather than as red back faces, except while
   * a plane cuts it (leaves part of its world box on the removed side): then its back faces turn
   * see-through red so the cut stays visible. The box is cached per Part object, so a slider drag only
   * checks box corners; hidden parts are skipped rather than measured.
   */
  function showsRedInside(part: Part): boolean {
    return !isSeeThrough(part) || (clip.specs.length > 0 && part.visible && isBoxCut(clip.specs, partBounds(part)));
  }

  /** Shows or hides the ghost of the clipped-away region, creating it on first use. */
  function applyGhost(view: PartView) {
    const shown = clip.ghost && clip.planes.length > 0;
    if (!shown && !view.ghost) return;
    if (!view.ghost) {
      const ghost = new Mesh(
        drawnEntry(view).surface,
        new MeshStandardMaterial({
          side: DoubleSide,
          flatShading: true,
          roughness: 0.8,
          metalness: 0,
          transparent: true,
          opacity: GHOST_OPACITY,
          depthWrite: false,
          clippingPlanes: clip.ghostPlanes,
          clipIntersection: true,
        }),
      );
      ghost.matrixAutoUpdate = false;
      view.root.add(ghost);
      view.ghost = ghost;
    }
    view.ghost.visible = shown;
    view.ghost.material.color.set(colorOf(view.part));
    setWireframe(view.ghost.material, state.shading === "wireframe");
  }

  function applyPart(view: PartView, part: Part) {
    const colors = showsColours(part) ? flatColours(part) : undefined;
    if (part.mesh !== view.part.mesh || colors !== view.colors) swapMesh(view, part, colors);
    setVertexColors(view.front.material, !!colors && !state.look.colors.has(part.id));
    view.part = part;
    applyLevel(view);
    view.root.matrix.fromArray(part.matrix);
    view.root.matrixWorldNeedsUpdate = true;
    view.root.visible = part.visible && part.id !== state.look.hidden && !state.look.hiddenMore?.has(part.id);

    const color = part.zone && !state.selection.has(part.id) && !state.look.colors.has(part.id) ? ZONE_COLOR : colorOf(part);
    const dimmed = isDimmed(part);
    const seeThrough = isSeeThrough(part);
    const opacity = dimmed ? DIMMED_OPACITY : TRANSPARENT_OPACITY;
    const fronts = [view.front, ...view.skins];
    for (const f of fronts) {
      f.material.color.set(color);
      f.material.emissive.set(glows(part) ? state.theme.selected : "#000000");
      f.material.emissiveIntensity = SELECTED_GLOW;
    }
    view.wire.material.color.set(color);
    for (const f of fronts) setTransparent(f.material, seeThrough, opacity);
    setTransparent(view.wire.material, seeThrough, opacity);
    view.redInside = showsRedInside(part);
    for (const f of fronts) setSide(f.material, view.redInside ? FrontSide : DoubleSide);
    view.back.material = seeThrough ? shared.backSeeThrough : shared.back;
    // See-through back faces are blended before any see-through front face, so far walls sit behind near ones.
    view.back.renderOrder = dimmed ? DIMMED_ORDER - 1 : seeThrough ? -1 : 0;
    for (const m of [...fronts, view.wire]) m.renderOrder = dimmed ? DIMMED_ORDER : 0;

    const shaded = state.shading !== "wireframe";
    view.front.visible = shaded;
    for (const skin of view.skins) skin.visible &&= shaded;
    view.back.visible = shaded && view.redInside;
    view.wire.visible = !shaded || !!state.look.wire?.has(part.id);
    // Dimmed parts are only context for the mode: their problem and feature edges stay out of the way.
    view.openEdges.visible = !dimmed;
    const edges = state.shading === "shaded-edges" && !dimmed;
    if (edges) showFeatureEdges(view);
    if (view.featureEdges) view.featureEdges.visible = edges;
    applyGhost(view);
  }

  function removeView(view: PartView) {
    group.remove(view.root);
    dropSkins(view);
    view.front.material.dispose();
    view.wire.material.dispose();
    view.ghost?.material.dispose();
    release(view.entry);
    if (view.light) release(view.light);
  }

  function applyTheme(t: VpTheme) {
    state.theme = t;
    shared.back.color.set(t.backface);
    shared.backSeeThrough.color.set(t.backface);
    shared.openEdge.color.set(t.openEdge);
    shared.featureEdge.color.set(t.edge);
    for (const view of views.values()) applyPart(view, view.part);
  }
  applyTheme(theme);

  return {
    group,
    applyTheme,

    sync(parts, selection, shading, look) {
      state.selection = new Set(selection);
      state.shading = shading;
      state.look = look;
      const seen = new Set<string>();
      for (const part of parts) {
        seen.add(part.id);
        let view = views.get(part.id);
        if (!view) {
          view = createView(part);
          views.set(part.id, view);
        }
        applyPart(view, part);
      }
      for (const [id, view] of views) {
        if (seen.has(id)) continue;
        removeView(view);
        views.delete(id);
      }
    },

    setMoving(moving) {
      if (moving === state.moving) return false;
      state.moving = moving;
      const auto = [...views.values()].filter((v) => v.light && v.part.lod === "auto");
      for (const view of auto) applyPart(view, view.part);
      return auto.length > 0;
    },

    pickTargets() {
      const out: Object3D[] = [];
      const pickable = state.look.pickable;
      for (const view of views.values()) if (view.root.visible && (!pickable || pickable.has(view.part.id))) out.push(view.pick);
      return out;
    },

    portraits() {
      const before = { ...state };
      const cuts = clip.planes.splice(0);
      Object.assign(state, { selection: new Set<string>(), shading: "shaded" as Shading, look: PLAIN_LOOK });
      return {
        show(ids) {
          for (const view of views.values()) view.root.visible = false;
          const box = new Box3();
          for (const id of ids) {
            const view = views.get(id);
            if (!view) continue;
            applyPart(view, view.part);
            view.root.visible = true;
            view.openEdges.visible = false;
            if (view.entry.surface.boundingBox) box.union(scratch.copy(view.entry.surface.boundingBox).applyMatrix4(view.root.matrix));
          }
          return box;
        },
        end() {
          Object.assign(state, before);
          clip.planes.push(...cuts);
          for (const view of views.values()) applyPart(view, view.part);
        },
      };
    },

    visibleBox(out) {
      out.makeEmpty();
      for (const view of views.values()) {
        const box = view.entry.surface.boundingBox;
        if (!view.root.visible || !box) continue;
        out.union(scratch.copy(box).applyMatrix4(view.root.matrix));
      }
      return out;
    },

    setClipping(planes, ghost) {
      clip.specs = [...planes];
      copyPlanes(clip.planes, planes, false);
      copyPlanes(clip.ghostPlanes, planes, true);
      clip.ghost = ghost;
      // A see-through part that a plane starts or stops cutting changes how it draws its back faces.
      for (const view of views.values()) {
        if (showsRedInside(view.part) !== view.redInside) applyPart(view, view.part);
        else applyGhost(view);
      }
      for (const listener of clipWatchers) listener(clip.planes, clip.ghostPlanes, clip.ghost);
    },

    watchClipping(listener) {
      clipWatchers.add(listener);
      listener(clip.planes, clip.ghostPlanes, clip.ghost);
      return () => clipWatchers.delete(listener);
    },

    dispose() {
      clipWatchers.clear();
      for (const view of views.values()) removeView(view);
      views.clear();
      for (const material of Object.values(shared)) material.dispose();
    },
  };
}

/** `surface`'s triangles (paintedSurface) split by the picture they have; nothing to split without pictures to draw. */
function skinsOf(surface: BufferGeometry, paint: Paint | undefined): Pick<GeometryEntry, "skins" | "rest"> {
  const drawable = (paint?.pictures ?? []).map((p) => bitmapOf(p) !== undefined);
  if (!paint || !drawable.includes(true)) return { skins: [], rest: null };
  const position = surface.getAttribute("position").array as Float32Array;
  const triangles: number[][] = paint.pictures.map(() => []);
  const others: number[] = [];
  paint.picture.forEach((k, t) => (k !== NO_PICTURE && drawable[k] ? triangles[k] : others).push(t));
  const skins = triangles.flatMap((list, k) => {
    if (list.length === 0) return [];
    const points = new Float32Array(9 * list.length);
    const uv = new Float32Array(6 * list.length);
    list.forEach((t, i) => {
      points.set(position.subarray(9 * t, 9 * t + 9), 9 * i);
      uv.set(paint.uv.subarray(6 * t, 6 * t + 6), 6 * i);
    });
    const geometry = segmentGeometry(points);
    geometry.setAttribute("uv", new BufferAttribute(uv, 2));
    geometry.boundingBox = surface.boundingBox;
    geometry.boundingSphere = surface.boundingSphere;
    return [{ picture: paint.pictures[k], geometry }];
  });
  if (skins.length === 0) return { skins, rest: null };
  const rest = new BufferGeometry();
  rest.setAttribute("position", surface.getAttribute("position"));
  rest.setAttribute("color", surface.getAttribute("color"));
  rest.setIndex(new BufferAttribute(Uint32Array.from(others.flatMap((t) => [3 * t, 3 * t + 1, 3 * t + 2])), 1));
  rest.boundingBox = surface.boundingBox;
  rest.boundingSphere = surface.boundingSphere;
  return { skins, rest };
}

/** A colour byte as the light it stands for (sRGB): vertex colours are given to three.js that way. */
const LIGHT = Float32Array.from({ length: 256 }, (_, i) => {
  const c = i / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
});

/** The mesh's triangles one by one, each corner coloured with its triangle's r, g, b bytes. */
export function paintedSurface(mesh: MeshData, colors: Uint8Array): BufferGeometry {
  const { positions, indices } = mesh;
  const corners = new Float32Array(indices.length * 3);
  const rgb = new Float32Array(indices.length * 3);
  for (let i = 0; i < indices.length; i++) {
    const v = indices[i] * 3;
    corners[i * 3] = positions[v];
    corners[i * 3 + 1] = positions[v + 1];
    corners[i * 3 + 2] = positions[v + 2];
    const t = Math.floor(i / 3) * 3;
    rgb[i * 3] = LIGHT[colors[t]];
    rgb[i * 3 + 1] = LIGHT[colors[t + 1]];
    rgb[i * 3 + 2] = LIGHT[colors[t + 2]];
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new BufferAttribute(corners, 3));
  geometry.setAttribute("color", new BufferAttribute(rgb, 3));
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  return geometry;
}

export function setVertexColors(material: MeshStandardMaterial, on: boolean) {
  if (material.vertexColors === on) return;
  material.vertexColors = on;
  material.needsUpdate = true;
}

/** Line-segment geometry over pairs of points (x, y, z, x, y, z, ...). */
function segmentGeometry(positions: Float32Array): BufferGeometry {
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new BufferAttribute(positions, 3));
  return geometry;
}

function setTransparent(material: Material, transparent: boolean, opacity = TRANSPARENT_OPACITY) {
  // Opacity is a uniform: changing it needs no new shader.
  material.opacity = transparent ? opacity : 1;
  if (material.transparent === transparent) return;
  material.transparent = transparent;
  material.depthWrite = !transparent;
  material.needsUpdate = true;
}

function setWireframe(material: Material & { wireframe: boolean }, wireframe: boolean) {
  if (material.wireframe === wireframe) return;
  material.wireframe = wireframe;
  material.needsUpdate = true; // flat shading is compiled in only for surfaces
}

/** Makes `out` the three.js form of `planes` (negated when asked), reusing its Plane objects. */
function copyPlanes(out: Plane[], planes: readonly PlaneSpec[], negate: boolean) {
  out.length = planes.length;
  for (let i = 0; i < planes.length; i++) {
    const plane = (out[i] ??= new Plane());
    plane.normal.fromArray(planes[i].normal);
    plane.constant = planes[i].constant;
    if (negate) plane.negate();
  }
}

function setSide(material: Material, side: Side) {
  if (material.side === side) return;
  material.side = side;
  material.needsUpdate = true;
}
