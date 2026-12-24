/**
 * A scene that says something the renderer cannot mean is refused, with the
 * place in the file. Each of these used to end with success and a wrong or
 * black picture, or a file outside `renders/`.
 */
import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseScene } from '../src/scene.js';

type Json = Record<string, unknown>;

const grey = { type: 'lambertian', albedo: [0.5, 0.5, 0.5] };
const ball = { type: 'sphere', center: [0, 0, -3], radius: 1, material: 'grey' };
const camera = { position: [0, 0, 0], lookAt: [0, 0, -1], vfov: 90 };
const base: Json = { camera, materials: { grey }, objects: [ball] };

/** The message of the refusal; a scene that is accepted fails the test. */
function refusal(scene: Json): string {
  try {
    parseScene(scene);
  } catch (err) {
    return (err as Error).message;
  }
  throw new Error(`accepted: ${JSON.stringify(scene)}`);
}

const withObject = (o: Json): Json => ({ ...base, objects: [ball, o] });
const withMaterial = (m: Json): Json => ({ ...base, materials: { grey: m } });
const withTexture = (t: Json): Json => ({ ...base, textures: { t } });

describe('a field nobody knows', () => {
  const cases: [string, Json][] = [
    ['$.backgroud', { ...base, backgroud: [1, 1, 1] }],
    ['$.camera.fov', { ...base, camera: { ...camera, fov: 40 } }],
    ['$.render.samples', { ...base, render: { samples: 9 } }],
    ['$.background.colour', { ...base, background: { type: 'solid', color: [1, 1, 1], colour: [0, 0, 0] } }],
    ['$.background.middle', { ...base, background: { type: 'gradient', top: [1, 1, 1], bottom: [1, 1, 1], middle: 1 } }],
    ['$.background.sunSize', { ...base, background: { type: 'sky', sun: [0, 1, 0], sunSize: 2 } }],
    ['$.environment.rotation', { ...base, environment: { type: 'constant', color: [1, 1, 1], rotation: 90 } }],
    ['$.textures.t.size', withTexture({ type: 'checker', a: [0, 0, 0], b: [1, 1, 1], size: 4 })],
    ['$.materials.grey.rougness', withMaterial({ type: 'metal', albedo: [1, 1, 1], rougness: 0.4 })],
    // a field of another type is as unknown as a misspelt one
    ['$.materials.grey.albedo', withMaterial({ type: 'dielectric', ior: 1.5, albedo: [1, 1, 1] })],
    ['$.objects[1].radius', withObject({ type: 'box', min: [0, 0, 0], max: [1, 1, 1], radius: 1, material: 'grey' })],
    ['$.objects[1].object.rotate', withObject({ type: 'transform', object: { ...ball, rotate: [0, 1, 0] } })],
    ['$.objects[1].material', withObject({ type: 'transform', object: ball, material: 'grey' })],
  ];
  it.each(cases)('%s', (path, scene) => {
    expect(refusal(scene)).toContain(`scene: ${path}: unknown field, expected one of `);
  });
});

describe('a colour that would give back more light than arrives', () => {
  const cases: [string, Json][] = [
    ['$.materials.grey.albedo[0]', withMaterial({ type: 'lambertian', albedo: [5, 0.5, 0.5] })],
    ['$.materials.grey.albedo[1]', withMaterial({ type: 'metal', albedo: [0.5, 1.01, 0.5] })],
    ['$.materials.grey.albedo[2]', withMaterial({ type: 'ggx', albedo: [0.5, 0.5, -0.1] })],
    ['$.textures.t.color[0]', withTexture({ type: 'solid', color: [2, 0, 0] })],
    ['$.textures.t.a[1]', withTexture({ type: 'checker', a: [0, 2, 0], b: [1, 1, 1] })],
    ['$.textures.t.b[2]', withTexture({ type: 'checker', a: [0, 0, 0], b: [1, 1, -1] })],
  ];
  it.each(cases)('%s', (path, scene) => {
    expect(refusal(scene)).toContain(`scene: ${path}: expected a number in [0, 1], got `);
  });

  it('accepts 0 and 1, and light sources of any strength', () => {
    parseScene(withMaterial({ type: 'lambertian', albedo: [0, 1, 0] }));
    parseScene({ ...withMaterial({ type: 'emissive', color: [40, 30, 20], intensity: 9 }), background: [3, 3, 3] });
  });
});

