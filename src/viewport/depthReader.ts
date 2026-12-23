// How far the surface under one pixel is, read from the GPU: the surfaces are drawn again into a single pixel, clipped as
// they are on screen. A ray through a part of millions of triangles would take far longer than that.
import { Color, DoubleSide, Matrix4, Mesh, Scene, ShaderMaterial, WebGLRenderTarget, type BufferGeometry, type Material, type Object3D, type WebGLRenderer } from "three";
import type { ViewCamera } from "./cameras";

export interface DepthReader {
  /**
   * The depth in mm along the view direction of the nearest of `targets` (meshes in the scene) drawn at canvas pixel
   * (x, y) of a `width` × `height` view, or null where there is none.
   */
  depthAt(camera: ViewCamera, targets: readonly Object3D[], width: number, height: number, x: number, y: number): number | null;
  dispose(): void;
}

/** The depth between the near and far planes as red, green and blue (24 bits); alpha 1 marks a surface. */
const vertexShader = `
#include <clipping_planes_pars_vertex>
varying float vDepth;
void main() {
  vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * mvPosition;
  vDepth = -mvPosition.z;
  #include <clipping_planes_vertex>
}`;
const fragmentShader = `
#include <clipping_planes_pars_fragment>
uniform float near;
uniform float far;
varying float vDepth;
void main() {
  #include <clipping_planes_fragment>
  float d = clamp((vDepth - near) / (far - near), 0.0, 1.0) * 16777215.0;
  float r = floor(d / 65536.0);
  float g = floor((d - r * 65536.0) / 256.0);
  gl_FragColor = vec4(r, g, floor(d - r * 65536.0 - g * 256.0), 255.0) / 255.0;
}`;

/** The depth a pixel of the shader above stands for; null for a pixel without a surface. */
export function unpackDepth([r, g, b, a]: ArrayLike<number> & Iterable<number>, near: number, far: number): number | null {
  return a === 0 ? null : near + ((r * 65536 + g * 256 + b) / 16777215) * (far - near);
}

export function createDepthReader(renderer: WebGLRenderer): DepthReader {
  const target = new WebGLRenderTarget(1, 1);
  const material = new ShaderMaterial({ vertexShader, fragmentShader, side: DoubleSide, clipping: true, uniforms: { near: { value: 0 }, far: { value: 1 } } });
  const scene = new Scene();
  const pixel = new Uint8Array(4);
  const clear = new Color();
  const identity = new Matrix4();

  return {
    depthAt(camera, targets, width, height, x, y) {
      const drawn = targets.filter((o): o is Mesh<BufferGeometry, Material> => o instanceof Mesh && !Array.isArray(o.material));
      if (drawn.length === 0 || !width || !height) return null;
      scene.clear();
      for (const from of drawn) {
        const copy = new Mesh(from.geometry, material);
        copy.matrixAutoUpdate = false;
        copy.matrix.copy(from.matrixWorld ?? identity);
        scene.add(copy);
      }
      // Every surface on screen is cut by the same planes.
      material.clippingPlanes = drawn[0].material.clippingPlanes;
      material.uniforms.near.value = camera.near;
      material.uniforms.far.value = camera.far;
      const before = renderer.getRenderTarget();
      renderer.getClearColor(clear);
      const alpha = renderer.getClearAlpha();
      camera.setViewOffset(width, height, Math.floor(x), Math.floor(y), 1, 1);
      renderer.setRenderTarget(target);
      renderer.setClearColor(0, 0);
      renderer.clear();
      renderer.render(scene, camera);
      renderer.readRenderTargetPixels(target, 0, 0, 1, 1, pixel);
      renderer.setRenderTarget(before);
      renderer.setClearColor(clear, alpha);
      camera.clearViewOffset();
      scene.clear();
      return unpackDepth(pixel, camera.near, camera.far);
    },
    dispose() {
      target.dispose();
      material.dispose();
    },
  };
}
