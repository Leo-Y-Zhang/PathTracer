/**
 * JSON scene format. Schema (all vectors are [x, y, z] arrays):
 *
 * {
 *   "name": "cornell",                        // optional
 *   "camera": {
 *     "position": [x,y,z], "lookAt": [x,y,z],
 *     "up": [0,1,0],                          // optional, default +Y
 *     "vfov": 40,                             // vertical FOV, degrees
 *     "aperture": 0.0,                        // optional lens diameter
 *     "focusDist": 10                         // optional, default |lookAt-position|
 *   },
 *   "background": [r,g,b]                     // solid colour, or:
 *              | { "type": "solid", "color": [r,g,b] }
 *              | { "type": "gradient", "top": [r,g,b], "bottom": [r,g,b] }
 *              | { "type": "sky", "sun": [x,y,z],  // direction to the sun; the rest optional
 *                  "sunColor": [r,g,b], "sunIntensity": 12, "sunAngle": 0.05,  // radians
 *                  "zenith": [r,g,b], "horizon": [r,g,b], "ground": [r,g,b] },
 *   "environment":                            // NEE-sampled light + miss shader
 *       { "type": "image", "path": "sky.hdr", "intensity": 1 }   // equirect .hdr
 *     | { "type": "constant", "color": [r,g,b], "intensity": 1 },
 *     // mutually exclusive with "background": the environment IS the background
 *   "render": { "width": 480, "height": 360, "spp": 256,
 *               "maxDepth": 32, "seed": 7,    // optional defaults for the CLI
 *               "toneMapping": "linear"|"reinhard"|"aces", "exposure": 1 },
 *   "textures": {                             // optional
 *     "name": { "type": "solid", "color": [r,g,b] }
 *           | { "type": "checker", "a": [r,g,b], "b": [r,g,b], "squares": 8 }
 *           | { "type": "image", "path": "texture.png" }
 *   },
 *   "materials": {
 *     "name": { "type": "lambertian", "albedo": [r,g,b] }
 *           | { "type": "textured_lambertian", "texture": "name" }
 *           | { "type": "metal", "albedo": [r,g,b], "roughness": 0.1 }
 *           | { "type": "dielectric", "ior": 1.5 }
 *           | { "type": "rough_dielectric", "ior": 1.5, "roughness": 0.4 }
 *           | { "type": "ggx", "albedo": [r,g,b], "roughness": 0.2 }
 *           | { "type": "emissive", "color": [r,g,b], "intensity": 15 }
 *   },
 *   "objects": [
 *     { "type": "sphere", "center": [x,y,z], "radius": r, "material": "name" },
 *     { "type": "rect", "plane": "xy"|"xz"|"yz", "min": [a,b], "max": [a,b],
 *       "k": value, "material": "name" },
 *     { "type": "box", "min": [x,y,z], "max": [x,y,z], "material": "name" },
 *     { "type": "triangle", "v0": [x,y,z], "v1": [x,y,z], "v2": [x,y,z],
 *       "material": "name" },
 *     { "type": "mesh", "path": "model.obj", "material": "name" },
 *     { "type": "transform", "object": { ...any object... },  // the rest optional
 *       "translate": [x,y,z], "rotate": [x,y,z],              // degrees, X then Y then Z
 *       "scale": s or [x,y,z] }
 *   ]
 * }
 *
 * Paths are relative to the directory the renderer runs in.
 *
 * `src/scene-fields.ts` holds the lawful range of every field, and every field
 * is read through it: an unknown field or a value out of range is refused with
 * its place in the file. Refused here is what one field cannot tell: a `max`
 * not above its `min`, corners in line, a mesh without a face, a camera that
 * looks at itself or along its own `up`, and a thing scaled up too far.
 */
