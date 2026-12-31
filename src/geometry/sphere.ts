import { abs, add, dot, lengthSq, normalize, scale, sub, vec3, type Vec3 } from '../vec3.js';
import { at, ray, type Ray } from '../ray.js';
import { AABB } from '../aabb.js';
import { UNIT, faceNormal, type HitRecord, type Hittable } from '../hittable.js';
import { orthonormalBasis, randomUnitVector } from '../sampling.js';
import type { AreaLight } from '../lights.js';
import type { Rng } from '../rng.js';
import type { Material } from '../materials.js';

/** Equirectangular texture coordinates for a unit outward normal on the sphere. */
function sphereUV(p: Vec3): { u: number; v: number } {
  const theta = Math.acos(Math.min(1, Math.max(-1, -p.y)));
  const phi = Math.atan2(-p.z, p.x) + Math.PI;
  return { u: phi / (2 * Math.PI), v: theta / Math.PI };
}

/** 1 - cos of the half angle of a cone, from the square of its sine; written so that a narrow cone keeps its digits. */
function coneDepth(sinSq: number): number {
  return sinSq / (1 + Math.sqrt(1 - sinSq));
}

export class Sphere implements Hittable, AreaLight {
  private readonly error: Vec3;

  constructor(
    readonly center: Vec3,
    readonly radius: number,
    readonly material: Material,
  ) {
    const R = Math.abs(radius);
    this.error = scale(add(abs(center), vec3(R, R, R)), 16 * UNIT);
  }

  hit(r: Ray, tMin: number, tMax: number): HitRecord | null {
    const oc = sub(r.origin, this.center);
    const a = dot(r.dir, r.dir);
    const halfB = dot(oc, r.dir);
    // How far the line passes from the centre, against the radius. Of halfB^2 - a c nothing is left where the ball is
    // 1e8 times smaller than its distance. (Haines, Guenther, Akenine-Moller: Ray Tracing Gems, chapter 7.)
    const k = halfB / a;
    const px = oc.x - k * r.dir.x;
    const py = oc.y - k * r.dir.y;
    const pz = oc.z - k * r.dir.z;
    const R = Math.abs(this.radius);
    const inside = R * R - (px * px + py * py + pz * pz);
    if (!(inside >= 0)) return null;
    // Neither root is a difference of nearly equal numbers, and which side of the ball the ray starts on, the sign of c,
    // decides alone whether the near root lies in front of it.
    const c = dot(oc, oc) - R * R;
    const q = Math.sqrt(a * inside) + Math.abs(halfB);
    let root = halfB < 0 ? c / q : -q / a;
    const near = root > tMin;
    if (!near) root = halfB < 0 ? q / a : -c / q;
    if (!(root > tMin && root <= tMax)) return null;

    // Seen from far away the root is rounded by more than the ray is kept off a surface, and the point would lie
    // inside the ball, in the dark. The direction from the centre is right, so the point goes back onto the surface.
    let off = sub(at(r, root), this.center);
    const share = lengthSq(off) / (R * R);
    if (!(share > 0.25 && share < 4)) {
      // The ball is smaller than the last digit of its distance, and the point lies anywhere. From the middle of the
      // chord it is half a chord to the near side, against the ray, and as far to the other one.
      off = add(vec3(px, py, pz), scale(r.dir, (near ? -1 : 1) * Math.sqrt(inside / a)));
    }
    const out = normalize(off);
    const point = add(this.center, scale(out, R));
    const outward = this.radius > 0 ? out : scale(out, -1);
    const { normal, frontFace } = faceNormal(r.dir, outward);
    return { t: root, point, normal, error: this.error, frontFace, material: this.material, uv: sphereUV(outward) };
  }

  boundingBox(): AABB {
    const rv = vec3(Math.abs(this.radius), Math.abs(this.radius), Math.abs(this.radius));
    return new AABB(sub(this.center, rv), add(this.center, rv));
  }

  // Area light: from outside the sphere, sample uniformly within the cone the
  // sphere subtends (efficient and exactly matched to pdfValue). From inside,
  // every direction hits, so sample a uniform direction (solid-angle pdf 1/4pi).
  pdfValue(origin: Vec3, dir: Vec3): number {
    const distSq = lengthSq(sub(this.center, origin));
    const rSq = this.radius * this.radius;
    if (distSq <= rSq) return 1 / (4 * Math.PI);
    if (!this.hit(ray(origin, dir), 0, Infinity)) return 0;
    return 1 / (2 * Math.PI * coneDepth(rSq / distSq));
  }

  sampleTowards(origin: Vec3, rng: Rng): Vec3 {
    const toCenter = sub(this.center, origin);
    const distSq = lengthSq(toCenter);
    const rSq = this.radius * this.radius;
    if (distSq <= rSq) return randomUnitVector(rng);
    const dist = Math.sqrt(distSq);
    const u1 = rng.float();
    const u2 = rng.float();
    const depth = u1 * coneDepth(rSq / distSq);
    const cosTheta = 1 - depth;
    const sinTheta = Math.sqrt(depth * (2 - depth));
    const phi = 2 * Math.PI * u2;
    const onb = orthonormalBasis(scale(toCenter, 1 / dist));
    return normalize(
      add(
        add(scale(onb.u, Math.cos(phi) * sinTheta), scale(onb.v, Math.sin(phi) * sinTheta)),
        scale(onb.w, cosTheta),
      ),
    );
  }
}
