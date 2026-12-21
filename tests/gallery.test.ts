import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { cameraFor, parseScene } from '../src/scene.js';
import { renderRows } from '../src/integrator.js';
import { decodePng, toneMap } from '../src/png.js';

// The README says `npm run render:all` reproduces the committed gallery. A full
// gallery render takes minutes; two rows of each scene at its full settings take
// a second or two and are enough, because a pixel depends only on (x, y, spp,
// seed) and the scene. A change to the rendering that leaves the committed
// pictures behind fails here.
const ROWS = 2;

describe('the committed gallery is what this code renders', () => {
  it.each(['cornell', 'spheres', 'night', 'showcase', 'skylight'])('%s', (name) => {
    const scene = parseScene(JSON.parse(readFileSync(`scenes/${name}.json`, 'utf8')));
    const { width, height, spp, maxDepth, seed, toneMapping, exposure } = scene.defaults;
    const png = decodePng(readFileSync(`renders/${name}.png`));
    expect([png.width, png.height, png.channels]).toEqual([width, height, 3]);

    const first = Math.floor(height * 0.6);
    const rows = renderRows(
      scene.world,
      cameraFor(scene, width, height),
      scene.background,
      { width, height, spp, maxDepth, seed },
      first,
      first + ROWS,
      scene.lights,
    );
    const rendered = toneMap(rows, toneMapping, exposure);
    const committed = png.pixels.subarray(first * width * 3, (first + ROWS) * width * 3);
    let different = 0;
    for (let i = 0; i < rendered.length; i++) if (rendered[i] !== committed[i]) different++;
    expect({ compared: rendered.length, different }).toEqual({ compared: ROWS * width * 3, different: 0 });
  });
});
