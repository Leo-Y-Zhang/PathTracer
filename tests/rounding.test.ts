/**
 * What rounding can do to a picture. Before, every ray skipped the first 1e-4 of its way, so a scene in a large unit was
 * black and a narrow gap far out was dark, with success. Now each hit says how wrong it can be, and the next ray starts
 * that far off the surface.
 */
import { afterAll, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Box } from '../src/geometry/box.js';
import { Rect } from '../src/geometry/rect.js';
import { Sphere } from '../src/geometry/sphere.js';
import { Transform, type TransformOpts } from '../src/geometry/transform.js';
import { Triangle } from '../src/geometry/triangle.js';
import { AABB } from '../src/aabb.js';
import { BVHNode } from '../src/bvh.js';
import { leave, type HitRecord, type Hittable } from '../src/hittable.js';
import { renderScene, trace } from '../src/integrator.js';
import { Lambertian } from '../src/materials.js';
import { ray } from '../src/ray.js';
import { Rng, pixelRng } from '../src/rng.js';
import { randomUnitVector } from '../src/sampling.js';
import { cameraFor, parseScene } from '../src/scene.js';
import { add, dot, length, normalize, scale, sub, vec3, type Vec3 } from '../src/vec3.js';

type Json = Record<string, unknown>;
type Place = readonly [number, number, number];

const materials = {
  grey: { type: 'lambertian', albedo: [0.5, 0.5, 0.5] },
  glass: { type: 'dielectric', ior: 1.5 },
  lamp: { type: 'emissive', color: [1, 1, 1], intensity: 1 },
};
const shining = (intensity: number): Json => ({ ...materials, lamp: { ...materials.lamp, intensity } });

/** The light of each sample; no guard, so one that is not a number stays one. */
function samples(json: Json, n = 6000): number[] {
  const s = parseScene(json);
  const camera = cameraFor(s, 4, 3);
  return Array.from({ length: n }, (_, i) => {
    const rng = pixelRng(i, 0, 0, 1);
    return trace(camera.getRay(rng.float(), rng.float(), rng), s.world, s.background, rng, 16, s.lights).x;
  });
}
const brightness = (json: Json): number => samples(json).reduce((sum, x) => sum + x, 0) / 6000;

/** One pixel after the other, 16 x 12 with 64 samples each. */
function picture(json: Json): Float64Array {
  const s = parseScene(json);
  const settings = { width: 16, height: 12, spp: 64, maxDepth: 8, seed: 1 };
  return renderScene(s.world, cameraFor(s, 16, 12), s.background, settings, undefined, s.lights);
}

/** A closed room of size 2 with one of each shape, a lens in the camera and two lamps; all lengths times `u`, moved to `c`. */
function room(u: number, c: Place = [0, 0, 0], intensity = 4): Json {
  const at = (x: number, y: number, z: number): number[] => [x * u + c[0], y * u + c[1], z * u + c[2]];
  const wall = (plane: 'xy' | 'xz' | 'yz', k: number, half: number, material: string): Json => {
    const [a, b, up] = { xy: [0, 1, 2], xz: [0, 2, 1], yz: [1, 2, 0] }[plane] as [number, number, number];
    const min = [c[a]! - half * u, c[b]! - half * u];
    return { type: 'rect', plane, min, max: [c[a]! + half * u, c[b]! + half * u], k: c[up]! + k * u, material };
  };
  return {
    camera: { position: at(0.1, 0.2, -0.9), lookAt: at(0, -0.3, 0.2), vfov: 80, aperture: 0.02 * u, focusDist: u },
    background: [1e6, 1e6, 1e6],
    materials: shining(intensity),
    objects: [
      ...(['xy', 'xz', 'yz'] as const).flatMap((plane) => [wall(plane, -1, 1, 'grey'), wall(plane, 1, 1, 'grey')]),
      wall('xz', 0.99, 0.5, 'lamp'),
      { type: 'sphere', center: at(-0.7, 0.3, 0.6), radius: 0.1 * u, material: 'lamp' },
      { type: 'sphere', center: at(0.3, -0.7, 0.3), radius: 0.3 * u, material: 'grey' },
      { type: 'sphere', center: at(-0.2, -0.8, -0.2), radius: 0.2 * u, material: 'glass' },
      { type: 'box', min: at(-0.8, -1, 0.3), max: at(-0.4, -0.4, 0.7), material: 'grey' },
      { type: 'triangle', v0: at(0.9, -0.9, 0.9), v1: at(0.2, 0.6, 0.9), v2: at(0.9, 0.5, 0.2), material: 'grey' },
      {
        type: 'transform', rotate: [20, 45, 30], translate: at(0.6, 0.1, 0),
        object: { type: 'box', min: [-0.2 * u, -0.1 * u, -0.1 * u], max: [0.2 * u, 0.1 * u, 0.1 * u], material: 'grey' },
      },
    ],
  };
}

