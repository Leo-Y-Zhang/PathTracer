/**
 * Every field that a scene may hold, with its lawful range, in one table.
 *
 * A value outside its range is refused with its place in the file. Outside them
 * the renderer does not stop: it writes a black or a wrong picture and reports
 * success. `tests/scene_fields.test.ts` walks the whole table.
 */
import { vec3, type Vec3 } from './vec3.js';

/** Both ends are lawful. */
interface Range {
  readonly low: number;
  readonly high: number;
  readonly whole?: true;
  /** The same range below zero is lawful too; what lies between is not. */
  readonly mirrored?: true;
}

export type Field = { readonly optional?: true } & (
  | { readonly shape: 'number' | 'pair' | 'triple' | 'direction' | 'number or triple'; readonly range: Range }
  | { readonly shape: 'choice'; readonly of: readonly string[] }
  /** `part` is an object or a list with rows of its own in this table. */
  | { readonly shape: 'text' | 'file name' | 'part' }
);
export type Fields = Readonly<Record<string, Field>>;

/**
 * How far out a lit surface is still lit right. A ray starts 1e-4 off a surface, and out there rounding is as long.
 * Measured on grey balls, boxes and slanted triangles that should show 0.5 of the white around them: at 2.5e11 the
 * worst shows 0.485, at 5e11 0.44, at 1e12 0.34. The Sun in metres (1.496e11) is inside. A lamp, or a floor whose near
 * part is at the origin, would be drawn right further out too, but a coordinate does not tell what it belongs to.
 */
const COORDINATE: Range = { low: -2.5e11, high: 2.5e11 };
/** A ball at the end of the coordinates may reach this far, and so may a thing that a transform moves or scales. */
export const REACH = 2 * COORDINATE.high;
/** Right up to 1e150, black or bent at 1e160, where a square is no longer a number. */
const FAR = 1e150;
/** How far a wall reaches. Rounding runs along the wall there and does no harm. */
const EXTENT: Range = { low: -FAR, high: FAR };
/** Nothing is seen from nearer than 1e-4, and beside the square of that the square of a smaller size is lost. */
const SIZE: Range = { low: 1e-10, high: COORDINATE.high };
/** A radius below zero is a ball seen from inside. */
const RADIUS: Range = { ...SIZE, mirrored: true };
/** Below zero it mirrors. It may turn light years into metres; what it blows up too far, `parseScene` refuses. */
const SCALE: Range = { low: 1e-30, high: 1e30, mirrored: true };
/** Far from 1 on either side the glass is a mirror, and stays one. */
const IOR: Range = { low: 1 / FAR, high: FAR };
/** 0 is a light switched off. Colour, intensity and exposure multiply, and the tone curve squares them. */
const LIGHT: Range = { low: 0, high: 1e30 };
/** A share of the arriving light: above 1 a surface would give back more than it gets. */
const SHARE: Range = { low: 0, high: 1 };
const COUNT: Range = { low: 1, high: Number.MAX_SAFE_INTEGER, whole: true };
/** At 1e15 the squares still mix to grey; at 1e16 every number is even and one colour is left. Below 0: the same. */
const SQUARES: Range = { low: 1e-10, high: 1e15, mirrored: true };
/** A PNG cannot be wider or higher. */
const PIXELS: Range = { low: 1, high: 2 ** 31 - 1, whole: true };

const number = (range: Range) => ({ shape: 'number', range }) as const;
const pair = (range: Range) => ({ shape: 'pair', range }) as const;
const triple = (range: Range) => ({ shape: 'triple', range }) as const;
/** Any length but 0; `low` and `high` hold for the length and for each part. */
const direction = { shape: 'direction', range: { low: 1 / FAR, high: FAR } } as const;
const text = { shape: 'text' } as const;
const part = { shape: 'part' } as const;
const choice = <const T extends readonly string[]>(...of: T) => ({ shape: 'choice', of }) as const;
const optional = <T extends object>(field: T) => ({ ...field, optional: true }) as const;

