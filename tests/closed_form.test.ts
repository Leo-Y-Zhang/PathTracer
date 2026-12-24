import { describe, expect, it } from 'vitest';
import { ray } from '../src/ray.js';
import { add, dot, normalize, scale, sub, vec3, type Vec3 } from '../src/vec3.js';
import { Sphere } from '../src/geometry/sphere.js';
import { Transform } from '../src/geometry/transform.js';
import { HittableList } from '../src/hittable.js';
import { Rect } from '../src/geometry/rect.js';
import { Emissive, Lambertian } from '../src/materials.js';
import { LightList } from '../src/lights.js';
import { trace } from '../src/integrator.js';
import { Rng } from '../src/rng.js';
import { expectVecClose } from './helpers.js';

const grey = new Lambertian(vec3(0.5, 0.5, 0.5));
const black = (): Vec3 => vec3(0, 0, 0);

/**
 * A sphere stretched by (a, b, c) is the surface x^2/a^2 + y^2/b^2 + z^2/c^2 = 1,
 * whose normal is the gradient (x/a^2, y/b^2, z/c^2). A wrong normal still gives a
 * smooth, plausible picture, so it is compared with the formula, not looked at.
 */
describe('a stretched sphere against the ellipsoid formula', () => {
  const axes = vec3(2, 0.5, 1.25);
  const centre = vec3(1, -2, 3);
  const ellipsoid = Transform.build(new Sphere(vec3(0, 0, 0), 1, grey), {
    scale: axes,
    translate: centre,
  });
  const gradient = (p: Vec3): Vec3 =>
    normalize(vec3(p.x / axes.x ** 2, p.y / axes.y ** 2, p.z / axes.z ** 2));

  it('hits lie on the surface, with the gradient as normal, from outside and from inside', () => {
    const rng = new Rng(11);
    let checked = 0;
    for (let i = 0; i < 2000; i++) {
      const aim = vec3(rng.range(-1, 1), rng.range(-0.3, 0.3), rng.range(-0.7, 0.7));
      const from = scale(normalize(vec3(rng.range(-1, 1), rng.range(-1, 1), rng.range(-1, 1))), 9);
      const dir = normalize(sub(aim, from));

      const entry = ellipsoid.hit(ray(add(from, centre), dir), 1e-4, Infinity);
      if (!entry) continue;
      const p = sub(entry.point, centre);
      expect((p.x / axes.x) ** 2 + (p.y / axes.y) ** 2 + (p.z / axes.z) ** 2).toBeCloseTo(1, 9);
      expect(entry.frontFace).toBe(true);
      expectVecClose(entry.normal, gradient(p), 9);

      // Going on through the solid: the ray leaves, so the normal turns against it and
      // glass has to see the back face.
      const exit = ellipsoid.hit(ray(entry.point, dir), 1e-4, Infinity);
      if (!exit) continue;
      expect(exit.frontFace).toBe(false);
      expectVecClose(exit.normal, scale(gradient(sub(exit.point, centre)), -1), 9);
      checked++;
    }
    expect(checked).toBeGreaterThan(1000);
  });
});

/**
 * Under an even sky every direction brings the same light, so a furnace cannot see a
 * light that falls off wrongly. A sphere of radiance L, radius r, at distance d, seen at
 * angle theta from the normal, lights a point by pi * L * (r/d)^2 * cos(theta); a matt
 * surface then shows albedo * L * (r/d)^2 * cos(theta), whichever way it is estimated.
 */
describe('a matt floor under one lamp against the exact answer', () => {
  const albedo = 0.5;
  const radiance = 8;
  const floor = new Rect('xz', -50, -50, 50, 50, 0, grey);
  const lampAt = (centre: Vec3, r: number): Sphere =>
    new Sphere(centre, r, new Emissive(vec3(1, 1, 1), radiance));

  const seen = (lamp: Sphere, samples: number, direct: boolean): number => {
    const world = new HittableList([floor, lamp]);
    const lights = direct ? new LightList([lamp]) : undefined;
    const rng = new Rng(5);
    const down = ray(vec3(0, 0.5, 0), vec3(0, -1, 0));
    let sum = 0;
    // Two vertices: the floor, then whatever the bounce meets. Nothing is cut off, because
    // the floor and the lamp are all there is and the lamp reflects nothing.
    for (let i = 0; i < samples; i++) sum += trace(down, world, black, rng, 2, lights).x;
    return sum / samples;
  };

  for (const [name, centre, r] of [
    ['overhead', vec3(0, 4, 0), 1],
    ['overhead, twice as far', vec3(0, 8, 0), 1],
    ['to the side', vec3(3, 4, 0), 1.5],
  ] as const) {
    const d2 = dot(centre, centre);
    const exact = albedo * radiance * (r * r / d2) * (centre.y / Math.sqrt(d2));

    it(`${name}: aiming at the lamp`, () => {
      expect(Math.abs(seen(lampAt(centre, r), 40_000, true) / exact - 1)).toBeLessThan(0.01);
    });

    it(`${name}: waiting for a bounce to find it`, () => {
      expect(Math.abs(seen(lampAt(centre, r), 1_500_000, false) / exact - 1)).toBeLessThan(0.02);
    });
  }
});