import { cross, lengthSq, lerp, normalize, sub, vec3, type Vec3 } from './vec3.js';
import type { Hittable } from './hittable.js';
import { HittableList } from './hittable.js';
import { BVHNode } from './bvh.js';
import { Sphere } from './geometry/sphere.js';
import { Rect } from './geometry/rect.js';
import { Box } from './geometry/box.js';
import { Triangle } from './geometry/triangle.js';
import {
  Dielectric,
  Emissive,
  GGXConductor,
  GGXDielectric,
  Lambertian,
  Metal,
  TexturedLambertian,
  type Material,
} from './materials.js';
import { Camera } from './camera.js';
import { Transform } from './geometry/transform.js';
import { loadObjTriangles } from './io/obj.js';
import { CheckerTexture, ImageTexture, SolidColor, type Texture } from './texture.js';
import { LightList, type LightPrimitive } from './lights.js';
import { ConstantEnvironment, EnvironmentMap, type EnvironmentLight } from './envlight.js';
import { skyBackground } from './sky.js';
import type { Background } from './integrator.js';
import type { ToneMapOp } from './png.js';
import { FIELDS, REACH, asObject, check, fail, read, readTyped } from './scene-fields.js';
import { readFileSync } from 'node:fs';

export interface SceneCamera {
  position: Vec3;
  lookAt: Vec3;
  up: Vec3;
  vfovDegrees: number;
  aperture: number;
  focusDist: number | undefined;
}

export interface SceneRenderDefaults {
  width: number;
  height: number;
  spp: number;
  maxDepth: number;
  seed: number;
  toneMapping: ToneMapOp;
  exposure: number;
}

export interface SceneDescription {
  name: string;
  camera: SceneCamera;
  background: Background;
  /** BVH over all objects (brute-force list when the scene is empty). */
  world: Hittable;
  /** Emissive rects/spheres + optional environment, for next-event estimation. */
  lights: LightList;
  objectCount: number;
  defaults: SceneRenderDefaults;
}

/** Load a file that the scene names; what is wrong with it is told with the place in the scene. */
function fromFile<T>(file: string, path: string, load: (bytes: Buffer) => T): T {
  try {
    return load(readFileSync(file));
  } catch (err) {
    throw new Error(`scene: ${path}: ${err instanceof Error ? err.message : String(err)}`, { cause: err });
  }
}

/** Every `max` must lie above its `min`; otherwise no ray can ever hit the object. */
function checkExtent(min: readonly number[], max: readonly number[], path: string): void {
  min.forEach((lo, i) => {
    if (!(max[i]! > lo)) fail(`${path}.max[${i}]`, `a number above min[${i}] (${lo})`, max[i]);
  });
}

/** The largest coordinate of a thing. */
function reach(thing: Hittable): number {
  const { min, max } = thing.boundingBox();
  return Math.max(...[min.x, min.y, min.z, max.x, max.y, max.z].map(Math.abs));
}

/** False for a triangle with its corners in line. Relative to its edges, so that a tiny one passes. */
function hasArea(v0: Vec3, v1: Vec3, v2: Vec3): boolean {
  const e1 = sub(v1, v0);
  const e2 = sub(v2, v0);
  return lengthSq(cross(e1, e2)) > 1e-24 * lengthSq(e1) * lengthSq(e2);
}

function parseTexture(json: unknown, path: string): Texture {
  const t = readTyped(json, path, FIELDS.textures);
  switch (t.type) {
    case 'solid':
      return new SolidColor(t.color);
    case 'checker':
      return new CheckerTexture(t.a, t.b, t.squares ?? 8);
    case 'image':
      return fromFile(t.path, `${path}.path`, (bytes) => ImageTexture.fromPng(bytes));
  }
}