/** A table 100 wide with a lamp as wide `gap` above it, at height `y`: it must show half of the lamp. */
function table(y: number, gap: number, rotate = [0, 0, 0]): Json {
  const plate = (k: number, material: string): Json => ({
    type: 'transform', rotate, translate: [0, y, 0],
    object: { type: 'rect', plane: 'xz', min: [-50, -50], max: [50, 50], k, material },
  });
  return {
    camera: { position: [0, y + gap / 2, 0], lookAt: [0.3 * gap, y, 0], up: [1, 0, 0], vfov: 40 },
    materials,
    objects: [plate(0, 'grey'), plate(gap, 'lamp')],
  };
}

/** A floor under a ball lamp `ratio` radii away and as bright as it takes: it must show 0.5. */
const star = (ratio: number): Json => ({
  camera: { position: [0, 1, 0], lookAt: [0, 0, 0], up: [1, 0, 0], vfov: 20 },
  materials: shining(ratio * ratio),
  objects: [
    { type: 'rect', plane: 'xz', min: [-5, -5], max: [5, 5], k: 0, material: 'grey' },
    { type: 'sphere', center: [0, 1000, 0], radius: 1000 / ratio, material: 'lamp' },
  ],
});

/** A ball pressed `times` flat under a white sky, seen from 5 away: it must show 0.5. */
const pressed = (times: number, rotate = [0, 0, 0]): Json => ({
  camera: { position: [0, 4, 3], lookAt: [0, 0, 0], vfov: 8 },
  background: [1, 1, 1],
  materials,
  objects: [
    { type: 'transform', scale: [1, 1 / times, 1], rotate, object: { type: 'sphere', center: [0, 0, 0], radius: 1, material: 'grey' } },
  ],
});

