import { add, dot, neg, scale, vec3, type Vec3 } from './vec3.js';
import { ray, type Ray } from './ray.js';
import { AABB } from './aabb.js';
import type { Material } from './materials.js';

export interface HitRecord {
  /** Ray parameter of the hit. */
  t: number;
  point: Vec3;
  /** Unit normal, always oriented to oppose the incident ray. */
  normal: Vec3;
  /**
   * Bound on what rounding can do here, along each axis: how far `point` may lie from the surface, plus what the test of
   * the next ray against the same surface may be wrong by. Each shape works it out from its own numbers.
   */
  error: Vec3;
  /** The normal of the surface itself, on either side, where `normal` is a smoothed one. */
  face?: Vec3 | undefined;
  /** True when the ray hit the geometric outside of the surface. */
  frontFace: boolean;
  material: Material;
  /** Surface texture coordinates in [0, 1]^2, when the geometry provides them. */
  uv?: { u: number; v: number } | undefined;
}

/** One operation on 64-bit numbers is wrong by at most this share of its result. */
export const UNIT = 2 ** -53;

/**
 * The ray that leaves a hit. It starts outside the box that the error bound draws around the point, on the side it goes
 * to, so it cannot meet the surface it leaves; and nothing else is skipped. No distance is fixed, so the unit of a scene
 * does not matter. (Pharr, Jakob, Humphreys: Physically Based Rendering, 4th edition, section 6.8.6.)
 */
export function leave(hit: HitRecord, dir: Vec3): Ray {
  const n = hit.face ?? hit.normal;
  const e = hit.error;
  const off = Math.abs(n.x) * e.x + Math.abs(n.y) * e.y + Math.abs(n.z) * e.z;
  return ray(add(hit.point, scale(n, dot(dir, n) < 0 ? -off : off)), dir);
}

export interface Hittable {
  /** The nearest hit with tMin < t <= tMax. */
  hit(r: Ray, tMin: number, tMax: number): HitRecord | null;
  boundingBox(): AABB;
}

/**
 * Orient an outward geometric normal against the incident ray direction and
 * record which side was hit (needed by dielectrics to pick the IOR ratio).
 */
export function faceNormal(rayDir: Vec3, outward: Vec3): { normal: Vec3; frontFace: boolean } {
  const frontFace = dot(rayDir, outward) < 0;
  return { normal: frontFace ? outward : neg(outward), frontFace };
}

/** Brute-force container: tests every object, keeps the closest hit. */
export class HittableList implements Hittable {
  constructor(readonly objects: readonly Hittable[]) {}

  hit(r: Ray, tMin: number, tMax: number): HitRecord | null {
    let closest: HitRecord | null = null;
    let closestT = tMax;
    for (const obj of this.objects) {
      const rec = obj.hit(r, tMin, closestT);
      if (rec) {
        closest = rec;
        closestT = rec.t;
      }
    }
    return closest;
  }

  boundingBox(): AABB {
    if (this.objects.length === 0) return new AABB(vec3(0, 0, 0), vec3(0, 0, 0));
    let box = this.objects[0]!.boundingBox();
    for (let i = 1; i < this.objects.length; i++) {
      box = AABB.surrounding(box, this.objects[i]!.boundingBox());
    }
    return box;
  }
}
