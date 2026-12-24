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
 * Refused, with the place in the file: a field that is not listed above, an
 * albedo or texture colour outside [0, 1], an object or picture without a
 * size, and a name that cannot be a file name.
 */
import { cross, lengthSq, lerp, normalize, sub, vec3, type Vec3 } from './vec3.js';
import type { Hittable } from './hittable.js';
import { HittableList } from './hittable.js';
import { BVHNode } from './bvh.js';
import { Sphere } from './geometry/sphere.js';
import { Rect, type RectPlane } from './geometry/rect.js';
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
import { Transform, type TransformOpts } from './geometry/transform.js';
import { loadObjTriangles } from './io/obj.js';
import { CheckerTexture, ImageTexture, SolidColor, type Texture } from './texture.js';
import { LightList, type LightPrimitive } from './lights.js';
import { ConstantEnvironment, EnvironmentMap, type EnvironmentLight } from './envlight.js';
import { skyBackground } from './sky.js';
import type { Background } from './integrator.js';
import type { ToneMapOp } from './png.js';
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

function fail(path: string, expected: string, got: unknown): never {
  throw new Error(`scene: ${path}: expected ${expected}, got ${JSON.stringify(got)}`);
}

function asObject(v: unknown, path: string): Record<string, unknown> {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) fail(path, 'an object', v);
  return v as Record<string, unknown>;
}

function asNumber(v: unknown, path: string): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) fail(path, 'a finite number', v);
  return v;
}

/** A count of samples, pixels or bounces: a fraction or 0 gives a wrong picture or none. */
function asPositiveInt(v: unknown, path: string): number {
  const n = asNumber(v, path);
  if (!Number.isInteger(n) || n < 1) fail(path, 'a positive integer', n);
  return n;
}

function asString(v: unknown, path: string): string {
  if (typeof v !== 'string') fail(path, 'a string', v);
  return v;
}

function asVec3(v: unknown, path: string): Vec3 {
  if (!Array.isArray(v) || v.length !== 3) fail(path, 'an [x, y, z] array', v);
  return vec3(asNumber(v[0], `${path}[0]`), asNumber(v[1], `${path}[1]`), asNumber(v[2], `${path}[2]`));
}

/** A physically meaningful index of refraction: finite and strictly positive. */
function asIor(v: unknown, path: string): number {
  const n = asNumber(v, path);
  if (n <= 0) fail(path, 'a positive index of refraction', n);
  return n;
}

function asVec2(v: unknown, path: string): [number, number] {
  if (!Array.isArray(v) || v.length !== 2) fail(path, 'an [a, b] array', v);
  return [asNumber(v[0], `${path}[0]`), asNumber(v[1], `${path}[1]`)];
}

/** Refuse a field that is not in the format: a misspelt one would be ignored in silence. */
function onlyFields(o: Record<string, unknown>, path: string, known: string): void {
  const names = known.split(' ');
  for (const key of Object.keys(o)) {
    if (!names.includes(key)) {
      throw new Error(`scene: ${path}.${key}: unknown field, expected one of ${names.join(' | ')}`);
    }
  }
}

/** A share of the arriving light: above 1 a surface would give back more than it gets. */
function asReflectance(v: unknown, path: string): Vec3 {
  const c = asVec3(v, path);
  [c.x, c.y, c.z].forEach((n, i) => {
    if (n < 0 || n > 1) fail(`${path}[${i}]`, 'a number in [0, 1]', n);
  });
  return c;
}

/** Every `max` must lie above its `min`; otherwise no ray can ever hit the object. */
function checkExtent(min: readonly number[], max: readonly number[], path: string): void {
  min.forEach((lo, i) => {
    if (!(max[i]! > lo)) fail(`${path}.max[${i}]`, `a number above min[${i}] (${lo})`, max[i]);
  });
}

function asNonZero(v: unknown, path: string): number {
  const n = asNumber(v, path);
  if (n === 0) fail(path, 'a number other than 0', n);
  return n;
}

/** The default output is `renders/<name>.png`, so the name must not lead anywhere else. */
function asFileName(v: unknown, path: string): string {
  const s = asString(v, path);
  if (/[/\\:\p{Cc}]/u.test(s)) fail(path, 'a name without / \\ : or control characters', s);
  return s;
}