export const FIELDS = {
  scene: {
    name: optional({ shape: 'file name' } as const),
    camera: part,
    background: optional(part),
    environment: optional(part),
    render: optional(part),
    textures: optional(part),
    materials: optional(part),
    objects: part,
  },
  camera: {
    position: triple(COORDINATE),
    lookAt: triple(COORDINATE),
    up: optional(direction),
    /** Degrees. At 0 and at 180 there is no picture. */
    vfov: number({ low: 1e-9, high: 180 - 1e-9 }),
    aperture: optional(number({ low: 0, high: SIZE.high })),
    focusDist: optional(number({ low: SIZE.low, high: FAR })),
  },
  render: {
    width: optional(number(PIXELS)),
    height: optional(number(PIXELS)),
    spp: optional(number(COUNT)),
    maxDepth: optional(number(COUNT)),
    /** Every seed gives a right picture; the generator takes the lowest 32 bits of its whole part. */
    seed: optional(number({ low: -Number.MAX_SAFE_INTEGER, high: Number.MAX_SAFE_INTEGER })),
    toneMapping: optional(choice('linear', 'reinhard', 'aces')),
    exposure: optional(number({ low: 1e-30, high: LIGHT.high })),
  },
  background: {
    solid: { color: triple(LIGHT) },
    gradient: { top: triple(LIGHT), bottom: triple(LIGHT) },
    sky: {
      sun: direction,
      sunColor: optional(triple(LIGHT)),
      sunIntensity: optional(number(LIGHT)),
      /** Radians from the middle of the sun to its edge. */
      sunAngle: optional(number({ low: 0, high: Math.PI })),
      zenith: optional(triple(LIGHT)),
      horizon: optional(triple(LIGHT)),
      ground: optional(triple(LIGHT)),
    },
  },
  environment: {
    image: { path: text, intensity: optional(number(LIGHT)) },
    constant: { color: triple(LIGHT), intensity: optional(number(LIGHT)) },
  },
  textures: {
    solid: { color: triple(SHARE) },
    checker: { a: triple(SHARE), b: triple(SHARE), squares: optional(number(SQUARES)) },
    image: { path: text },
  },
  materials: {
    lambertian: { albedo: triple(SHARE) },
    textured_lambertian: { texture: text },
    metal: { albedo: triple(SHARE), roughness: optional(number(SHARE)) },
    dielectric: { ior: number(IOR) },
    rough_dielectric: { ior: number(IOR), roughness: optional(number(SHARE)) },
    ggx: { albedo: triple(SHARE), roughness: optional(number(SHARE)) },
    emissive: { color: triple(LIGHT), intensity: optional(number(LIGHT)) },
  },
  objects: {
    sphere: { center: triple(COORDINATE), radius: number(RADIUS), material: text },
    rect: {
      plane: choice('xy', 'xz', 'yz'),
      min: pair(EXTENT),
      max: pair(EXTENT),
      k: number(COORDINATE),
      material: text,
    },
    box: { min: triple(COORDINATE), max: triple(COORDINATE), material: text },
    triangle: { v0: triple(COORDINATE), v1: triple(COORDINATE), v2: triple(COORDINATE), material: text },
    mesh: { path: text, material: text },
    transform: {
      object: part,
      translate: optional(triple(COORDINATE)),
      /** Degrees; beyond this the part of a turn is lost in rounding. */
      rotate: optional(triple({ low: -1e12, high: 1e12 })),
      scale: optional({ shape: 'number or triple', range: SCALE } as const),
    },
  },
} as const satisfies Record<string, Fields | Record<string, Fields>>;

type ValueOf<F> = F extends { shape: 'number' }
  ? number
  : F extends { shape: 'pair' }
    ? [number, number]
    : F extends { shape: 'triple' | 'direction' }
      ? Vec3
      : F extends { shape: 'number or triple' }
        ? number | Vec3
        : F extends { shape: 'choice'; of: readonly (infer C)[] }
          ? C
          : F extends { shape: 'part' }
            ? unknown
            : string;
type Values<G> = { [K in keyof G]: ValueOf<G[K]> | (G[K] extends { optional: true } ? undefined : never) };
type TypedValues<T> = { [K in keyof T & string]: { type: K } & Values<T[K]> }[keyof T & string];

