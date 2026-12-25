import { describe, expect, it } from 'vitest';
import { add, normalize, scale, sub, vec3 } from '../src/vec3.js';
import { Rng } from '../src/rng.js';
import { ray } from '../src/ray.js';
import { Triangle } from '../src/geometry/triangle.js';
import { Transform } from '../src/geometry/transform.js';
import { Lambertian } from '../src/materials.js';
import { expectVecClose } from './helpers.js';

const mat = new Lambertian(vec3(0.5, 0.5, 0.5));
// Right triangle in the z=-3 plane.
const tri = new Triangle(vec3(0, 0, -3), vec3(2, 0, -3), vec3(0, 2, -3), mat);

describe('Triangle intersection (Moller-Trumbore)', () => {
  it('hits inside the triangle at hand-computed t = 3', () => {
    const rec = tri.hit(ray(vec3(0.5, 0.5, 0), vec3(0, 0, -1)), 1e-4, Infinity);
    expect(rec).not.toBeNull();
    expect(rec!.t).toBeCloseTo(3, 12);
    expectVecClose(rec!.point, vec3(0.5, 0.5, -3));
    expectVecClose(rec!.normal, vec3(0, 0, 1));
    expect(rec!.frontFace).toBe(true);
  });

  it('misses outside the barycentric range (u + v > 1)', () => {
    expect(tri.hit(ray(vec3(1.5, 1.5, 0), vec3(0, 0, -1)), 1e-4, Infinity)).toBeNull();
  });

  it('misses when the ray is parallel to the plane', () => {
    expect(tri.hit(ray(vec3(0.5, 0.5, 0), vec3(1, 0, 0)), 1e-4, Infinity)).toBeNull();
  });

  it('hits the back face with the normal flipped toward the ray origin', () => {
    const rec = tri.hit(ray(vec3(0.5, 0.5, -6), vec3(0, 0, 1)), 1e-4, Infinity);
    expect(rec).not.toBeNull();
    expect(rec!.t).toBeCloseTo(3, 12);
    expect(rec!.frontFace).toBe(false);
    expectVecClose(rec!.normal, vec3(0, 0, -1));
  });

  it('respects the (tMin, tMax) window', () => {
    expect(tri.hit(ray(vec3(0.5, 0.5, 0), vec3(0, 0, -1)), 1e-4, 2.9)).toBeNull();
    expect(tri.hit(ray(vec3(0.5, 0.5, 0), vec3(0, 0, -1)), 3.1, Infinity)).toBeNull();
  });

  it('bounding box covers all vertices (with epsilon padding)', () => {
    const box = tri.boundingBox();
    expect(box.min.x).toBeLessThanOrEqual(0);
    expect(box.max.x).toBeGreaterThanOrEqual(2);
    expect(box.min.y).toBeLessThanOrEqual(0);
    expect(box.max.y).toBeGreaterThanOrEqual(2);
    expect(box.min.z).toBeLessThanOrEqual(-3);
    expect(box.max.z).toBeGreaterThanOrEqual(-3);
  });

  it.each([1e-10, 1e-6, 1e-3, 1, 1e6, 1e11])('is hit at an edge length of %d, on its own and scaled to size 1', (edge) => {
    const small = new Triangle(vec3(0, 0, 0), vec3(edge, 0, 0), vec3(0, edge, 0), mat);
    const seen = small.hit(ray(vec3(edge / 4, edge / 4, 1), vec3(0, 0, -1)), 1e-4, Infinity);
    expect(seen?.t).toBeCloseTo(1, 12);
    const scaled = Transform.build(small, { scale: 1 / edge, rotate: vec3(0, 90, 0) });
    const hit = scaled.hit(ray(vec3(5, 0.25, -0.25), vec3(-1, 0, 0)), 1e-4, Infinity);
    expect(hit?.t).toBeCloseTo(5, 9);
  });

  it('is hit by a slanted ray however large it is scaled', () => {
    const small = new Triangle(vec3(-1e-11, -1e-11, 0), vec3(1e-11, -1e-11, 0), vec3(0, 1e-11, 0), mat);
    const scaled = Transform.build(small, { scale: 1e11 });
    // 1 up for every 50 along
    const hit = scaled.hit(ray(vec3(50, 0, 1), normalize(vec3(-50, 0, -1))), 1e-4, Infinity);
    expect(hit?.t).toBeCloseTo(Math.sqrt(2501), 9);
  });

  it('is missed by every ray that runs in its plane', () => {
    // None of its edges follows an axis, so the plane is met only up to rounding.
    const [v0, v1, v2] = [vec3(0.3, 0.1, 0.7), vec3(1.1, 0.9, -0.2), vec3(-0.4, 1.3, 0.5)];
    const tilted = new Triangle(v0, v1, v2, mat);
    const rng = new Rng(1);
    for (let i = 0; i < 2000; i++) {
      const angle = rng.range(0, 2 * Math.PI);
      const along = add(scale(sub(v1, v0), Math.cos(angle)), scale(sub(v2, v0), Math.sin(angle)));
      const middle = scale(add(add(v0, v1), v2), 1 / 3);
      const r = ray(sub(middle, scale(along, 3)), normalize(along));
      expect(tilted.hit(r, 1e-4, Infinity)).toBeNull();
    }
  });
});