describe('a thing without a size', () => {
  const rect = { type: 'rect', plane: 'xz', min: [0, 0], max: [1, 1], k: 0, material: 'grey' };
  const box = { type: 'box', min: [0, 0, 0], max: [1, 1, 1], material: 'grey' };
  const triangle = { type: 'triangle', v0: [0, 0, 0], v1: [1, 0, 0], v2: [0, 1, 0], material: 'grey' };
  const cases: [string, Json][] = [
    ['$.objects[1].radius', withObject({ ...ball, radius: 0 })],
    ['$.objects[1].max[1]', withObject({ ...rect, max: [1, 0] })],
    ['$.objects[1].max[0]', withObject({ ...rect, min: [2, 0] })],
    ['$.objects[1].max[2]', withObject({ ...box, max: [1, 1, 0] })],
    ['$.objects[1]', withObject({ ...triangle, v2: [2, 0, 0] })],
    ['$.objects[1]', withObject({ ...triangle, v0: [0.1, 0.1, 0.1], v1: [0.2, 0.2, 0.2], v2: [0.3, 0.3, 0.3] })],
    ['$.objects[1].scale', withObject({ type: 'transform', object: ball, scale: 0 })],
    ['$.objects[1].scale[1]', withObject({ type: 'transform', object: ball, scale: [1, 0, 1] })],
    ['$.textures.t.squares', withTexture({ type: 'checker', a: [0, 0, 0], b: [1, 1, 1], squares: 0 })],
    ['$.render.width', { ...base, render: { width: 0 } }],
    ['$.render.height', { ...base, render: { height: 2.5 } }],
    ['$.render.maxDepth', { ...base, render: { maxDepth: 0 } }],
  ];
  it.each(cases)('%s (case %#)', (path, scene) => {
    expect(refusal(scene)).toContain(`scene: ${path}: expected `);
  });

  it('accepts a very small triangle, a mirroring scale and a sphere seen from inside', () => {
    parseScene(withObject({ ...ball, radius: -0.9 })); // the inner wall of a glass bubble
    parseScene(withObject({ ...triangle, v1: [1e-6, 0, 0], v2: [0, 1e-6, 0] }));
    parseScene(withObject({ type: 'transform', object: ball, scale: [-1, 1, 1] }));
  });
});

describe('the name, which becomes a file name', () => {
  it.each(['../../escaped', 'a/b', 'a\\b', 'C:x', 'a\u0000b', '\u001b[2Jx'])('refuses %j', (name) => {
    expect(refusal({ ...base, name })).toContain('scene: $.name: expected ');
  });

  it('accepts dots and spaces', () => {
    expect(parseScene({ ...base, name: 'red room v1.2' }).name).toBe('red room v1.2');
  });

  it('writes nothing outside renders/ (requires npm run build)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'pathtracer-'));
    try {
      const work = join(dir, 'a', 'b');
      mkdirSync(work, { recursive: true });
      const small = { ...base, name: '../../../escaped', render: { width: 2, height: 2, spp: 1 } };
      writeFileSync(join(work, 'scene.json'), JSON.stringify(small));
      const res = spawnSync(process.execPath, [resolve('dist/cli.js'), 'render', 'scene.json'], {
        cwd: work,
        encoding: 'utf8',
      });
      expect(readdirSync(dir)).toEqual(['a']);
      expect(existsSync(join(work, 'renders'))).toBe(false);
      expect(res.status).toBe(1);
      expect(res.stderr).toContain('$.name');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('scenes that exist', () => {
  it.each([...readdirSync('scenes').map((f) => `scenes/${f}`), 'tests/fixtures/tiny.json'])('%s is accepted', (file) => {
    parseScene(JSON.parse(readFileSync(file, 'utf8')));
  });
});