function parseTexture(json: unknown, path: string): Texture {
  const t = asObject(json, path);
  const type = asString(t['type'], `${path}.type`);
  switch (type) {
    case 'solid':
      onlyFields(t, path, 'type color');
      return new SolidColor(asReflectance(t['color'], `${path}.color`));
    case 'checker': {
      onlyFields(t, path, 'type a b squares');
      const squares = t['squares'] === undefined ? 8 : asNonZero(t['squares'], `${path}.squares`);
      return new CheckerTexture(
        asReflectance(t['a'], `${path}.a`),
        asReflectance(t['b'], `${path}.b`),
        squares,
      );
    }
    case 'image': {
      onlyFields(t, path, 'type path');
      const file = asString(t['path'], `${path}.path`);
      return ImageTexture.fromPng(readFileSync(file));
    }
    default:
      fail(`${path}.type`, 'one of solid | checker | image', type);
  }
}

function parseMaterial(
  json: unknown,
  path: string,
  textures: ReadonlyMap<string, Texture>,
): Material {
  const m = asObject(json, path);
  const type = asString(m['type'], `${path}.type`);
  switch (type) {
    case 'lambertian':
      onlyFields(m, path, 'type albedo');
      return new Lambertian(asReflectance(m['albedo'], `${path}.albedo`));
    case 'textured_lambertian': {
      onlyFields(m, path, 'type texture');
      const texName = asString(m['texture'], `${path}.texture`);
      const tex = textures.get(texName);
      if (!tex) throw new Error(`scene: ${path}.texture: unknown texture "${texName}"`);
      return new TexturedLambertian(tex);
    }
    case 'metal': {
      onlyFields(m, path, 'type albedo roughness');
      const roughness = m['roughness'] === undefined ? 0 : asNumber(m['roughness'], `${path}.roughness`);
      if (roughness < 0 || roughness > 1) fail(`${path}.roughness`, 'a number in [0, 1]', roughness);
      return new Metal(asReflectance(m['albedo'], `${path}.albedo`), roughness);
    }
    case 'dielectric':
      onlyFields(m, path, 'type ior');
      return new Dielectric(asIor(m['ior'], `${path}.ior`));
    case 'rough_dielectric': {
      onlyFields(m, path, 'type ior roughness');
      const roughness = m['roughness'] === undefined ? 0.2 : asNumber(m['roughness'], `${path}.roughness`);
      if (roughness < 0 || roughness > 1) fail(`${path}.roughness`, 'a number in [0, 1]', roughness);
      return new GGXDielectric(asIor(m['ior'], `${path}.ior`), roughness);
    }
    case 'ggx': {
      onlyFields(m, path, 'type albedo roughness');
      const roughness = m['roughness'] === undefined ? 0.2 : asNumber(m['roughness'], `${path}.roughness`);
      if (roughness < 0 || roughness > 1) fail(`${path}.roughness`, 'a number in [0, 1]', roughness);
      return new GGXConductor(asReflectance(m['albedo'], `${path}.albedo`), roughness);
    }
    case 'emissive': {
      onlyFields(m, path, 'type color intensity');
      const intensity = m['intensity'] === undefined ? 1 : asNumber(m['intensity'], `${path}.intensity`);
      return new Emissive(asVec3(m['color'], `${path}.color`), intensity);
    }
    default:
      fail(
        `${path}.type`,
        'one of lambertian | textured_lambertian | metal | dielectric | rough_dielectric | ggx | emissive',
        type,
      );
  }
}

