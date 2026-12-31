import { ZERO, add, dot, isFiniteVec, maxComponent, mul, neg, normalize, scale, vec3, type Vec3 } from './vec3.js';
import type { Ray } from './ray.js';
import { leave, type Hittable } from './hittable.js';
import type { Camera } from './camera.js';
import type { LightList } from './lights.js';
import { stratifiedOffset } from './sampling.js';
import { pixelRng, type Rng } from './rng.js';

/** Environment radiance for rays that leave the scene. */
export type Background = (r: Ray) => Vec3;

/** Bounce index at which russian roulette starts. */
const RR_START_DEPTH = 3;
const RR_MIN_P = 0.05;
const RR_MAX_P = 0.95;
/** What a path is worth that ran into something that is not a number: the sample counts as black, and is counted. */
const LOST: Vec3 = vec3(NaN, NaN, NaN);

/** MIS power heuristic (beta = 2) for one sample of each strategy. */
function powerHeuristic(a: number, b: number): number {
  const a2 = a * a;
  const denom = a2 + b * b;
  return denom > 0 ? a2 / denom : 0;
}

function isBlack(v: Vec3): boolean {
  return v.x <= 0 && v.y <= 0 && v.z <= 0;
}

/**
 * Iterative unidirectional path tracer with optional next-event estimation.
 *
 * Without `lights`, this is the classic estimator: L = sum over bounces of
 * throughput * emitted, throughput accumulating BRDF * cos / pdf at each vertex.
 *
 * With `lights`, every non-specular vertex also samples a light directly (a
 * shadow ray gives visibility for free by taking the nearest hit's emission),
 * and the two strategies - light sampling and BSDF sampling - are combined with
 * the MIS power heuristic so neither double-counts. Emission reached by a BSDF
 * bounce is weighted by w_bsdf; emission reached by the light sample by w_light.
 * Emission after a specular bounce (or straight from the camera) is taken in
 * full, since NEE cannot sample a delta BSDF. This leaves the estimator
 * unbiased (the furnace tests still hold) while cutting variance sharply.
 *
 * When the LightList carries an environment light, the background is one of
 * the sampled lights, so the same bookkeeping extends to rays that leave the
 * scene: an NEE shadow ray that escapes contributes the environment radiance
 * (weighted by w_light), and a BSDF ray that escapes has its background
 * contribution weighted by w_bsdf against the mixture pdf. Without an
 * environment light the escape contribution stays unweighted, because the
 * light-sampling strategy then has zero density on escaping directions.
 *
 * Russian roulette starts after RR_START_DEPTH bounces: a path survives with
 * probability p = clamp(max(throughput)) and is compensated by 1/p.
 */
export function trace(
  r: Ray,
  world: Hittable,
  background: Background,
  rng: Rng,
  maxDepth: number,
  lights?: LightList,
): Vec3 {
  let radiance = ZERO;
  let throughput = vec3(1, 1, 1);
  let current = r;
  // The camera ray behaves like a specular bounce: its emission is taken whole.
  let specular = true;
  let prevOrigin = r.origin;
  let prevPdfBsdf = 0;
  const nee = lights !== undefined && lights.count > 0;
  const envNee = nee && lights.environment !== undefined;

  for (let depth = 0; depth < maxDepth; depth++) {
    // A ray that is not a number misses every wall and would bring the light of the sky into a closed room.
    if (!isFiniteVec(current.origin) || !isFiniteVec(current.dir)) return LOST;
    const hit = world.hit(current, 0, Infinity);
    if (!hit) {
      if (!envNee || specular) {
        radiance = add(radiance, mul(throughput, background(current)));
      } else {
        // The environment is in the light mixture, so this escape could also
        // have been reached by the light-sampling strategy: MIS-weight it.
        const w = powerHeuristic(prevPdfBsdf, lights.pdf(prevOrigin, current.dir));
        radiance = add(radiance, scale(mul(throughput, background(current)), w));
      }
      break;
    }

    const emitted = hit.material.emitted();
    if (!isBlack(emitted)) {
      if (!nee || specular) {
        radiance = add(radiance, mul(throughput, emitted));
      } else {
        // MIS-weight the emission we found by BSDF sampling against the chance
        // the light-sampling strategy would have aimed here from the last vertex.
        const w = powerHeuristic(prevPdfBsdf, lights.pdf(prevOrigin, current.dir));
        radiance = add(radiance, scale(mul(throughput, emitted), w));
      }
    }

    const m = hit.material;
    const wo = neg(normalize(current.dir));

    if (nee && !m.isSpecular) {
      const s = lights.sample(hit.point, rng);
      if (s && s.pdf > 0) {
        const cosL = dot(s.dir, hit.normal);
        if (cosL > 0) {
          const shadow = world.hit(leave(hit, s.dir), 0, Infinity);
          // The sampled radiance: an emissive surface the shadow ray hits, or
          // the environment when it escapes the scene entirely.
          const emitted = shadow
            ? shadow.material.emitted()
            : envNee
              ? lights.environment!.radiance(s.dir)
              : ZERO;
          if (!isBlack(emitted)) {
            const f = m.evalBrdf(wo, s.dir, hit);
            const w = powerHeuristic(s.pdf, m.scatterPdf(wo, s.dir, hit));
            const contrib = scale(mul(mul(throughput, f), emitted), (cosL * w) / s.pdf);
            radiance = add(radiance, contrib);
          }
        }
      }
    }

    const scattered = m.scatter(current, hit, rng);
    if (!scattered) break;

    throughput = mul(throughput, scattered.attenuation);
    specular = m.isSpecular;
    prevOrigin = hit.point;
    prevPdfBsdf = m.isSpecular ? 0 : m.scatterPdf(wo, scattered.ray.dir, hit);
    current = leave(hit, scattered.ray.dir);

    if (depth + 1 >= RR_START_DEPTH) {
      const p = Math.min(RR_MAX_P, Math.max(RR_MIN_P, maxComponent(throughput)));
      if (rng.float() >= p) break;
      throughput = scale(throughput, 1 / p);
    }
  }

  return radiance;
}