function parseMaterial(
  json: unknown,
  path: string,
  textures: ReadonlyMap<string, Texture>,
): Material {
  const m = readTyped(json, path, FIELDS.materials);
  switch (m.type) {
    case 'lambertian':
      return new Lambertian(m.albedo);
    case 'textured_lambertian': {
      const tex = textures.get(m.texture);
      if (!tex) throw new Error(`scene: ${path}.texture: unknown texture "${m.texture}"`);
      return new TexturedLambertian(tex);
    }
    case 'metal':
      return new Metal(m.albedo, m.roughness ?? 0);
    case 'dielectric':
      return new Dielectric(m.ior);
    case 'rough_dielectric':
      return new GGXDielectric(m.ior, m.roughness ?? 0.2);
    case 'ggx':
      return new GGXConductor(m.albedo, m.roughness ?? 0.2);
    case 'emissive':
      return new Emissive(m.color, m.intensity ?? 1);
  }
}

function parseObject(
  json: unknown,
  path: string,
  materials: ReadonlyMap<string, Material>,
): Hittable {
  const o = readTyped(json, path, FIELDS.objects);
  if (o.type === 'transform') {
    const child = parseObject(o.object, `${path}.object`, materials);
    const moved = Transform.build(child, {
      translate: o.translate ?? vec3(0, 0, 0),
      rotate: o.rotate ?? vec3(0, 0, 0),
      scale: o.scale ?? 1,
    });
    // Two lawful numbers can still take a thing to where no ray hits it any more. A wall may have been that large before,
    // and of a thing below 1e-4 the box tells nothing: the boxes of flat things are padded by that much.
    const before = reach(child);
    const far = reach(moved);
    if (before > 2e-4 && before <= REACH && !(far <= REACH)) {
      fail(path, `an object that stays within ${REACH} of the origin after the transform`, far);
    }
    return moved;
  }
  const material = materials.get(o.material);
  if (!material) throw new Error(`scene: ${path}.material: unknown material "${o.material}"`);
  switch (o.type) {
    case 'sphere':
      return new Sphere(o.center, o.radius, material);
    case 'rect':
      checkExtent(o.min, o.max, path);
      return new Rect(o.plane, o.min[0], o.min[1], o.max[0], o.max[1], o.k, material);
    case 'box':
      checkExtent([o.min.x, o.min.y, o.min.z], [o.max.x, o.max.y, o.max.z], path);
      return new Box(o.min, o.max, material);
    case 'triangle':
      if (!hasArea(o.v0, o.v1, o.v2)) {
        fail(path, 'a triangle whose corners are not in line', [o.v0, o.v1, o.v2]);
      }
      return new Triangle(o.v0, o.v1, o.v2, material);
    case 'mesh': {
      const place = `${path}.path`;
      const tris = fromFile(o.path, place, (bytes) => loadObjTriangles(bytes.toString('utf8'), material));
      if (!tris.some((t) => hasArea(t.v0, t.v1, t.v2))) {
        fail(place, 'an OBJ file with at least one face that has an area', o.path);
      }
      return BVHNode.build(tris);
    }
  }
}

function parseBackground(json: unknown, path: string): Background {
  if (json === undefined) {
    const black = vec3(0, 0, 0);
    return () => black;
  }
  if (Array.isArray(json)) {
    // [r,g,b] is short for a solid colour, so the same row holds.
    const c = check(FIELDS.background.solid.color, json, path);
    return () => c;
  }
  const b = readTyped(json, path, FIELDS.background);
  switch (b.type) {
    case 'solid':
      return () => b.color;
    case 'gradient':
      return (r) => {
        const t = 0.5 * (normalize(r.dir).y + 1);
        return lerp(b.bottom, b.top, t);
      };
    case 'sky':
      return skyBackground({
        sunDirection: b.sun,
        sunColor: b.sunColor ?? vec3(1, 0.95, 0.85),
        sunIntensity: b.sunIntensity ?? 12,
        sunAngularRadius: b.sunAngle ?? 0.05,
        zenith: b.zenith ?? vec3(0.3, 0.5, 1),
        horizon: b.horizon ?? vec3(0.9, 0.9, 0.95),
        ground: b.ground ?? vec3(0.2, 0.2, 0.2),
      });
  }
}

