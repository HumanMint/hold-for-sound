import test from 'node:test';
import assert from 'node:assert/strict';
import { ENVIRONMENTS, predict } from '../public/predict.js';
import { metresPerPixel, zoomFor, tiles, toScreen, sample, heard, edge, hit, place, leaderUntil, labelSides, ringStep, compass, clearSpot, easeOut, morph, heardOn, heardNow, clocks, moving, trustLeftS, mmss, audibleIn, wording } from '../public/map-geo.js';
import { staleAfter } from '../public/status.js';

const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg ?? ''} expected ${b} ± ${tol}, got ${a}`);

test('scale matches Web Mercator: the equator is 40,075 km round', () => {
  near(metresPerPixel(0, 0) * 256, 40075017, 10);
  near(metresPerPixel(60, 10), metresPerPixel(0, 10) / 2, 0.01);
});

test('zoom is the closest one that still shows the wanted radius', () => {
  const lat = 33.938;
  for (const [w, h] of [[320, 272], [390, 293], [900, 675], [1600, 900]]) {
    const z = zoomFor(lat, w, h, 12000);
    assert.ok((Math.min(w, h) / 2) * metresPerPixel(lat, z) >= 12000, `${w}x${h} shows 12 km`);
    assert.ok((Math.min(w, h) / 2) * metresPerPixel(lat, z + 1) < 12000, `${w}x${h} is not zoomed out further than needed`);
  }
});

test('tiles cover the box, with the set at its centre', () => {
  // 0°N 0°E is the corner shared by the four middle tiles of zoom 1.
  const four = tiles({ lat: 0, lon: 0 }, 1, 200, 100);
  assert.deepEqual(four.map((t) => [t.z, t.x, t.y, t.left, t.top]), [[1, 0, 0, -156, -206], [1, 1, 0, 100, -206], [1, 0, 1, -156, 50], [1, 1, 1, 100, 50]]);

  // Santa Monica Bay at zoom 11 is tile 350/818 (checked against the slippy-map formula by hand).
  const site = { lat: 33.938, lon: -118.44 };
  const got = tiles(site, 11, 390, 293);
  const home = got.find((t) => t.left <= 195 && t.left + 256 > 195 && t.top <= 146.5 && t.top + 256 > 146.5);
  assert.deepEqual([home.x, home.y], [350, 818]);
  const left = Math.min(...got.map((t) => t.left));
  const top = Math.min(...got.map((t) => t.top));
  assert.ok(left <= 0 && top <= 0 && Math.max(...got.map((t) => t.left)) + 256 >= 390 && Math.max(...got.map((t) => t.top)) + 256 >= 293);
  assert.ok(got.length <= 9, 'no tiles that are out of view');

  // High-density screens: the next zoom's tiles at half size, over the same ground.
  const sharp = tiles(site, 11, 390, 293, 1);
  assert.ok(sharp.every((t) => t.z === 12 && t.size === 128));
  near(Math.min(...sharp.map((t) => t.left)), left, 128);
});

test('tiles wrap around the date line and stop at the poles', () => {
  const got = tiles({ lat: 80, lon: 179.9 }, 2, 600, 600);
  assert.ok(got.every((t) => t.x >= 0 && t.x < 4 && t.y >= 0 && t.y < 4));
  assert.ok(got.some((t) => t.x === 0) && got.some((t) => t.x === 3));
});

test('north is up and the set is in the middle', () => {
  const view = { w: 400, h: 300, mpp: 50 };
  assert.deepEqual(toScreen(view, { x: 0, y: 0 }), { x: 200, y: 150 });
  assert.deepEqual(toScreen(view, { x: 1000, y: 2000 }), { x: 220, y: 110 });
});

const site = { lat: 34, lon: -118, elevM: 0 };
// An airliner 10 nm due south at 3000 ft, flying north at 250 kt: overhead in about 144 s.
const inbound = { hex: 'abc123', category: 'A3', lat: 34 - 10 / 60, lon: -118, alt_baro: 3000, gs: 250, track: 0 };
const { path } = predict(inbound, site, { ...ENVIRONMENTS.outdoors, floor: -Infinity });

test('an aircraft moves along its path between samples', () => {
  const a = sample(path, 't', 0);
  const b = sample(path, 't', 5);
  near(b.y - a.y, 250 * 0.5144 * 5, 1, 'five seconds of flight');
  near(a.heading, 0, 1e-9, 'heading north');
  assert.equal(a.off, false);
  near(sample(path, 't', 3).y, (sample(path, 't', 2).y + sample(path, 't', 4).y) / 2, 1e-6);
});

test('an aircraft waits at the end of its path', () => {
  assert.equal(sample(path, 't', 9999).off, true);
  assert.equal(sample(path, 't', 9999).y, path.at(-1).y);
  assert.equal(sample(path, 't', -9999).y, path[0].y);
  const hover = [{ t: 0, heardAt: 1, x: 5, y: 5, alt: 200, dist: 200, db: 60 }];
  assert.equal(sample(hover, 't', 3).x, 5);
  assert.equal(sample(hover, 't', 3).heading, undefined);
});

test('the sound heard now was made further back along the path', () => {
  // 100 s in, the aircraft is 5.7 km south, closing at 3/8 the speed of sound: what is heard is 26 s old.
  const now = sample(path, 't', 100);
  const source = sample(path, 'heardAt', 100);
  near(source.heardAt, 100, 1e-9);
  near(source.t + source.dist / 343, 100, 0.01, 'left the aircraft, then crossed the distance');
  near(100 - source.t, 26.5, 1, 'age of the sound');
  near(now.y - source.y, (100 - source.t) * 250 * 0.5144, 1, 'that far behind the aircraft');
  // 10 nm away the sound is 54 s old, further back than the path reaches: nothing to mark.
  assert.equal(sample(path, 'heardAt', 0).off, true);
});

test('the heard stretch matches the predicted window', () => {
  const floor = ENVIRONMENTS.outdoors.floor;
  const w = predict(inbound, site, ENVIRONMENTS.outdoors);
  const runs = heard(path, floor, 0);
  assert.equal(runs.length, 1);
  const run = runs[0];
  near(run[0].db, floor, 1e-9, 'starts where it crosses the floor');
  near(run.at(-1).db, floor, 1e-9, 'ends where it drops below it');
  assert.ok(run.every((p) => p.db >= floor - 1e-9));
  near(run[1].heardAt, w.startS, 0.01, 'first whole sample is the window start');
  near(run.at(-2).heardAt, w.endS, 0.01);
  assert.ok(run[0].y < 0 && run.at(-1).y > 0, 'spans the set, south to north');
});

test('the heard stretch drops what has already been heard', () => {
  const floor = ENVIRONMENTS.outdoors.floor;
  const late = heard(path, floor, 150)[0];
  near(late[0].heardAt, 150, 1e-6, 'starts at the sound arriving now');
  assert.ok(late[0].y > heard(path, floor, 0)[0][0].y);
  assert.deepEqual(heard(path, floor, 9999), []);
  assert.deepEqual(heard(path, 200, 0), [], 'never that loud');
});

test('a path eases into its new shape, matched by time, and lands on it exactly', () => {
  // Heading north, then corrected to north-east and cut short (on final, it ends at touchdown).
  const old = Array.from({ length: 6 }, (_, i) => ({ t: i * 2, x: 0, y: i * 100, db: 60 }));
  const next = Array.from({ length: 3 }, (_, i) => ({ t: i * 2 + 1, x: i * 70, y: i * 70, db: 70 }));
  const ease = morph(old, next, 't');
  const start = ease(0);
  assert.deepEqual(start.slice(0, 3).map((p) => [p.t, p.x, p.y, p.db]), [[1, 0, 50, 60], [3, 0, 150, 60], [5, 0, 250, 60]], 'each new point starts where the old path was at its time');
  assert.deepEqual(start.slice(3).map((p) => [p.t, p.y]), [[6, 300], [8, 400], [10, 500]], 'and the old path runs on past the new end');
  const half = ease(0.5);
  assert.equal(half, start, 'every frame writes into the same points');
  assert.deepEqual(half.slice(3).map((p) => [p.t, p.x, p.y]), [[5.5, 70, 220], [6.5, 70, 270], [7.5, 70, 320]], 'which close in on the new end');
  assert.ok(half.every((p, i) => !i || p.t >= half[i - 1].t), 'in order of time throughout');
  assert.equal(ease(1), next, 'at the end it is the new path itself');

  // Longer than before (a takeoff becomes a climb-out): the new stretch grows out of the old end.
  const grow = morph(next, old, 't')(0);
  assert.equal(grow.length, old.length);
  assert.deepEqual([grow[0].y, grow.at(-1).x, grow.at(-1).y], [0, 140, 140]);
  assert.equal(morph([], next, 't')(0), next, 'nothing to ease from: it appears');
});

test('a path that has not changed does not ease', () => {
  const path = Array.from({ length: 5 }, (_, i) => ({ t: i * 2, x: i * 100, y: 0, db: 50 }));
  assert.equal(morph(path.map((p) => ({ ...p })), path, 't')(0), path, 'the same points: it is the new path at once');
  const close = path.map((p) => ({ ...p, db: p.db + 0.1 }));
  assert.notEqual(morph(close, path, 't')(0), path, 'any change eases');
  assert.equal(morph(close, path, 't', { db: 0.2 })(0), path, 'unless it is too small to count');
});

test('while a path eases, its warning band is the newest prediction’s, only placed on the line as drawn', () => {
  // Case: corrected from 40 dB to 60 dB with a 45 dB floor. The eased line is below the floor through
  // 200 ms, and the band was missing until then; it shows from the first frame, as wide as 60 dB.
  const floor = 45;
  const line = (db, x) => Array.from({ length: 30 }, (_, i) => ({ t: i * 2, heardAt: i * 2 + 3, x, y: i * 100, db }));
  const latest = line(60, 0);
  const shown = morph(line(40, 50), latest, 't')(easeOut(200 / 1500));
  assert.ok(shown.every((p) => p.db < floor), 'the eased line is still under the floor at 200 ms');
  assert.deepEqual(heard(shown, floor, 0), [], 'so the old way drew no band');
  const runs = heardOn(latest, shown, floor, 0);
  assert.equal(runs.length, 1);
  assert.ok(runs[0].every((q) => q.db === 60), 'its emphasis is the newest level');
  assert.deepEqual([runs[0][0].heardAt, runs[0].at(-1).heardAt], [heard(latest, floor, 0)[0][0].heardAt, 61], 'its ends are the newest');
  assert.ok(runs[0].every((q) => q.x > 0 && q.x < 50), 'and it is drawn where the eased line is');
  assert.equal(heardOn(latest, latest, floor, 0)[0].length, heard(latest, floor, 0)[0].length, 'with nothing easing it is heard() itself');
});

test('reduced motion stops where things are drawn, never when they are heard', () => {
  // Case: a window that starts 2 s after the poll, drawn 3 s after it. The aircraft stays where the
  // update put it, and the "heard now" ring shows, as the label's hold does.
  const path = Array.from({ length: 30 }, (_, i) => ({ t: i * 2, heardAt: i * 2, x: 0, y: i * 100, db: i >= 1 ? 60 : 30 }));
  const { draw, real } = clocks(3, true, 120);
  assert.equal(draw, 0, 'the aircraft does not move');
  assert.equal(heardNow(path, 45, real), true, 'what is heard keeps time');
  assert.equal(heardNow(path, 45, draw), false, 'the drawing clock would have said it was not heard yet');
  assert.deepEqual(clocks(3, false, 120), { draw: 3, real: 3 });
  assert.deepEqual(clocks(500, false, 120), { draw: 120, real: 120 }, 'both stop once the data is too old');
});

test('the map only asks for frames while something on it moves', () => {
  const at = { onScreen: true, reduced: false, fresh: true, tracks: 0, eased: -Infinity, now: 10_000, ms: 1500 };
  assert.equal(moving(at), false, 'an empty map, or only parked aircraft, sits still');
  assert.equal(moving({ ...at, tracks: 2 }), true, 'aircraft flying their paths');
  assert.equal(moving({ ...at, eased: 9000 }), true, 'a correction easing in');
  assert.equal(moving({ ...at, eased: 8000 }), false, 'and once it has');
  assert.equal(moving({ ...at, tracks: 2, fresh: false }), false, 'old data does not move');
  assert.equal(moving({ ...at, tracks: 2, reduced: true }), false, 'nor does anything with reduced motion');
  assert.equal(moving({ ...at, tracks: 2, onScreen: false }), false, 'nor with the map scrolled out of sight');
});

test('easing is quick to start and lands gently', () => {
  assert.deepEqual([-1, 0, 0.5, 1, 2].map(easeOut), [0, 0, 0.75, 1, 1]);
});

test('off-screen aircraft are pinned to the edge in their direction', () => {
  assert.deepEqual(edge({ x: 100, y: 80 }, 400, 300, 20), { x: 100, y: 80, off: false });
  assert.deepEqual(edge({ x: 1200, y: 150 }, 400, 300, 20), { x: 380, y: 150, off: true });
  const corner = edge({ x: -1800, y: -1350 }, 400, 300, 20);
  near(corner.x, 20 + (180 - 130 * (4 / 3)), 1e-9); // top edge is reached first on a 4:3 diagonal
  near(corner.y, 20, 1e-9);
});

test('a tap picks the nearest aircraft within reach, and labels count', () => {
  const marks = [
    { hex: 'a', x: 100, y: 100 },
    { hex: 'b', x: 130, y: 100, box: { x: 142, y: 90, w: 80, h: 20 } },
  ];
  assert.equal(hit(marks, 104, 103), 'a');
  assert.equal(hit(marks, 120, 100), 'b');
  assert.equal(hit(marks, 200, 100), 'b', 'on its label');
  assert.equal(hit(marks, 100, 123), null, 'out of reach');
  assert.equal(hit([], 5, 5), null);

  // An aircraft that will be heard, with parked ones around it: a near miss still picks it.
  const apron = [{ hex: 'parked', x: 100, y: 100 }, { hex: 'heard', x: 112, y: 100, loud: true }];
  assert.equal(hit(apron, 104, 100), 'heard', '4 px from the parked one, 8 from the one that matters');
  assert.equal(hit(apron, 100, 100), 'parked', 'but a tap right on the parked one picks it');
  assert.equal(hit(apron, 140, 100), null, 'the head start does not lengthen the reach');
});

test('labels avoid each other, the edges and reserved boxes', () => {
  const label = (hex, x, y, must) => ({ hex, x, y, w: 80, h: 20, must });
  const overlap = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

  const two = place([label('a', 100, 100), label('b', 104, 104)], 400, 300);
  assert.equal(two.get('a').side, 0, 'first choice is to the right');
  assert.ok(!overlap(two.get('a'), two.get('b')));

  const atEdge = place([label('a', 380, 150)], 400, 300);
  assert.equal(atEdge.get('a').side, 1, 'no room on the right, so left');
  // Pinned in the top-right corner with the left taken: the label goes below and slides in from the edge.
  const corner = place([label('a', 382, 18)], 400, 300, [{ x: 250, y: 0, w: 120, h: 30 }]).get('a');
  assert.deepEqual([corner.side, corner.x, corner.y], [3, 318, 30]);

  const taken = [{ x: 0, y: 0, w: 400, h: 300 }];
  assert.equal(place([label('a', 100, 100)], 400, 300, taken).size, 0, 'left out when nothing is clear');
  const forced = place([label('a', 390, 295, true)], 400, 300, taken).get('a');
  assert.ok(forced.x + forced.w <= 398 && forced.y + forced.h <= 298, 'a selected label is kept, on screen');

  // No room for the full wording anywhere, but the short one fits to the right.
  const tight = [{ x: 262, y: 100, w: 20, h: 100 }, { x: 60, y: 100, w: 130, h: 100 }, { x: 190, y: 60, w: 60, h: 78 }, { x: 190, y: 162, w: 60, h: 60 }];
  assert.equal(place([label('a', 200, 150)], 400, 300, tight).size, 0);
  const short = place([{ ...label('a', 200, 150), narrow: 40 }], 400, 300, tight).get('a');
  assert.deepEqual([short.side, short.w, short.short], [0, 40, true]);
  assert.equal(two.get('a').short, false);

  const below = place([{ ...label('a', 200, 150), order: [3, 2, 0, 1] }], 400, 300);
  assert.equal(below.get('a').side, 3, 'takes the first side it was given');

  // Right, left, above and below are all blocked: it goes to a corner rather than being dropped.
  const hemmed = [{ x: 212, y: 146, w: 60, h: 8 }, { x: 128, y: 146, w: 60, h: 8 }, { x: 196, y: 120, w: 8, h: 10 }, { x: 196, y: 170, w: 8, h: 10 }];
  const cornered = place([label('a', 200, 150)], 400, 300, hemmed).get('a');
  assert.equal(cornered.side, 4, 'up and to the right');
  assert.ok(!hemmed.some((b) => overlap(b, cornered)));
});

test('labels stay on the clear side they found, even ahead or at a corner', () => {
  const label = { hex: 'a', x: 200, y: 150, w: 80, h: 20, order: [2, 3, 1, 0] };
  for (const was of [0, 4]) {
    const next = (busy) => place([{ ...label, was }], 400, 300, busy).get('a');
    const kept = next([]);
    assert.equal(kept.side, was);
    assert.notEqual(next([kept]).side, was, 'gives way as soon as it would cover something');
  }
});

test('approaching aircraft start with labels outside their paths, leaving the set between them', () => {
  const rad = Math.PI / 180;
  // Both start north of the set. The westbound one will pass to its south.
  assert.equal(labelSides(83 * rad, -130, -10)[0], 2);
  assert.equal(labelSides(264 * rad, 160, -5)[0], 3);
  assert.equal(labelSides(0, -10, 120)[0], 1);
  assert.equal(labelSides(Math.PI, 10, -120)[0], 0);
});

test('an arrow at the edge slides just far enough along it to clear a passing mark', () => {
  const arrow = { hex: 'a', x: -18, y: 150, w: 123, h: 24, order: [0] };
  const placeArrow = (taken) => place([arrow], 356, 270, taken, 20).get('a');
  const before = placeArrow([]);
  const mark = { x: 124, y: 148, w: 30, h: 30 };
  const after = placeArrow([mark]);
  assert.equal(after.x, before.x);
  assert.ok(after.y + after.h <= mark.y);
  assert.ok(before.y - after.y <= 16);
});

test('an edge label keeps its slot when the nearer side of an obstruction switches', () => {
  const arrow = { hex: 'a', x: -18, y: 186, w: 123, h: 24, order: [0] };
  const frame = (y, previous) => place([{ ...arrow, previous }], 514, 330, [{ x: 2, y, w: 100, h: 24 }], 20).get('a');
  const below = frame(166);
  assert.ok(below.y >= 190);
  const crowded = frame(175, below);
  assert.equal(crowded.x, 2);
  assert.ok(crowded.y >= 199);
  assert.ok(Math.abs(crowded.y - below.y) < 12);
  const free = frame(20, crowded);
  assert.ok(Math.abs(free.y - crowded.y) < 4, 'does not snap back when the obstruction leaves');
});

test('an edge arrow avoids a trip across a neighbouring tag and back in two draws', () => {
  const arrow = { hex: 'a', x: -18, y: 186, w: 123, h: 24, order: [0] };
  const frame = (ys, previous) => {
    const taken = ys.map((y) => ({ x: 2, y, w: 100, h: 24 }));
    return place([{ ...arrow, previous }], 514, 330, taken, 20).get('a');
  };
  const first = frame([174]);
  const second = frame([174, 122], first);
  const third = frame([181], second);
  assert.ok(second.y >= 146 && second.y + second.h <= 174);
  assert.ok(Math.abs(second.y - first.y) <= 2);
  assert.ok(Math.abs(third.y - second.y) <= 2);
});

test('a tag above the aircraft slides along its top when it meets another name', () => {
  const mark = { hex: 'a', x: 238, y: 137, w: 118, h: 24, order: [2, 3, 1, 0] };
  const taken = [{ x: 297, y: 86, w: 61, h: 24 }];
  let previous = place([mark], 514, 330, taken, 20).get('a');
  assert.equal(previous.side, 2);
  for (let x = 239; x <= 280; x++) {
    const box = place([{ ...mark, x, previous, was: previous.side }], 514, 330, taken, 20).get('a');
    assert.equal(box.side, 2);
    assert.ok(box.x + box.w <= 297 && box.x + box.w >= x);
    assert.ok(Math.abs(box.x - previous.x) <= 3);
    previous = box;
  }
});

test('a forced switch links the label to the aircraft beyond the first draw', () => {
  const right = { side: 0 };
  const below = { side: 3 };
  assert.equal(leaderUntil(undefined, right, 100), 0);
  below.until = leaderUntil(right, below, 100);
  assert.ok(below.until > 500);
  assert.equal(leaderUntil(below, below, 500), below.until, 'no renewal every frame');
  assert.ok(leaderUntil(below, below, 2000) < 2000);
  assert.ok(leaderUntil({ side: 0, edge: 0 }, right, 2000) > 2000);
});

test('aircraft under the zoom buttons keep separate labels that can be tapped', () => {
  const cover = { x: 272, y: 8, w: 46, h: 90 };
  const labels = ['a', 'b', 'c'].map((hex) => ({ hex, x: 295, y: 53, w: 118, h: 24, cover }));
  const boxes = place(labels, 326, 270, [cover], 20);
  const marks = labels.map((l) => ({ ...l, box: boxes.get(l.hex) }));
  for (const { hex, box } of marks) {
    assert.ok(box && box.x >= 2 && box.y >= 2 && box.x + box.w <= 324 && box.y + box.h <= 268);
    assert.ok(box.x + box.w <= cover.x || box.y >= cover.y + cover.h);
    assert.equal(hit(marks, box.x + box.w / 2, box.y + box.h / 2), hex);
  }
  const narrow = place([{ ...labels[0], w: 330, narrow: 60, must: true }], 326, 270, [cover], 20).get('a');
  assert.ok(narrow.short && !narrow.forced);
  const off = place([{ ...labels[0], x: 344, order: [1] }], 326, 270, [cover], 20).get('a');
  assert.ok(off.x + off.w <= cover.x || off.y >= cover.y + cover.h, 'an arrow pinned under the buttons');
});

test('a map name has to fit whole, even where it used to fit before a resize', () => {
  const view = { w: 200, h: 150 };
  const name = { x: 80, y: 75, w: 40, h: 15 };
  const cut = [{ x: -3 }, { x: 175 }, { y: 138 }, { y: -2 }].map((p) => ({ ...name, ...p }));
  assert.equal(clearSpot(cut, [], 1, view), -1);
  assert.equal(clearSpot([...cut, name], [], 1, view), 4);
  assert.equal(clearSpot([...cut, name], [name], 4, view), -1);
});

test('a name moves out of the way of an aircraft, and stays where it went', () => {
  const box = (x) => ({ x, y: 0, w: 30, h: 15 });
  const at = [box(0), box(100), box(200)];
  assert.equal(clearSpot(at, []), 0, 'its first place');
  assert.equal(clearSpot(at, [box(10)], 0), 1, 'covered: the next one that is clear');
  assert.equal(clearSpot(at, [], 1), 1, 'and it stays there once the first is clear again');
  assert.equal(clearSpot(at, [box(110)], 1), 0);
  assert.equal(clearSpot(at, at, 1), -1, 'nowhere is clear: it is left out');
});

test('a label keeps off the path ahead of its aircraft', () => {
  const rad = Math.PI / 180;
  assert.deepEqual(labelSides(270 * rad), [2, 3, 0, 1], 'heading west: above or below, then right (behind), left last');
  assert.deepEqual(labelSides(80 * rad), [2, 3, 1, 0], 'heading east: right is ahead, so last');
  assert.deepEqual(labelSides(10 * rad), [0, 1, 3, 2], 'heading north: right or left, above last');
  assert.deepEqual(labelSides(170 * rad), [0, 1, 2, 3]);
  assert.deepEqual(labelSides(undefined), [0, 1, 2, 3]);
});

test('rings are round numbers, two or three in view', () => {
  for (const radius of [1200, 4600, 9300, 18500, 37000, 74000]) {
    const step = ringStep(radius);
    const count = Math.floor(radius / step);
    assert.ok(count >= 2 && count <= 3, `${radius} m gives ${count} rings of ${step} m`);
  }
});

test('compass words', () => {
  assert.equal(compass(0, 1), 'north');
  assert.equal(compass(1, 1), 'north-east');
  assert.equal(compass(-1, 0), 'west');
  assert.equal(compass(-1, -1), 'south-west');
  assert.equal(compass(-0.1, 1), 'north');
});

test('aircraft move on only for as long as the page trusts the data, a kept answer included', () => {
  const T = 1_000_000;
  // A fresh busy answer is trusted 20 s; a quiet one kept a minute, 80 s; beside a runway 30 s and 40 s.
  assert.equal(trustLeftS(T, T, staleAfter(10)), 20);
  assert.equal(trustLeftS(T, T, staleAfter(60)), 80, 'still moving 30 s into a minute-long answer, and on to 80');
  // An answer that was already 30 s old when it came, trusted 40 s, has 10 s left: no further than that.
  assert.equal(trustLeftS(T, T - 30_000, staleAfter(30)), 10);
  assert.deepEqual(clocks(30, false, trustLeftS(T, T - 30_000, staleAfter(30))), { real: 10, draw: 10 });
  assert.equal(trustLeftS(T, T - 90_000, staleAfter(60)), 0, 'already too old: it stands still');
});

test('the map counts down to a prediction and saves not heard for a quiet microphone', () => {
  assert.equal(audibleIn(60_001), 'audible in 1:01');
  assert.equal(audibleIn(1), 'audible in 0:01');
  assert.equal(audibleIn(0), 'audible now');
  assert.equal(audibleIn(-1000, true), 'not heard');
  assert.equal(mmss(1, Math.ceil), '0:01', 'time left in a hold');
  assert.equal(mmss(1), '0:00', 'elapsed time');
});

test('the map never says there is nothing while the banner counts an aircraft it has no place for', () => {
  const now = 1e12;
  const win = (more) => ({ hex: 'aaa111', flight: 'TST1', start: now - 5000, end: now + 30_000, ...more });
  const on = (windows, taxiing, banner, craft = [], coming = []) => wording(craft, coming, { windows, taxiing, site: { runways: [] } }, banner, now);
  assert.deepEqual(on([], [], 'clear'), { notice: 'No aircraft in range.', says: '0 aircraft in range. None predicted to be heard.' });
  // Lost while still due: the banner says it may still be audible.
  assert.deepEqual(on([win({ unsure: true })], [], 'soon'), { notice: 'No position: TST1.', says: 'Predicted to be heard: TST1, no position, may still be audible.' });
  // A widened hold whose track has gone, with another aircraft on the map.
  assert.deepEqual(on([win()], [], 'hold', [{ hex: 'bbb222' }]), { notice: '', says: '1 aircraft in range. Predicted to be heard: TST1, no position, audible now.' });
  // Taxiing, its position too old to draw: the banner is clear only for now.
  assert.deepEqual(on([], [{ hex: 'ccc333' }], 'clear'), { notice: 'No position: ccc333.', says: 'May take off: ccc333.' });
  // A hold that has ended and is being checked: no window is left, and it is not quiet yet.
  assert.deepEqual(on([win({ end: now - 1 })], [], 'hold'), { notice: '', says: '' });
  assert.deepEqual(wording([], [], { windows: [], taxiing: [], site: {} }, 'clear', now), { notice: 'No aircraft in range. Takeoffs not predicted.', says: '0 aircraft in range. None predicted to be heard. Takeoffs not predicted.' }, 'the runways not known');
  // One it does have a place for is told as before.
  assert.deepEqual(on([win()], [], 'hold', [{ hex: 'aaa111' }], ['TST1, 2.0 km N of the set, audible now']), { notice: '', says: '1 aircraft in range. Predicted to be heard: TST1, 2.0 km N of the set, audible now.' });
});

test('the map reads out a match on Clear without claiming nothing is expected', () => {
  const note = 'TST1, no position, Mic hears.';
  const result = wording([], [], { windows: [], taxiing: [], site: {} }, 'clear', 0, [note]);
  assert.equal(result.notice, '');
  assert.equal(result.says, note + ' Takeoffs not predicted.');
});