function parseObject(
  json: unknown,
  path: string,
  materials: ReadonlyMap<string, Material>,
): Hittable {
  const o = asObject(json, path);
  const type = asString(o['type'], `${path}.type`);
  // Material is resolved lazily so wrapper objects (transform) need not carry one.
  const mat = (): Material => {
    const name = asString(o['material'], `${path}.material`);
    const m = materials.get(name);
    if (!m) throw new Error(`scene: ${path}.material: unknown material "${name}"`);
    return m;
  };
  switch (type) {
    case 'sphere':
      onlyFields(o, path, 'type center radius material');
      // A negative radius is a sphere seen from inside: its normals point inwards.
      return new Sphere(asVec3(o['center'], `${path}.center`), asNonZero(o['radius'], `${path}.radius`), mat());
    case 'rect': {
      onlyFields(o, path, 'type plane min max k material');
      const plane = asString(o['plane'], `${path}.plane`);
      if (plane !== 'xy' && plane !== 'xz' && plane !== 'yz') {
        fail(`${path}.plane`, 'one of xy | xz | yz', plane);
      }
      const [a0, b0] = asVec2(o['min'], `${path}.min`);
      const [a1, b1] = asVec2(o['max'], `${path}.max`);
      checkExtent([a0, b0], [a1, b1], path);
      return new Rect(plane as RectPlane, a0, b0, a1, b1, asNumber(o['k'], `${path}.k`), mat());
    }
    case 'box': {
      onlyFields(o, path, 'type min max material');
      const min = asVec3(o['min'], `${path}.min`);
      const max = asVec3(o['max'], `${path}.max`);
      checkExtent([min.x, min.y, min.z], [max.x, max.y, max.z], path);
      return new Box(min, max, mat());
    }
    case 'triangle': {
      onlyFields(o, path, 'type v0 v1 v2 material');
      const v0 = asVec3(o['v0'], `${path}.v0`);
      const v1 = asVec3(o['v1'], `${path}.v1`);
      const v2 = asVec3(o['v2'], `${path}.v2`);
      const e1 = sub(v1, v0);
      const e2 = sub(v2, v0);
      // Relative to the edges, so that a tiny triangle passes and corners in line do not.
      if (!(lengthSq(cross(e1, e2)) > 1e-24 * lengthSq(e1) * lengthSq(e2))) {
        fail(path, 'a triangle whose corners are not in line', [o['v0'], o['v1'], o['v2']]);
      }
      return new Triangle(v0, v1, v2, mat());
    }
    case 'mesh': {
      onlyFields(o, path, 'type path material');
      const file = asString(o['path'], `${path}.path`);
      const tris = loadObjTriangles(readFileSync(file, 'utf8'), mat());
      return tris.length > 0 ? BVHNode.build(tris) : new HittableList([]);
    }
    case 'transform': {
      onlyFields(o, path, 'type object translate rotate scale');
      const child = parseObject(o['object'], `${path}.object`, materials);
      const opts: TransformOpts = {};
      if (o['translate'] !== undefined) opts.translate = asVec3(o['translate'], `${path}.translate`);
      if (o['rotate'] !== undefined) opts.rotate = asVec3(o['rotate'], `${path}.rotate`);
      if (o['scale'] !== undefined) {
        if (typeof o['scale'] === 'number') {
          opts.scale = asNonZero(o['scale'], `${path}.scale`);
        } else {
          opts.scale = asVec3(o['scale'], `${path}.scale`);
          [opts.scale.x, opts.scale.y, opts.scale.z].forEach((n, i) => asNonZero(n, `${path}.scale[${i}]`));
        }
      }
      return Transform.build(child, opts);
    }
    default:
      fail(`${path}.type`, 'one of sphere | rect | box | triangle | mesh | transform', type);
  }
}

function parseBackground(json: unknown, path: string): Background {
  if (json === undefined) {
    const black = vec3(0, 0, 0);
    return () => black;
  }
  if (Array.isArray(json)) {
    const c = asVec3(json, path);
    return () => c;
  }
  const b = asObject(json, path);
  const type = asString(b['type'], `${path}.type`);
  if (type === 'solid') {
    onlyFields(b, path, 'type color');
    const c = asVec3(b['color'], `${path}.color`);
    return () => c;
  }
  if (type === 'gradient') {
    onlyFields(b, path, 'type top bottom');
    const top = asVec3(b['top'], `${path}.top`);
    const bottom = asVec3(b['bottom'], `${path}.bottom`);
    return (r) => {
      const t = 0.5 * (normalize(r.dir).y + 1);
      return lerp(bottom, top, t);
    };
  }
  if (type === 'sky') {
    onlyFields(b, path, 'type sun sunColor sunIntensity sunAngle zenith horizon ground');
    return skyBackground({
      sunDirection: asVec3(b['sun'], `${path}.sun`),
      sunColor: b['sunColor'] === undefined ? vec3(1, 0.95, 0.85) : asVec3(b['sunColor'], `${path}.sunColor`),
      sunIntensity: b['sunIntensity'] === undefined ? 12 : asNumber(b['sunIntensity'], `${path}.sunIntensity`),
      sunAngularRadius: b['sunAngle'] === undefined ? 0.05 : asNumber(b['sunAngle'], `${path}.sunAngle`),
      zenith: b['zenith'] === undefined ? vec3(0.3, 0.5, 1) : asVec3(b['zenith'], `${path}.zenith`),
      horizon: b['horizon'] === undefined ? vec3(0.9, 0.9, 0.95) : asVec3(b['horizon'], `${path}.horizon`),
      ground: b['ground'] === undefined ? vec3(0.2, 0.2, 0.2) : asVec3(b['ground'], `${path}.ground`),
    });
  }
  fail(`${path}.type`, 'one of solid | gradient | sky', type);
}