export function fail(path: string, expected: string, got: unknown): never {
  throw new Error(`scene: ${path}: expected ${expected}, got ${typeof got === 'number' ? got : JSON.stringify(got)}`);
}

export function asObject(v: unknown, path: string): Record<string, unknown> {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) fail(path, 'an object', v);
  return v as Record<string, unknown>;
}

function asNumber(v: unknown, path: string, { low, high, whole, mirrored }: Range): number {
  const n = typeof v === 'number' ? v : NaN;
  const size = mirrored ? Math.abs(n) : n;
  if (!(size >= low && size <= high) || (whole && !Number.isInteger(n))) {
    fail(path, `a ${whole ? 'whole ' : ''}number in [${low}, ${high}]${mirrored ? ' or its negative' : ''}`, v);
  }
  return n;
}

function asNumbers(v: unknown, path: string, count: number, range: Range): number[] {
  if (!Array.isArray(v) || v.length !== count) fail(path, `an array of ${count} numbers`, v);
  return v.map((n, i) => asNumber(n, `${path}[${i}]`, range));
}

function asTriple(v: unknown, path: string, range: Range): Vec3 {
  const [x, y, z] = asNumbers(v, path, 3, range);
  return vec3(x!, y!, z!);
}

/** The default output is `renders/<name>.png`, so the name must not lead anywhere else. */
function asFileName(v: unknown, path: string): string {
  if (typeof v !== 'string' || /[/\\:\p{Cc}]/u.test(v)) {
    fail(path, 'a name without / \\ : or control characters', v);
  }
  return v;
}

/** Check one value against its row of the table. */
export function check<F extends Field>(field: F, v: unknown, path: string): ValueOf<F> {
  return checked(field, v, path) as ValueOf<F>;
}

function checked(field: Field, v: unknown, path: string): unknown {
  switch (field.shape) {
    case 'number':
      return asNumber(v, path, field.range);
    case 'pair':
      return asNumbers(v, path, 2, field.range);
    case 'triple':
      return asTriple(v, path, field.range);
    case 'direction': {
      const { low, high } = field.range;
      const d = asTriple(v, path, { low: -high, high });
      if (Math.hypot(d.x, d.y, d.z) < low) fail(path, 'a direction with a length', v);
      return d;
    }
    case 'number or triple':
      return Array.isArray(v) ? asTriple(v, path, field.range) : asNumber(v, path, field.range);
    case 'choice':
      if (!field.of.includes(v as string)) fail(path, `one of ${field.of.join(' | ')}`, v);
      return v;
    case 'text':
      if (typeof v !== 'string') fail(path, 'a string', v);
      return v;
    case 'file name':
      return asFileName(v, path);
    case 'part':
      return v; // read with its own rows
  }
}

/** Read an object against its rows: unknown fields, missing fields and values out of range are refused. */
export function read<G extends Fields>(json: unknown, path: string, rows: G, known: readonly string[] = []): Values<G> {
  const o = asObject(json, path);
  const names = [...known, ...Object.keys(rows)];
  for (const key of Object.keys(o)) {
    // A misspelt field would be ignored in silence.
    if (!names.includes(key)) {
      throw new Error(`scene: ${path}.${key}: unknown field, expected one of ${names.join(' | ')}`);
    }
  }
  const values: Record<string, unknown> = {};
  for (const [key, field] of Object.entries(rows)) {
    const v = o[key];
    values[key] = v === undefined && field.optional ? undefined : check(field, v, `${path}.${key}`);
  }
  return values as Values<G>;
}

/** The same for an object whose `type` says which rows hold. */
export function readTyped<T extends Record<string, Fields>>(json: unknown, path: string, types: T): TypedValues<T> {
  const type = asObject(json, path)['type'];
  if (typeof type !== 'string' || !Object.hasOwn(types, type)) {
    fail(`${path}.type`, `one of ${Object.keys(types).join(' | ')}`, type);
  }
  return { type, ...read(json, path, types[type]!, ['type']) } as unknown as TypedValues<T>;
}
