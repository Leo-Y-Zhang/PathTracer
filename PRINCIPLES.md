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
  not at what looks odd. The table cannot see numbers that do not fit together; the last three rows below say so.
- One rule for rounding: each hit carries a bound on its own error along each axis, worked out by the shape from its
  numbers, and the next ray starts that far off the surface, along the normal, on the side it goes to (`leave` in
  `src/hittable.ts`; Pharr, Jakob and Humphreys, Physically Based Rendering, 4th edition, section 6.8). No distance is
  fixed anywhere, so the unit of a scene does not matter. A new shape has to give such a bound;
  `tests/rounding.test.ts` tries every shape at random.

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
| A sample that is not a number counts as black, the pixel is too dark, and nobody is told | A path ends where a point, a bound, a normal or a direction is not a number, so no sky shines through a closed wall. Such samples are counted, by every worker, and the number is printed after the render. A model whose normals have no length gets the flat normal of its triangles | `tests/rounding.test.ts::are told after the render, the same number with one worker and with three`, `tests/rounding.test.ts::end the path`, `tests/rounding.test.ts::is shaded with its flat normal` |
| A scene in a large unit comes out dark or black, because a ray skips a fixed distance: at 1e-4 a room 0.002 wide lost 3 % of its light and one of 0.00002 all of it | The distance is the error bound of the hit. All lengths times a power of two, from 2^-160 to 2^160, give the same picture bit for bit | `tests/rounding.test.ts::every pixel bit for bit` |
| A ray meets the surface it leaves (dark speckles), or passes a wall (light leaks), in some unit or up to 1e6 of its sizes from the origin | The same bound: each sample on a grey thing is exactly half, and a dark room under a sky of 1e6 stays 0. Moved by 1e6 times its size, a room differs by 1e-8 of its light | `tests/rounding.test.ts::no dark speckle on grey things`, `tests/rounding.test.ts::no light leaks into a dark room`, `tests/rounding.test.ts::never meets it again` |
| Numbers that are lawful one by one do not fit together: a round lamp 100 million times smaller than its distance showed 0.69 for 0.50, a ball pressed as flat 0.62 | A form of the ball test and of the cone towards a lamp that keeps its digits: both are right to a ratio of 1e12 | `tests/rounding.test.ts::a ball lamp`, `tests/rounding.test.ts::a ball pressed` |
| Something is smaller than a number of 64 bits can hold beside its coordinates: a gap of 0.05 is right at 1e13 and lost at 1e14, a room of size 2 is 1 % off at 1e13 and 4 to 7 % at 3e13, with success | Nothing. In a closed dark room of size 2 no ray was seen to pass a wall up to 1e9 from the origin; single ones do from 1e10, and at 1e13 one sample in 36 to one in 4,000, by the place | `tests/rounding.test.ts::keeps its light at a height of` for the part that is right. Beyond it OPEN: keep the middle of the scene near the origin |
| A glass box stands exactly on a floor, so that two faces lie in one plane. Some rays then leave the glass below the floor: under a sky, 1 to 3 % of the samples in a closed dark room were lit, up to a quarter where the room is a box itself, on 1.2.0 as well | Nothing. A millionth of its size between the two is enough: then none were | OPEN: lift the box a little; two things in one plane have no order |