describe('a scene is the same in every unit and at every place', () => {
  const metre = picture(room(1));
  const mean = (p: Float64Array): number => p.reduce((sum, x) => sum + x, 0) / p.length;
  /** Root of the mean square of the difference, as a share of the mean light. */
  const difference = (p: Float64Array): number =>
    Math.sqrt(p.reduce((sum, x, i) => sum + (x - metre[i]!) ** 2, 0) / p.length) / mean(metre);

  // A number times a power of two is rounded in the same way. One fixed distance anywhere, and this breaks.
  it.each([-160, -20, -10, 10, 20, 160])('all lengths times 2^%d: every pixel bit for bit', (k) => {
    expect(mean(metre)).toBeGreaterThan(0.1);
    expect(picture(room(2 ** k))).toEqual(metre);
  });

  it.each([1e-6, 1e-3, 1e3, 1e6])('all lengths times %d: the same but for rounding', (u) => {
    expect(difference(picture(room(u)))).toBeLessThan(1e-12);
  });

  it.each<[string, number, Place]>([
    ['1e3 away', 1, [1e3, -2e3, 3e3]],
    ['1e6 away', 1, [1e6, -2e6, 3e6]],
    ['1e9 away', 1, [1e9, -2e9, 3e9]],
    ['a millionth of the size and 1 away', 1e-6, [1, -2, 3]],
  ])('moved %s: the same but for rounding', (_, u, c) => {
    expect(difference(picture(room(u, c)))).toBeLessThan(1e-3);
  });

  // Outside it is a million times brighter than any lamp.
  it.each<[number, Place]>([
    [1, [0, 0, 0]],
    [1e-6, [0, 0, 0]],
    [1e6, [0, 0, 0]],
    [1, [1e6, -2e6, 3e6]],
    [1e-6, [1, -2, 3]],
  ])('no light leaks into a dark room, lengths times %d, at %j', (u, c) => {
    expect(picture(room(u, c, 0)).every((x) => x === 0)).toBe(true);
  });

  // Convex and grey under a white sky: each sample is one bounce and exactly half. A ray that met its own surface again
  // would show less, one that missed the surface would show all.
  it.each<[number, Place]>([1e-6, 1, 1e6].flatMap((u) => [[u, [0, 0, 0]], [u, [1e6 * u, -2e6 * u, 3e6 * u]]]))(
    'no dark speckle on grey things, lengths times %d, at %j',
    (u, c) => {
      const at = (x: number, y: number, z: number): number[] => [x * u + c[0], y * u + c[1], z * u + c[2]];
      const camera = { position: at(2, 3, 4), lookAt: at(0, 0, 0), vfov: 5 };
      const box = { type: 'box', min: [-u, -u, -u], max: [u, u, u], material: 'grey' };
      const things = {
        ball: { type: 'sphere', center: at(0, 0, 0), radius: u, material: 'grey' },
        box: { type: 'box', min: at(-1, -1, -1), max: at(1, 1, 1), material: 'grey' },
        triangle: { type: 'triangle', v0: at(2, -1, -1), v1: at(-1, 2, -1), v2: at(-1, -1, 2), material: 'grey' },
        'turned box': { type: 'transform', rotate: [20, 45, 30], translate: c, object: box },
      };
      for (const [name, thing] of Object.entries(things)) {
        const seen = new Set(samples({ camera, background: [1, 1, 1], materials, objects: [thing] }));
        expect([...seen], name).toEqual([0.5]);
      }
    },
  );
});

describe('a narrow gap far from the origin', () => {
  it.each([1, 1e10, 3e12, 1e13])('keeps its light at a height of %d', (y) => {
    expect(brightness(table(y, 0.05))).toBeCloseTo(0.5, 2);
    expect(brightness(table(y, 0.05, [20, 0, 30]))).toBeCloseTo(0.5, 2);
  });
});

describe('sizes that differ by many powers of ten', () => {
  it.each([1e3, 1e7, 5e7, 1e8, 1e10, 1e12])('a ball lamp %d of its radii away', (ratio) => {
    expect(brightness(star(ratio))).toBeCloseTo(0.5, 2);
  });

  it('a ball smaller than the last digit of its distance is hit on the side that faces the ray', () => {
    const ball = new Sphere(vec3(0, 0, 0), 1, new Lambertian(vec3(0.5, 0.5, 0.5)));
    const rng = new Rng(5);
    for (let i = 0; i < 1000; i++) {
      const dir = randomUnitVector(rng);
      const hit = ball.hit(ray(scale(dir, -(10 ** rng.range(16, 60))), dir), 0, Infinity);
      if (!hit) continue; // the line itself is rounded, and may pass beside it
      expect(hit.frontFace && Math.abs(length(hit.point) - 1) < 1e-9 && dot(hit.point, dir) <= 0).toBe(true);
    }
  });

  it.each([1, 1e7, 1e8, 1e12])('a ball pressed %d times flat', (times) => {
    expect(brightness(pressed(times))).toBeCloseTo(0.5, 2);
    expect(brightness(pressed(times, [20, 0, 30]))).toBeCloseTo(0.5, 2);
  });
});