function parseEnvironment(json: unknown, path: string): EnvironmentLight {
  const e = asObject(json, path);
  const type = asString(e['type'], `${path}.type`);
  const intensity = e['intensity'] === undefined ? 1 : asNumber(e['intensity'], `${path}.intensity`);
  if (intensity < 0) fail(`${path}.intensity`, 'a non-negative number', intensity);
  switch (type) {
    case 'image':
      onlyFields(e, path, 'type path intensity');
      return EnvironmentMap.fromHdr(readFileSync(asString(e['path'], `${path}.path`)), intensity);
    case 'constant':
      onlyFields(e, path, 'type color intensity');
      return new ConstantEnvironment(asVec3(e['color'], `${path}.color`), intensity);
    default:
      fail(`${path}.type`, 'one of image | constant', type);
  }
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
  const root = asObject(json, '$');
  onlyFields(root, '$', 'name camera background environment render textures materials objects');

  const cam = asObject(root['camera'], '$.camera');
  onlyFields(cam, '$.camera', 'position lookAt up vfov aperture focusDist');
  const camera: SceneCamera = {
    position: asVec3(cam['position'], '$.camera.position'),
    lookAt: asVec3(cam['lookAt'], '$.camera.lookAt'),
    up: cam['up'] === undefined ? vec3(0, 1, 0) : asVec3(cam['up'], '$.camera.up'),
    vfovDegrees: asNumber(cam['vfov'], '$.camera.vfov'),
    aperture: cam['aperture'] === undefined ? 0 : asNumber(cam['aperture'], '$.camera.aperture'),
    focusDist: cam['focusDist'] === undefined ? undefined : asNumber(cam['focusDist'], '$.camera.focusDist'),
  };

  // The environment doubles as the miss shader, so it excludes "background";
  // both being present would leave escaping rays with two sources of truth.
  const envJson = root['environment'];
  if (envJson !== undefined && root['background'] !== undefined) {
    throw new Error('scene: $.environment: cannot be combined with $.background');
  }
  const environment = envJson === undefined ? undefined : parseEnvironment(envJson, '$.environment');
  const background: Background = environment
    ? (r) => environment.radiance(r.dir)
    : parseBackground(root['background'], '$.background');

  const rd = root['render'] === undefined ? {} : asObject(root['render'], '$.render');
  onlyFields(rd, '$.render', 'width height spp maxDepth seed toneMapping exposure');
  const tone = rd['toneMapping'];
  if (tone !== undefined && tone !== 'linear' && tone !== 'reinhard' && tone !== 'aces') {
    fail('$.render.toneMapping', 'one of linear | reinhard | aces', tone);
  }
  const defaults: SceneRenderDefaults = {
    width: rd['width'] === undefined ? 480 : asPositiveInt(rd['width'], '$.render.width'),
    height: rd['height'] === undefined ? 360 : asPositiveInt(rd['height'], '$.render.height'),
    spp: rd['spp'] === undefined ? 64 : asPositiveInt(rd['spp'], '$.render.spp'),
    maxDepth: rd['maxDepth'] === undefined ? 32 : asPositiveInt(rd['maxDepth'], '$.render.maxDepth'),
    seed: rd['seed'] === undefined ? 1 : asNumber(rd['seed'], '$.render.seed'),
    toneMapping: (tone as ToneMapOp | undefined) ?? 'linear',
    exposure: rd['exposure'] === undefined ? 1 : asNumber(rd['exposure'], '$.render.exposure'),
  };

  const textures = new Map<string, Texture>();
  const texJson = asObject(root['textures'] ?? {}, '$.textures');
  for (const [name, tj] of Object.entries(texJson)) {
    textures.set(name, parseTexture(tj, `$.textures.${name}`));
  }

  const materials = new Map<string, Material>();
  const matsJson = asObject(root['materials'] ?? {}, '$.materials');
  for (const [name, matJson] of Object.entries(matsJson)) {
    materials.set(name, parseMaterial(matJson, `$.materials.${name}`, textures));
  }

  const objsJson = root['objects'];
  if (!Array.isArray(objsJson)) fail('$.objects', 'an array', objsJson);
  const objects = objsJson.map((o, i) => parseObject(o, `$.objects[${i}]`, materials));

  const world: Hittable = objects.length > 0 ? BVHNode.build(objects) : new HittableList([]);

  // Emissive rects and spheres double as importance-sampled lights for NEE;
  // a declared environment joins them as one more mixture component.
  const lights = objects.filter(
    (o): o is LightPrimitive =>
      (o instanceof Rect || o instanceof Sphere) && o.material instanceof Emissive,
  );

  return {
    name: root['name'] === undefined ? 'scene' : asFileName(root['name'], '$.name'),
    camera,
    background,
    world,
    lights: new LightList(lights, environment),
    objectCount: objects.length,
    defaults,
  };
}
