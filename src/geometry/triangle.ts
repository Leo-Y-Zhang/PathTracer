import { abs, add, cross, dot, lengthSq, normalize, scale, sub, vec3, type Vec3 } from '../vec3.js';
import type { Ray } from '../ray.js';
import { AABB } from '../aabb.js';
import { UNIT, faceNormal, type HitRecord, type Hittable } from '../hittable.js';
import type { Material } from '../materials.js';

/** A ray closer to the plane than this angle passes: the crossing point would be rounding noise. */
const GRAZING = 1e-12;

function weigh(a: number, p: Vec3, b: number, q: Vec3, c: number, r: Vec3): Vec3 {
  return vec3(a * p.x + b * q.x + c * r.x, a * p.y + b * q.y + c * r.y, a * p.z + b * q.z + c * r.z);
}

/**
 * Triangle intersected with the Moller-Trumbore algorithm (double-sided).
 * Optional per-vertex normals give smooth (Phong) shading and optional
 * per-vertex UVs give textured meshes; both are interpolated with the hit's
 * barycentric weights (v0, v1, v2 -> 1-u-v, u, v).
 */
export class Triangle implements Hittable {
  /** Least det^2 of a ray of length 1; relative to the area, so that no triangle is too small to be seen. */
  private readonly minDetSq: number;
  private readonly e1: Vec3;
  private readonly e2: Vec3;
  private readonly normal: Vec3;
  /** Same for every hit: rounding of the point and of the plane test, and how far the corners lie off the plane. */
  private readonly error: Vec3;

  constructor(
    readonly v0: Vec3,
    readonly v1: Vec3,
    readonly v2: Vec3,
    readonly material: Material,
    readonly normals?: readonly [Vec3, Vec3, Vec3],
    readonly uvs?: readonly [[number, number], [number, number], [number, number]],
  ) {
    this.e1 = sub(v1, v0);
    this.e2 = sub(v2, v0);
    const across = cross(this.e1, this.e2);
    this.minDetSq = GRAZING * GRAZING * lengthSq(across);
    this.normal = normalize(across);
    const n = this.normal;
    const reach = (a: number, b: number, c: number): number => Math.max(Math.abs(a), Math.abs(b), Math.abs(c));
    const far = vec3(reach(v0.x, v1.x, v2.x), reach(v0.y, v1.y, v2.y), reach(v0.z, v1.z, v2.z));
    const offPlane = Math.max(Math.abs(dot(n, this.e1)), Math.abs(dot(n, this.e2)));
    this.error = add(scale(far, 32 * UNIT), scale(abs(n), offPlane));
  }

  hit(r: Ray, tMin: number, tMax: number): HitRecord | null {
    const { e1, e2 } = this;
    const p = cross(r.dir, e2);
    const det = dot(e1, p);
    if (det * det <= this.minDetSq * dot(r.dir, r.dir)) return null; // parallel or degenerate

    const invDet = 1 / det;
    const s = sub(r.origin, this.v0);
    const u = dot(s, p) * invDet;
    if (u < 0 || u > 1) return null;

    const q = cross(s, e1);
    const v = dot(r.dir, q) * invDet;
    if (v < 0 || u + v > 1) return null;

    // The distance to the plane of the stored normal: one plane for all rays, so that on which side of it a ray starts
    // stays right for slivers too, whose normal is rounded a lot.
    const t = -dot(this.normal, s) / dot(this.normal, r.dir);
    if (!(t > tMin && t <= tMax)) return null;

    const w0 = 1 - u - v;
    const w1 = u;
    const w2 = v;
    // Normals without a length (some programs write "vn 0 0 0", and opposite ones cancel) say nothing: the flat one holds.
    const smooth = this.normals && weigh(w0, this.normals[0], w1, this.normals[1], w2, this.normals[2]);
    const size = smooth ? lengthSq(smooth) : 0;
    const shading = smooth && size > 0 && size < Infinity ? normalize(smooth) : this.normal;
    const { normal, frontFace } = faceNormal(r.dir, shading);
    const uv = this.uvs
      ? {
          u: w0 * this.uvs[0][0] + w1 * this.uvs[1][0] + w2 * this.uvs[2][0],
          v: w0 * this.uvs[0][1] + w1 * this.uvs[1][1] + w2 * this.uvs[2][1],
        }
      : { u, v };
    // From the corners, not along the ray: however far the ray came, the point lies on the triangle.
    const point = weigh(w0, this.v0, w1, this.v1, w2, this.v2);
    const face = this.normals && this.normal;
    return { t, point, normal, error: this.error, face, frontFace, material: this.material, uv };
  }

  boundingBox(): AABB {
    const min = vec3(
      Math.min(this.v0.x, this.v1.x, this.v2.x),
      Math.min(this.v0.y, this.v1.y, this.v2.y),
      Math.min(this.v0.z, this.v1.z, this.v2.z),
    );
    const max = vec3(
      Math.max(this.v0.x, this.v1.x, this.v2.x),
      Math.max(this.v0.y, this.v1.y, this.v2.y),
      Math.max(this.v0.z, this.v1.z, this.v2.z),
    );
    return new AABB(min, max);
  }
}