describe('a ray that leaves a surface', () => {
  const grey = new Lambertian(vec3(0.5, 0.5, 0.5));
  /** Any turn, and as often one by eighths of a circle, where entries of the matrix cancel to 0. */
  const anyTurn = (rng: Rng): Vec3 => {
    const angle = (): number => (rng.float() < 0.5 ? 45 * Math.floor(rng.range(-4, 5)) : rng.range(-180, 180));
    return vec3(angle(), angle(), angle());
  };

  /** A thing and a point in it to aim at. */
  type Target = [name: string, thing: Hittable, aim: Vec3];

  /** The thing moved, and the point with it. */
  const move = ([name, thing, aim]: Target, how: string, opts: TransformOpts): Target => {
    const point = { hit: () => null, boundingBox: () => new AABB(aim, aim) };
    return [`${how} ${name}`, Transform.build(thing, opts), Transform.build(point, opts).boundingBox().min];
  };

  /** Convex things of about size 1 around `c`. */
  const targets = (c: Vec3, u: number, rng: Rng): Target[] => {
    const at = (x: number, y: number, z: number): Vec3 => add(c, scale(vec3(x, y, z), u));
    const any = (): Vec3 => at(rng.range(-1, 1), rng.range(-1, 1), rng.range(-1, 1));
    const triangle = (name: string, p: Vec3, q: Vec3, r: Vec3, normals?: [Vec3, Vec3, Vec3]): Target => {
      const [v, w] = [rng.range(0, 0.5), rng.range(0, 0.5)];
      return [name, new Triangle(p, q, r, grey, normals), add(p, add(scale(sub(q, p), v), scale(sub(r, p), w)))];
    };
    const ball: Target = ['ball', new Sphere(vec3(0, 0, 0), u, grey), scale(randomUnitVector(rng), 0.9 * u)];
    const smooth = triangle('smooth triangle', any(), any(), any(), [randomUnitVector(rng), randomUnitVector(rng), randomUnitVector(rng)]);
    const [p, q] = [any(), any()];
    const things: Target[] = [
      ['ball', new Sphere(c, u, grey), add(c, ball[2])],
      ['rectangle', new Rect('xz', c.x - u, c.z - u, c.x + u, c.z + u, c.y, grey), at(rng.range(-1, 1), 0, rng.range(-1, 1))],
      ['box', new Box(at(-1, -1, -1), at(1, 1, 1), grey), any()],
      triangle('triangle', any(), any(), any()),
      smooth,
      // A million times longer than wide: its normal is hardly known.
      triangle('sliver', p, q, add(scale(add(p, q), 0.5), scale(randomUnitVector(rng), 1e-6 * u))),
      move(ball, 'moved', { translate: c }),
      move(ball, 'pressed', { translate: c, scale: vec3(1, 1e-3, 3), rotate: anyTurn(rng) }),
    ];
    // A long ramp, turned until it is level again: along its normal all numbers cancel.
    const [slope, turn] = [rng.range(-80, 80), rng.range(-80, 80)];
    const [up, along] = [Math.sin((slope * Math.PI) / 180), Math.cos((slope * Math.PI) / 180)];
    const on = (x: number, z: number): Vec3 => scale(vec3(x, z * up, z * along), u);
    const ramp = triangle('long ramp', on(-1e4, -1), on(1e4, -1), on(rng.range(-1e4, 1e4), 1));
    return [
      ...things,
      ...things.map((t) => move(t, 'turned', { rotate: anyTurn(rng), translate: c })),
      move(move(smooth, 'turned', { rotate: anyTurn(rng), translate: c }), 'twice', { rotate: anyTurn(rng), translate: c }),
      move(smooth, 'pressed', { rotate: anyTurn(rng), translate: c, scale: vec3(1, 1e-3, 3) }),
      move(ramp, 'level', { rotate: vec3(slope, turn, 0) }),
    ];
  };

  it.each([0, 1, 1e4, 1e8])('never meets it again, at coordinates of %d sizes', (away) => {
    const rng = new Rng(3);
    const left: Record<string, number> = {};
    const met: Record<string, number> = {};
    const count = (into: Record<string, number>, name: string): number => (into[name] = (into[name] ?? 0) + 1);
    for (let i = 0; i < 1500; i++) {
      const u = 10 ** rng.range(-30, 30);
      const c = scale(randomUnitVector(rng), away * u);
      for (const [name, thing, aim] of targets(c, u, rng)) {
        const from = add(aim, scale(randomUnitVector(rng), 10 * u));
        const hit = thing.hit(ray(from, normalize(sub(aim, from))), 0, Infinity);
        if (!hit) continue;
        const n = hit.face ?? hit.normal;
        // Outwards for a ball and a box, seen from outside; to either side for flat things. Grazing now and then.
        let dir = add(randomUnitVector(rng), scale(n, rng.float() < 0.3 ? -0.999 : 0));
        if (dot(dir, n) < 0) dir = sub(dir, scale(n, 2 * dot(dir, n)));
        dir = normalize(dir);
        count(left, name);
        if (thing.hit(leave(hit, dir), 0, Infinity)) count(met, name);
        // Inwards the ray must find the other side of a ball, and not the side that it starts from.
        if (name.endsWith('ball')) {
          const far = thing.hit(leave(hit, scale(n, -1)), 0, Infinity);
          if (!far || far.frontFace) count(met, `${name}, inwards`);
        }
      }
    }
    expect(met).toEqual({});
    // Every kind was hit often, slivers too as long as their width is not lost in the coordinates.
    expect(Object.keys(left)).toHaveLength(19);
    for (const [name, times] of Object.entries(left)) if (!name.endsWith('sliver') || away < 1e8) expect(times, name).toBeGreaterThan(500);
  });

  it('does not meet a tile that lies in the plane it leaves, moved there with other rounding', () => {
    const met: string[] = [];
    const rng = new Rng(9);
    for (let i = 0; i < 2000; i++) {
      const [k, y] = [rng.range(0, 0.1), rng.range(0, 0.7)];
      const flat = new Rect('xz', -1, -1, 1, 1, k + y, grey);
      const box = new Box(vec3(-1, k + y - 1, -1), vec3(1, k + y, 1), grey);
      const tile = Transform.build(new Rect('xz', -1, -1, 1, 1, k, grey), { translate: vec3(0, y, 0) });
      for (const [name, thing] of [['rectangle', flat], ['box', box]] as const) {
        const hit = thing.hit(ray(vec3(0.1, 5, 0.1), vec3(0, -1, 0)), 0, Infinity)!;
        if (tile.hit(leave(hit, normalize(vec3(0.3, 1, 0.2))), 0, Infinity)) met.push(name);
      }
    }
    expect(met).toEqual([]);
  });

  it('meets a wall whose box has no thickness, seen through the tree of boxes', () => {
    const wall = (k: number): Rect => new Rect('xz', -1, -1, 1, 1, k, grey);
    for (const y of [0, 0.1, 1e6, 1e13]) {
      // Two walls in one plane: their common box has no thickness.
      const world = BVHNode.build([wall(y), new Rect('xz', 1, -1, 3, 1, y, grey)]);
      const down = ray(vec3(0.5, y + 1, 0), normalize(vec3(0.3, -1, 0.1)));
      expect(world.hit(down, 0, Infinity)?.point.y).toBe(y);
    }
  });
});