/** Filled in while rendering. */
export interface Tally {
  /** Samples whose path or colour is not a finite number. They count as black, so their pixels are too dark. */
  notANumber: number;
}

export interface RenderSettings {
  width: number;
  height: number;
  /** Samples per pixel. */
  spp: number;
  maxDepth: number;
  seed: number;
}

/**
 * Average `spp` stratified samples for one pixel. Depends only on (x, y, spp,
 * seed), so a pixel's value is independent of which rows/tiles/workers are
 * rendered alongside it - this is what makes tiled and parallel rendering
 * byte-identical to a single-threaded pass.
 */
function samplePixel(
  x: number,
  y: number,
  world: Hittable,
  camera: Camera,
  background: Background,
  settings: RenderSettings,
  lights: LightList | undefined,
  tally: Tally | undefined,
): [number, number, number] {
  const { width, height, spp, maxDepth, seed } = settings;
  let r = 0;
  let g = 0;
  let b = 0;
  for (let s = 0; s < spp; s++) {
    const rng = pixelRng(x, y, s, seed);
    const j = stratifiedOffset(s, spp, rng);
    const u = (x + j.x) / width;
    const v = 1 - (y + j.y) / height;
    const c = trace(camera.getRay(u, v, rng), world, background, rng, maxDepth, lights);
    // A degenerate sample must not poison the pixel, nor go unnoticed.
    if (tally && !Number.isFinite(c.x + c.y + c.z)) tally.notANumber++;
    if (Number.isFinite(c.x)) r += c.x;
    if (Number.isFinite(c.y)) g += c.y;
    if (Number.isFinite(c.z)) b += c.z;
  }
  return [r / spp, g / spp, b / spp];
}

/**
 * Render the horizontal band of rows [rowStart, rowEnd) into a buffer of just
 * those rows (length width*(rowEnd-rowStart)*3). Each band is independent, so
 * concatenating bands reproduces a full renderScene exactly.
 */
export function renderRows(
  world: Hittable,
  camera: Camera,
  background: Background,
  settings: RenderSettings,
  rowStart: number,
  rowEnd: number,
  lights?: LightList,
  tally?: Tally,
): Float64Array {
  const { width } = settings;
  const img = new Float64Array(width * (rowEnd - rowStart) * 3);
  for (let y = rowStart; y < rowEnd; y++) {
    for (let x = 0; x < width; x++) {
      const [r, g, b] = samplePixel(x, y, world, camera, background, settings, lights, tally);
      const i = ((y - rowStart) * width + x) * 3;
      img[i] = r;
      img[i + 1] = g;
      img[i + 2] = b;
    }
  }
  return img;
}

/**
 * Render to a linear-radiance RGB buffer (row-major, top row first).
 * Deterministic: each sample's RNG is seeded only from (x, y, sample, seed).
 */
export function renderScene(
  world: Hittable,
  camera: Camera,
  background: Background,
  settings: RenderSettings,
  onRow?: (rowsDone: number, totalRows: number) => void,
  lights?: LightList,
  tally?: Tally,
): Float64Array {
  const { width, height } = settings;
  const img = new Float64Array(width * height * 3);

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [r, g, b] = samplePixel(x, y, world, camera, background, settings, lights, tally);
      const i = (y * width + x) * 3;
      img[i] = r;
      img[i + 1] = g;
      img[i + 2] = b;
    }
    onRow?.(y + 1, height);
  }

  return img;
}
