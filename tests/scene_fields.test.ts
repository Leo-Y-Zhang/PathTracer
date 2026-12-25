/**
 * Walks the table of `src/scene-fields.ts`: every field of a scene at both ends
 * of its range, one step outside, and with values that are no number at all.
 * At the ends the light must also come out as a number, so that the table says
 * where the renderer works and not only what the parser lets through.
 */
import { afterAll, describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { encodeHdr } from '../src/hdr.js';
import { trace } from '../src/integrator.js';
import { encodePng } from '../src/png.js';
import { pixelRng } from '../src/rng.js';
import { cameraFor, parseScene } from '../src/scene.js';
import { FIELDS, type Field, type Fields } from '../src/scene-fields.js';

type Json = Record<string, unknown>;

const dir = mkdtempSync(join(tmpdir(), 'pathtracer-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const file = (name: string, bytes: Uint8Array | string): string => {
  writeFileSync(join(dir, name), bytes);
  return join(dir, name);
};
const hdr = file('sky.hdr', encodeHdr(8, 4, new Float64Array(8 * 4 * 3).fill(0.5)));
const white = file('white.hdr', encodeHdr(8, 4, new Float64Array(8 * 4 * 3).fill(1)));
const png = file('texture.png', encodePng(1, 1, new Uint8Array([200, 100, 50])));
const obj = file('model.obj', 'v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n');

const ball = { type: 'sphere', center: [0, 0, 0], radius: 1, material: 'm' };
const speck = { type: 'triangle', v0: [1e-30, 0, 0], v1: [0, 1e-30, 0], v2: [0, 0, 1e-30], material: 'm' };
const base: Json = {
  camera: { position: [1, 2, 5], lookAt: [0, 0, 0], vfov: 40 },
  materials: { m: { type: 'lambertian', albedo: [0.5, 0.5, 0.5] } },
  objects: [ball],
};

/** One lawful example of every part of a scene, with every field that the part may have. */
const EXAMPLES: Record<string, Json | Record<string, Json>> = {
  scene: { name: 'a', background: [1, 1, 1], environment: undefined, render: {}, textures: {}, ...base, objects: [] },
  camera: { position: [1, 2, 5], lookAt: [0, 0, 0], up: [1, 2, 1], vfov: 40, aperture: 0.1, focusDist: 5 },
  render: { width: 8, height: 6, spp: 1, maxDepth: 8, seed: 1, toneMapping: 'aces', exposure: 1 },
  background: {
    solid: { color: [1, 1, 1] },
    gradient: { top: [1, 1, 1], bottom: [0, 0, 0] },
    sky: {
      sun: [0, 1, 0],
      sunColor: [1, 1, 1],
      sunIntensity: 12,
      sunAngle: 0.05,
      zenith: [0, 0, 1],
      horizon: [1, 1, 1],
      ground: [0, 0, 0],
    },
  },
  environment: { image: { path: hdr, intensity: 1 }, constant: { color: [1, 1, 1], intensity: 1 } },
  textures: {
    solid: { color: [1, 0, 0] },
    checker: { a: [0, 0, 0], b: [1, 1, 1], squares: 8 },
    image: { path: png },
  },
  materials: {
    lambertian: { albedo: [0.5, 0.5, 0.5] },
    textured_lambertian: { texture: 't' },
    metal: { albedo: [0.5, 0.5, 0.5], roughness: 0.1 },
    dielectric: { ior: 1.5 },
    rough_dielectric: { ior: 1.5, roughness: 0.4 },
    ggx: { albedo: [0.5, 0.5, 0.5], roughness: 0.2 },
    emissive: { color: [1, 1, 1], intensity: 15 },
  },
  objects: {
    sphere: { center: [0, 0, 0], radius: 1, material: 'm' },
    rect: { plane: 'xy', min: [-1, -1], max: [1, 1], k: 0, material: 'm' },
    box: { min: [-1, -1, -1], max: [1, 1, 1], material: 'm' },
    // as large as a coordinate may be, so that one far corner does not pull it into a line
    triangle: { v0: [2e59, 0, 0], v1: [0, 2e59, 0], v2: [0, 0, 2e59], material: 'm' },
    mesh: { path: obj, material: 'm' },
    // so small that the largest scale brings it to size 1
    transform: { object: speck, translate: [0, 0, 0], rotate: [10, 20, 30], scale: [1, 2, 1] },
  },
};

/** A whole scene around one part, and the place of that part in it. */
function scene(group: string, part: Json): { json: Json; path: string } {
  switch (group) {
    case 'scene':
      return { json: { ...base, ...part }, path: '$' };
    case 'textures':
      return {
        json: { ...base, textures: { t: part }, materials: { m: { type: 'textured_lambertian', texture: 't' } } },
        path: '$.textures.t',
      };
    case 'materials':
      return {
        json: { ...base, textures: { t: { type: 'solid', color: [1, 1, 1] } }, materials: { m: part }, background: [1, 1, 1] },
        path: '$.materials.m',
      };
    case 'objects':
      return { json: { ...base, objects: [part], background: [1, 1, 1] }, path: '$.objects[0]' };
    default:
      return { json: { ...base, [group]: part }, path: `$.${group}` };
  }
}

/** Every kind of part: its group, its type (if it has one), its rows and its example. */
const PARTS = Object.entries(FIELDS).flatMap(([group, rows]: [string, Fields | Record<string, Fields>]) => {
  const example = EXAMPLES[group]!;
  if ('shape' in Object.values(rows)[0]!) return [{ title: group, group, rows: rows as Fields, example: example as Json }];
  return Object.entries(rows as Record<string, Fields>).map(([type, fields]) => ({
    title: `${group}, ${type}`,
    group,
    rows: fields,
    example: { type, ...(example as Record<string, Json>)[type] } as Json,
  }));
});

const refusal = (json: unknown): string => {
  try {
    parseScene(json);
    return '';
  } catch (err) {
    return (err as Error).message;
  }
};

/** Light of `count` rays through the picture; the picture itself would show a NaN as black. */
function light(json: Json, count = 12): number[] {
  const s = parseScene(json);
  const camera = cameraFor(s, 4, 3);
  return Array.from({ length: count }, (_, i) => {
    const y = Math.floor(i / 4) % 3;
    const rng = pixelRng(i % 4, y, Math.floor(i / 12), 1);
    const ray = camera.getRay((0.5 + (i % 4)) / 4, (0.5 + y) / 3, rng);
    const c = trace(ray, s.world, s.background, rng, 8, s.lights.count > 0 ? s.lights : undefined);
    return [c.x, c.y, c.z];
  }).flat();
}

/** The number next to `x`, upwards or downwards. */
function next(x: number, step: 1 | -1): number {
  if (x === 0) return step * Number.MIN_VALUE;
  const float = new Float64Array([x]);
  const bits = new BigInt64Array(float.buffer);
  bits[0]! += BigInt(x > 0 ? step : -step);
  return float[0]!;
}

/** `v` alone, or once in every place of the list that the field takes, and where it then stands. */
function forms(field: Field, example: unknown, v: unknown): [unknown, string][] {
  const alone: [unknown, string] = [v, ''];
  if (field.shape === 'number') return [alone];
  const list = field.shape === 'direction' ? [0, 0, 0] : (example as unknown[]);
  const inside = list.map((_, i): [unknown, string] => [list.map((old, j) => (i === j ? v : old)), `[${i}]`]);
  return field.shape === 'number or triple' ? [alone, ...inside] : inside;
}

const NO_NUMBER = [NaN, Infinity, -Infinity, '1', null, true, {}];
const WRONG: Record<Exclude<Field['shape'], 'choice'>, unknown[]> = {
  number: [[], [1]],
  pair: [1, null, '1', [], [1], [1, 2, 3]],
  triple: [1, null, '1', [], [1, 2], [1, 2, 3, 4], { x: 1, y: 2, z: 3 }],
  direction: [1, null, '1', [], [1, 2], [0, 0, 0]],
  'number or triple': [null, '1', [], [1, 2]],
  // A number last: as a path it would name an open file, and a parser that lets it through would wait for input.
  text: [null, ['m'], 1],
  'file name': [1, null, 'a/b'],
  part: [1, 'x', true],
};

describe.each(PARTS)('both ends of its range and one step outside: $title', ({ group, rows, example }) => {
  it('has an example with every field', () => {
    expect(Object.keys(example).filter((k) => k !== 'type').sort()).toEqual(Object.keys(rows).sort());
  });

  it.each(Object.entries(rows))('%s', (name, field) => {
    const { path } = scene(group, example);
    // The one pair of fields that exclude each other.
    const alone = name === 'environment' ? { background: undefined } : {};
    const put = (v: unknown): Json => scene(group, { ...example, ...alone, [name]: v }).json;
    const refused = (v: unknown, place: string): void => {
      const message = refusal(put(v));
      expect(message, `${name} = ${JSON.stringify(v)}`).toContain(`scene: ${path}.${name}${place}: expected `);
    };

    if ('range' in field) {
      const { low, high, whole, mirrored } = field.range;
      const lawful = mirrored ? [low, high, -low, -high] : [low, high];
      const outside = whole ? [low - 1, high + 1, 1.5] : [next(low, -1), next(high, 1)];
      if (mirrored) outside.push(0, ...outside.map((v) => -v));

      for (const v of lawful) {
        for (const [value] of forms(field, example[name], v)) {
          const message = refusal(put(value));
          // At the end of its range a `min` has no `max` above it, so there only the range is asked for.
          if (name === 'min' || name === 'max') expect(message).not.toContain('a number in [');
          else expect(message, `${name} = ${JSON.stringify(value)}`).toBe('');
          if (message === '') expect(light(put(value)).filter((x) => !Number.isFinite(x))).toEqual([]);
        }
      }
      for (const v of [...outside, ...NO_NUMBER]) {
        for (const [value, place] of forms(field, example[name], v)) {
          // A direction that is too short is wrong as a whole, not in one of its parts.
          const short = field.shape === 'direction' && typeof v === 'number' && Math.abs(v) < low;
          refused(value, short ? '' : place);
        }
      }
    }
    if (field.shape === 'choice') {
      for (const v of field.of) expect(refusal(put(v))).toBe('');
      for (const v of [field.of[0]!.toUpperCase(), '', 1, null]) refused(v, '');
    } else {
      for (const v of WRONG[field.shape]) refused(v, '');
    }

    if (field.optional) expect(refusal(put(undefined))).toBe('');
    else refused(undefined, '');
  });
});

describe('scenes in large units', () => {
  /** Earth, Moon and Sun, with one unit of the scene so many metres long. */
  const solar = (metres: number): Json & { objects: Json[] } => {
    const u = (x: number): number => x / metres;
    return {
      camera: { position: [u(1.2e7), u(4e6), u(1.8e7)], lookAt: [0, 0, 0], vfov: 45 },
      materials: {
        earth: { type: 'lambertian', albedo: [0.2, 0.35, 0.7] },
        moon: { type: 'lambertian', albedo: [0.4, 0.4, 0.4] },
        sun: { type: 'emissive', color: [1, 0.95, 0.9], intensity: 46000 },
      },
      objects: [
        { type: 'sphere', center: [0, 0, 0], radius: u(6.371e6), material: 'earth' },
        { type: 'sphere', center: [u(-8e6), u(2e6), u(-2e6)], radius: u(1.737e6), material: 'moon' },
        { type: 'sphere', center: [u(1.496e11), 0, 0], radius: u(6.957e8), material: 'sun' },
      ],
    };
  };
  const expectSame = (a: number[], b: number[]): void => {
    expect(Math.max(...b)).toBeGreaterThan(0.1);
    a.forEach((x, i) => expect(x).toBeCloseTo(b[i]!, 9));
  };

  it('Earth, Moon and Sun look the same in metres and in kilometres', () => {
    expectSame(light(solar(1), 240), light(solar(1000), 240));
  });

  it('and when Earth and Moon are given in light years and scaled up', () => {
    const year = 9.4607e15;
    const small = solar(year).objects.slice(0, 2).map((object) => ({ type: 'transform', scale: year, object }));
    expectSame(light({ ...solar(1), objects: [...small, solar(1).objects[2]!] }, 240), light(solar(1), 240));
  });

  /** What a camera sees of one thing that reflects half of a white sky and fills the view: 0.5 if nothing goes wrong. */
  const grey = (object: Json, camera: Json, sky: Json = { background: [1, 1, 1] }): number => {
    const materials = { m: { type: 'lambertian', albedo: [0.5, 0.5, 0.5] } };
    const seen = light({ camera, ...sky, materials, objects: [object] }, 6000);
    return seen.reduce((a, b) => a + b) / seen.length;
  };

  const sizes = [1, 1e9, 1e10, 1e11, 1e12, 1e20, FIELDS.camera.position.range.high];
  it.each(sizes)('grey things reflect half of the light at coordinates of %d', (v) => {
    const at = (x: number, y: number, z: number): number[] => [x * v, y * v, z * v];
    const ball = { type: 'sphere', center: [0, 0, 0], radius: v / 4, material: 'm' };
    const aside = { position: at(1, 0.6, 0.8), lookAt: [0, 0, 0], vfov: 12 };
    expect(grey(ball, aside)).toBeCloseTo(0.5, 2);
    const box = { type: 'box', min: at(-1 / 3, -1 / 3, -1 / 3), max: at(1 / 3, 1 / 3, 1 / 3), material: 'm' };
    expect(grey(box, { position: at(0.97, 0.9, 0.8), lookAt: [0, 0, 0], vfov: 20 })).toBeCloseTo(0.5, 2);
    const triangle = { type: 'triangle', v0: at(-1, 1, 0.9), v1: at(1, -1, 0.8), v2: at(1, 1, -1), material: 'm' };
    const below = { position: [0, 0, 0], lookAt: at(1 / 3, 1 / 3, 1 / 4), vfov: 30 };
    expect(grey(triangle, below)).toBeCloseTo(0.5, 2);
    // The same white sky as a picture: now half of the light comes by shadow rays, which start off the surface as well.
    expect(grey(triangle, below, { environment: { type: 'image', path: white, intensity: 1 } })).toBeCloseTo(0.5, 2);
  });

  it('the Earth keeps its light when the camera goes away, in metres', () => {
    for (const d of [2e7, 1.5e9, 1e10, 7.8e10]) {
      const earth = { type: 'sphere', center: [0, 0, 0], radius: 6.371e6, material: 'm' };
      const vfov = (Math.asin(6.371e6 / d) * 1.2 * 180) / Math.PI;
      const camera = { position: [0.8 * d, 0.36 * d, 0.48 * d], lookAt: [0, 0, 0], vfov };
      expect(grey(earth, camera)).toBeCloseTo(0.5, 2);
    }
  });

  it('a thing blown up by its scale to where its light is wrong is refused', () => {
    const large = { ...ball, center: [1e40, 0, 0], radius: 1e40 };
    const blown = (scale: number): string => refusal({ ...base, objects: [{ type: 'transform', scale, object: large }] });
    expect(blown(1e21)).toContain('scene: $.objects[0]: expected an object that stays within ');
    expect(blown(1e19)).toBe('');
  });
});

describe('a field that the table does not know', () => {
  /** The same JSON, but every field that somebody reads is written down with its place. */
  function watched(v: unknown, path: string, seen: Set<string>): unknown {
    if (typeof v !== 'object' || v === null) return v;
    return new Proxy(v, {
      get(target, key) {
        const child: unknown = Reflect.get(target, key);
        if (typeof key !== 'string' || (Array.isArray(target) && !/^\d+$/.test(key))) return child;
        const place = Array.isArray(target) ? `${path}[${key}]` : `${path}.${key}`;
        seen.add(place);
        return watched(child, place, seen);
      },
    });
  }

  it.each(PARTS)('is not read by the parser: $title', ({ group, rows, example }) => {
    const { json, path } = scene(group, example);
    const seen = new Set<string>();
    parseScene(watched(json, '$', seen));
    const read = [...seen].filter((p) => p.startsWith(`${path}.`)).map((p) => p.slice(path.length + 1));
    const own = new Set(read.map((p) => p.split(/[.[]/)[0]!));
    own.delete('type');
    expect([...own].sort()).toEqual(Object.keys(rows).sort());
  });

  it('is not in the format at the top of src/scene.ts, and the format leaves none out', () => {
    const source = readFileSync('src/scene.ts', 'utf8');
    const format = source.slice(0, source.indexOf('*/'));
    const written = new Set([...format.matchAll(/"(\w+)":/g)].map((m) => m[1]!));
    written.delete('type');
    expect([...written].sort()).toEqual([...new Set(PARTS.flatMap((p) => Object.keys(p.rows)))].sort());
  });
});
