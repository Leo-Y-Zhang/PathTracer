import { abs, add, axis, axisVec, scale, vec3, type Vec3 } from '../vec3.js';
import { at, type Ray } from '../ray.js';
import { AABB } from '../aabb.js';
import { UNIT, faceNormal, type HitRecord, type Hittable } from '../hittable.js';
import type { Material } from '../materials.js';

/**
 * Axis-aligned solid box. Slab intersection that also tracks which face the
 * ray enters (or exits, when the origin is inside), so the hit normal is the
 * outward normal of that face.
 */
export class Box implements Hittable {
  private readonly error: Vec3;

  constructor(
    readonly min: Vec3,
    readonly max: Vec3,
    readonly material: Material,
  ) {
    this.error = scale(add(abs(min), abs(max)), 4 * UNIT);
  }

  hit(r: Ray, tMin: number, tMax: number): HitRecord | null {
    let tEnter = -Infinity;
    let tExit = Infinity;
    let enterAxis = 0;
    let enterMinFace = true;
    let exitAxis = 0;
    let exitMinFace = false;

    for (let a = 0; a < 3; a++) {
      const o = axis(r.origin, a);
      const invD = 1 / axis(r.dir, a);
      let t0 = (axis(this.min, a) - o) * invD;
      let t1 = (axis(this.max, a) - o) * invD;
      let nearIsMinFace = true;
      if (invD < 0) {
        const tmp = t0;
        t0 = t1;
        t1 = tmp;
        nearIsMinFace = false;
      }
      if (t0 > tEnter) {
        tEnter = t0;
        enterAxis = a;
        enterMinFace = nearIsMinFace;
      }
      if (t1 < tExit) {
        tExit = t1;
        exitAxis = a;
        exitMinFace = !nearIsMinFace;
      }
      if (tExit <= tEnter) return null;
    }

    let t: number;
    let faceAxis: number;
    let minFace: boolean;
    if (tEnter > tMin && tEnter < tMax) {
      t = tEnter;
      faceAxis = enterAxis;
      minFace = enterMinFace;
    } else if (tExit > tMin && tExit < tMax) {
      t = tExit;
      faceAxis = exitAxis;
      minFace = exitMinFace;
    } else {
      return null;
    }

    const outward = axisVec(faceAxis, minFace ? -1 : 1);
    const { normal, frontFace } = faceNormal(r.dir, outward);
    // The point goes exactly onto the face.
    const face = axis(minFace ? this.min : this.max, faceAxis);
    const p = at(r, t);
    const point = vec3(faceAxis === 0 ? face : p.x, faceAxis === 1 ? face : p.y, faceAxis === 2 ? face : p.z);
    return { t, point, normal, error: this.error, frontFace, material: this.material };
  }

  boundingBox(): AABB {
    return new AABB(this.min, this.max);
  }
}