describe('samples that are not a number', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pathtracer-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('are counted, one for each sample, and count as black', () => {
    const scene = parseScene({ camera: { position: [0, 0, 5], lookAt: [0, 0, 0], vfov: 40 }, objects: [] });
    let calls = 0;
    const sky = (): Vec3 => (++calls % 4 === 0 ? vec3(NaN, 1, Infinity) : vec3(1, 1, 1));
    const tally = { notANumber: 0 };
    const settings = { width: 4, height: 4, spp: 4, maxDepth: 2, seed: 1 };
    const img = renderScene(scene.world, cameraFor(scene, 4, 4), sky, settings, undefined, undefined, tally);
    expect(tally.notANumber).toBe(16);
    expect([...img.slice(0, 3)]).toEqual([0.75, 1, 0.75]);
  });

  it.each<[string, Partial<HitRecord>]>([
    ['normal', { normal: vec3(NaN, 0, 0), face: vec3(0, 0, -1) }], // the next ray starts well and has no direction
    ['point', { point: vec3(0, Infinity, 0) }],
    ['bound', { error: vec3(0, NaN, 0) }],
  ])('end the path: behind a %s that is not a number no sky shines into a closed room', (_, broken) => {
    const room = new Sphere(vec3(0, 0, 0), 1, new Lambertian(vec3(0.5, 0.5, 0.5)));
    const world: Hittable = {
      hit: (...args) => ({ ...room.hit(...args)!, ...broken }),
      boundingBox: () => room.boundingBox(),
    };
    const seen = trace(ray(vec3(0, 0, 0), vec3(0, 0, 1)), world, () => vec3(1, 1, 1), new Rng(1), 8);
    expect(seen).toEqual(vec3(NaN, NaN, NaN));
  });

  it('are told after the render, the same number with one worker and with three', () => {
    // A ball that answers with a broken normal, in the main thread and in every worker, in a closed room without a lamp.
    const sphere = pathToFileURL(join('dist', 'geometry', 'sphere.js')).href;
    writeFileSync(join(dir, 'broken.mjs'), `
      import { Sphere } from '${sphere}';
      const { hit } = Sphere.prototype;
      Sphere.prototype.hit = function (...args) {
        const h = hit.apply(this, args);
        return h && this.radius < 5 ? { ...h, normal: { x: NaN, y: 0, z: 0 } } : h;
      };`);
    const scene = {
      camera: { position: [0, 0, 5], lookAt: [0, 0, 0], vfov: 40 },
      background: [1, 1, 1],
      materials,
      objects: [
        { type: 'sphere', center: [0, 0, 0], radius: 1, material: 'grey' },
        { type: 'sphere', center: [0, 0, 0], radius: 10, material: 'grey' },
      ],
    };
    writeFileSync(join(dir, 'scene.json'), JSON.stringify(scene));
    const told = (workers: string): string => {
      const args = ['render', join(dir, 'scene.json'), '--out', join(dir, 'a.png'), '--width', '12', '--spp', '4', '--workers', workers];
      const preload = ['--import', pathToFileURL(join(dir, 'broken.mjs')).href];
      const run = spawnSync(process.execPath, [...preload, 'dist/cli.js', ...args], { encoding: 'utf8' });
      expect(run.stderr).not.toContain('Error');
      expect(run.status).toBe(0);
      return /warning: (.*)/.exec(run.stderr)?.[1] ?? '';
    };
    const one = told('1');
    expect(one).toMatch(/^[1-9]\d* of 432 samples were not a number and count as black: the picture is too dark/);
    expect(told('3')).toBe(one);
  });
});

describe('a model whose normals have no length', () => {
  const none: [Vec3, Vec3, Vec3] = [vec3(0, 0, 0), vec3(0, 0, 0), vec3(0, 0, 0)];
  const huge: [Vec3, Vec3, Vec3] = [vec3(0, 0, 1e200), vec3(0, 0, 1e200), vec3(0, 0, 1e200)];
  it.each([['without a length', none], ['too long to square', huge]] as const)('%s: is shaded with its flat normal', (_, normals) => {
    const thing = new Triangle(vec3(-1, -1, 0), vec3(1, -1, 0), vec3(0, 1, 0), new Lambertian(vec3(0.5, 0.5, 0.5)), [...normals]);
    const from = ray(vec3(0, 0, 5), vec3(0, 0, -1));
    expect(thing.hit(from, 0, Infinity)?.normal).toEqual(vec3(0, 0, 1));
    const rng = new Rng(1);
    for (let i = 0; i < 100; i++) expect(trace(from, thing, () => vec3(1, 1, 1), rng, 8).x).toBe(0.5);
  });
});
