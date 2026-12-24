# Principles
Checked: 2026-12-24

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
- A value that would give a wrong picture is refused with its place in the scene file, `src/scene.ts`. This holds for the
  fields it knows; the row on misspelt fields shows where it does not hold yet.

## Threat model
Worth protecting: the claim that the light is correct. Wrong light still makes a good-looking picture, so nobody would
report it. Second: the files of the person who renders a scene someone sent. Left out on purpose: confining a scene to a
folder when it reads images, and limits on picture size.

| What could go wrong | What stops it | Proof |
| :-- | :-- | :-- |
| Light is gained or lost at a bounce, or a lamp falls off wrongly, which an even sky cannot show | Closed rooms of known brightness, and a floor under one lamp against the exact formula, found by aiming and by bouncing | `tests/integrator.test.ts::white furnace with multiple bounces`, `tests/closed_form.test.ts::a matt floor under one lamp against the exact answer` |
| A stretched or moved object gets a wrong normal, or glass inside it never sees its back face | Entry and exit points compared with the ellipsoid formula | `tests/closed_form.test.ts::hits lie on the surface, with the gradient as normal` |
| The search tree misses the nearest object | The same rays against every object in turn | `tests/bvh.test.ts::matches on a mixed scene` |
| Workers or a second run change the picture | Files compared by hash; two rows of each published picture rendered again | `tests/parallel.test.ts::multi-worker output is byte-identical`, `tests/gallery.test.ts::the committed gallery is what this code renders` |
| A scene's `name` contains `../` and the PNG is written outside `renders/`, over any PNG the user may write to | A name with a path separator, a colon or a control character is refused | `tests/scene_refusals.test.ts::writes nothing outside renders/` |
| A misspelt field (`backgroud`), an albedo of 5 or a sphere of radius 0 is accepted, and a wrong picture is written with success | Unknown fields, reflected colours outside 0 to 1 and things without a size are refused, with their place in the scene | `tests/scene_refusals.test.ts::a field nobody knows` |
| A small PNG texture unpacks to hundreds of megabytes (389 KB for one pixel took 400 MB) | The unpacker stops at the size that the header allows | `tests/png_decode.test.ts::stops unpacking at the size the header allows` |
| A sample that is not a number is counted as black, and the pixel is a little too dark | It is dropped so that the pixel survives, and nobody is told | OPEN: count such samples and print the number after the render |
