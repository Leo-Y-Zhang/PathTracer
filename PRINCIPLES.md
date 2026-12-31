# Principles
Checked: 2026-12-31

One page for the next person who changes this code, and for anyone asked to explain it.

## Product principles
- It turns a scene written in JSON into a PNG by following light, and the brightness is meant to be right, not only
  pretty: tests compare it with answers known from a formula.
- The same command gives the same file, byte for byte, with one worker or many, on the same Node version.
- It needs Node and nothing else at run time.
- It is a program to read and check. Speed, a viewer, volumes, colour spectra and noise removal are left out.
- A scene file is treated as a program you chose to run. Do not render a scene from a stranger without reading it.

## Design principles
- Chance comes only from the pixel, the sample number and the seed, never from the clock or the order of work,
  `src/rng.ts`.
- One pixel does not know about any other, so rows can be shared among workers without changing a byte,
  `src/integrator.ts`, `src/parallel.ts`.
- A light is found in two ways, by aiming at it and by bouncing into it. Both use the same density function, so their
  weights add up to one, `src/lights.ts`.
- Correction tables are computed from the material when it is made. No number is copied in from outside,
  `src/ggx-energy.ts`.
- Every field of a scene has its lawful range in one table, `src/scene-fields.ts`, and is read only through it. A value
  outside is refused with its place in the scene file. A range ends where a rendered picture turned wrong, or before,
  not at what looks odd. The table cannot see numbers that do not fit together; the last row below says so.
- A ray starts a little off the surface it leaves, and further off the larger its coordinates are (`firstHit` in
  `src/integrator.ts`); a point on a ball is put back onto the ball (`src/geometry/sphere.ts`). So metres and
  kilometres give the same picture. The unit must not be so large that things become smaller than that little bit: see
  the row on tiny scenes below.

## Threat model
Worth protecting: the claim that the light is correct. Wrong light still makes a good-looking picture, so nobody would
report it. Second: the files of the person who renders a scene someone sent. Left out on purpose: confining a scene to a
folder when it reads images, and limits on picture size.

| What could go wrong | What stops it | Proof |
| :-- | :-- | :-- |
| Light is gained or lost at a bounce, or a lamp falls off wrongly, which an even sky cannot show | Closed rooms of known brightness, and a floor under one lamp against the exact formula, found by aiming and by bouncing | `tests/integrator.test.ts::white furnace with multiple bounces`, `tests/closed_form.test.ts::a matt floor under one lamp against the exact answer` |
| A stretched or moved object gets a wrong normal, or glass inside it never sees its back face | Entry and exit points compared with the ellipsoid formula | `tests/closed_form.test.ts::hits lie on the surface, with the gradient as normal` |
| The search tree misses the nearest object | The same rays against every object in turn | `tests/bvh.test.ts::matches on a mixed scene` |
| Workers or a second run change the picture | Files compared by hash; two rows of each published picture rendered again on every push, and every picture in full when something that decides a pixel changes and once a month | `tests/parallel.test.ts::multi-worker output is byte-identical`, `tests/gallery.test.ts::the committed gallery is what this code renders`, `.github/workflows/gallery.yml` |
| A scene's `name` contains `../` and the PNG is written outside `renders/`, over any PNG the user may write to | A name with a path separator, a colon or a control character is refused | `tests/scene_refusals.test.ts::writes nothing outside renders/` |
| A misspelt field (`backgroud`), an albedo of 5 or a sphere of radius 0 is accepted, and a wrong picture is written with success | Unknown fields, reflected colours outside 0 to 1 and things without a size are refused, with their place in the scene | `tests/scene_refusals.test.ts::a field nobody knows` |
| A number that the renderer cannot use (exposure 0, a background of -1, a view of 180 degrees) gives a black picture and success | Each field is tried at both ends of its range, where the light must still be a number, and one step outside, where it must be refused | `tests/scene_fields.test.ts::both ends of its range`, `tests/scene_refusals.test.ts::a value that gave a black or a wrong picture` |
| A thing far from the camera or from the origin comes out too dark, because a rounded point lies below its own surface | The same grey things from size 1 to the end of the coordinates, which must reflect half of the light | `tests/scene_fields.test.ts::grey things reflect half of the light`, `tests/scene_fields.test.ts::the Earth keeps its light` |
| A new field is read past the table, so nothing checks it | The test writes down every field that the parser reads and compares the list with the table | `tests/scene_fields.test.ts::is not read by the parser` |
| A small PNG texture unpacks to hundreds of megabytes (389 KB for one pixel took 400 MB) | The unpacker stops at the size that the header allows | `tests/png_decode.test.ts::stops unpacking at the size the header allows` |
| A sample that is not a number is counted as black, and the pixel is a little too dark | It is dropped so that the pixel survives, and nobody is told | OPEN: count such samples and print the number after the render |
| A scene in a very large unit, where all lengths are below about 1e-4 (a room times 0.00001, the Earth in light years), comes out black with success, because a ray starts 1e-4 off a surface | Nothing | OPEN: make that distance a share of the size of the scene; until then choose a unit in which things measure about 1 |
| A narrow gap very far from the origin is skipped: at coordinates of 1e13 a ray starts 0.14 off a surface, so a table with a lamp 0.05 above it shows 0.06 for 0.50, with success | Nothing. At 3e12 the same lamp is still right, and so is a gap of 0.2 at 1e13 | OPEN: compare the gaps with the coordinates when the scene is read; until then put the middle of the scene near the origin |
| Numbers that are lawful one by one do not fit together: a round lamp 100 million times smaller than its distance, or a ball pressed 10 million times flat, still gives a wrong picture | Nothing. Counting samples that are not a number would not tell: the light stays a number, 0.695 for 0.500 with that lamp | OPEN: compare the size of a thing with its distance when the scene is read |