function parseEnvironment(json: unknown, path: string): EnvironmentLight {
  const e = readTyped(json, path, FIELDS.environment);
  const intensity = e.intensity ?? 1;
  switch (e.type) {
    case 'image':
      return fromFile(e.path, `${path}.path`, (bytes) => EnvironmentMap.fromHdr(bytes, intensity));
    case 'constant':
      return new ConstantEnvironment(e.color, intensity);
  }
}

function parseCamera(json: unknown, path: string): SceneCamera {
  const c = read(json, path, FIELDS.camera);
  const up = c.up ?? vec3(0, 1, 0);
  const view = sub(c.position, c.lookAt);
  if (!(lengthSq(view) > 0)) fail(`${path}.lookAt`, 'a point other than the position', c.lookAt);
  if (!(lengthSq(cross(up, view)) > 1e-24 * lengthSq(up) * lengthSq(view))) {
    fail(`${path}.up`, 'a direction across the line of sight', up);
  }
  return {
    position: c.position,
    lookAt: c.lookAt,
    up,
    vfovDegrees: c.vfov,
    aperture: c.aperture ?? 0,
    focusDist: c.focusDist,
  };
}

/** Build a Camera for a parsed scene at the target output dimensions. */
export function cameraFor(scene: SceneDescription, width: number, height: number): Camera {
  return new Camera({
    position: scene.camera.position,
    lookAt: scene.camera.lookAt,
    up: scene.camera.up,
    vfovDegrees: scene.camera.vfovDegrees,
    aspect: width / height,
    aperture: scene.camera.aperture,
    ...(scene.camera.focusDist !== undefined ? { focusDist: scene.camera.focusDist } : {}),
  });
}

export function parseScene(json: unknown): SceneDescription {
  const root = read(json, '$', FIELDS.scene);
  const camera = parseCamera(root.camera, '$.camera');

  // The environment doubles as the miss shader, so it excludes "background";
  // both being present would leave escaping rays with two sources of truth.
  if (root.environment !== undefined && root.background !== undefined) {
    throw new Error('scene: $.environment: cannot be combined with $.background');
  }
  const environment =
    root.environment === undefined ? undefined : parseEnvironment(root.environment, '$.environment');
  const background: Background = environment
    ? (r) => environment.radiance(r.dir)
    : parseBackground(root.background, '$.background');

  const rd = read(root.render === undefined ? {} : root.render, '$.render', FIELDS.render);
  const defaults: SceneRenderDefaults = {
    width: rd.width ?? 480,
    height: rd.height ?? 360,
    spp: rd.spp ?? 64,
    maxDepth: rd.maxDepth ?? 32,
    seed: rd.seed ?? 1,
    toneMapping: rd.toneMapping ?? 'linear',
    exposure: rd.exposure ?? 1,
  };

  const textures = new Map<string, Texture>();
  for (const [name, tj] of Object.entries(asObject(root.textures ?? {}, '$.textures'))) {
    textures.set(name, parseTexture(tj, `$.textures.${name}`));
  }

  const materials = new Map<string, Material>();
  for (const [name, matJson] of Object.entries(asObject(root.materials ?? {}, '$.materials'))) {
    materials.set(name, parseMaterial(matJson, `$.materials.${name}`, textures));
  }

  if (!Array.isArray(root.objects)) fail('$.objects', 'an array', root.objects);
  const objects = root.objects.map((o, i) => parseObject(o, `$.objects[${i}]`, materials));

  const world: Hittable = objects.length > 0 ? BVHNode.build(objects) : new HittableList([]);

  // Emissive rects and spheres double as importance-sampled lights for NEE;
  // a declared environment joins them as one more mixture component.
  const lights = objects.filter(
    (o): o is LightPrimitive =>
      (o instanceof Rect || o instanceof Sphere) && o.material instanceof Emissive,
  );

  return {
    name: root.name ?? 'scene',
    camera,
    background,
    world,
    lights: new LightList(lights, environment),
    objectCount: objects.length,
    defaults,
  };
}
