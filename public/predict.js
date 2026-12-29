// Pure prediction math, shared by the browser and `node --test`.
// shortcut: every acoustic number here is an uncalibrated guess. The level at the set is the aircraft's
// own (source.js), plus the weather (weather.js), less the path (propagate.js) and the building.

import { source } from './source.js';
import { engine } from './engine.js';
import { propagation, elevation } from './propagate.js';
import { weatherLevel, freshWeather } from './weather.js';

const FT = 0.3048;
const KT = 0.5144;
const SOUND_MS = 343;
// shortcut: the microphones are uncalibrated, so recorded passes give only differences between aircraft,
// not absolute levels. Splitting out the source, propagation and weather terms made the reference pass
// of every session so far (a jet landing about 380 m from the set, which the earlier model matched)
// about 5.4 dB louder at its peak. This takes back about half: those arrivals replay about 2.4 dB louder
// than before (warned early, the safe side). The same 3 dB leaves a jet level at 3000 ft passing overhead
// at 250 kt (never recorded) about 2.2 dB quieter than the earlier, equally unmeasured, guess, and one
// descending past 380 m to the side at 300 ft about 4.8 dB louder; `test/predict.test.js` holds both.
const ANCHOR_DB = -3;
const RAD = Math.PI / 180;
// A flight that falls under the level for no longer than this is still one window: when its engines are
// cut back after takeoff the level dips and comes back, often far louder. A longer quiet is a real one:
// the window ends there and the pass after it is predicted by a later poll. This must stay longer than
// the 15 s a busy sky's answer and a poll can take together (cadence.js), so that poll comes in time.
// shortcut: from made-up takeoffs of six types, whose dips last up to 15.4 s; no recording shows one
// from the microphone's side. Measure it on recorded takeoffs.
const DIP_S = 16;

export const HORIZON_S = 480;
export const MAX_AGE_S = 60; // a position older than this is too old to extrapolate from
// Whether a feed row says where the aircraft is: it has a position, and one no older than `maxAge` seconds.
export const located = (ac, maxAge = MAX_AGE_S) => ac.lat != null && ac.lon != null && !(ac.seen_pos > maxAge);

export const CLASS_NAME = {
  A1: 'light aircraft',
  A2: 'small jet or turboprop',
  A3: 'large jet',
  A4: 'large jet',
  A5: 'heavy jet',
  A6: 'military jet',
  A7: 'helicopter',
};

// loss: dB the building takes off. floor: default level the set is quiet enough to notice.
// shortcut: uncalibrated building losses and quiet-set floors; replace with measured in-room levels.
export const ENVIRONMENTS = {
  outdoors: { loss: 0, floor: 45 },
  indoors: { loss: 25, floor: 35 },
  warehouse: { loss: 25, floor: 30 },
  stage: { loss: 45, floor: 25 },
};

// Typical takeoff: acceleration (m/s²), liftoff speed and climb speed (m/s), climb rate (m/s).
// shortcut: three coarse profiles by size; use per-type performance if takeoff timing proves too loose.
const TAKEOFF = { A1: [1.5, 31, 41, 3.5], A2: [2.2, 59, 87, 12.7] };
const TAKEOFF_JET = [2, 77, 93, 12.7];
const LINE_UP_S = 20; // an aircraft lined up but not moving is guessed to start its roll this much later
// shortcut: LINE_UP_M, ROLL_KT and HOLDING_M are guesses from 8 takeoffs from one runway, logged beside
// one airport. Each lined up 95 to 160 m before the runway end OurAirports gives, on paved entry before
// the threshold, and the slowest first report of a roll there was 15 kt, from 3 kt the report before.
const LINE_UP_M = 200; // how far before a runway end, along its centreline, an aircraft can line up
const ROLL_KT = 10; // on the centreline at this or more, and faster than its report before: rolling
// A holding point: within this far of a runway's centreline and of one of its ends. That airport's are
// 86 to 113 m off; aircraft parked on an apron beside one of its runway ends stand 139 to 149 m off.
const HOLDING_M = [120, 250];

// Which way an aircraft points: in the air, its track.
const headingOf = (ac) => ac.track ?? ac.true_heading;
// On the ground the feed's track often lags a turn: of reports with both, moving at 8 kt or more, in
// those sessions and the LAX recording, track was over 30 degrees from the way the aircraft moved in 58
// of 155 and heading in 6. But a heading can be stale too. So on the ground it is the heading, unless
// the track is more than AGREE_DEG from it: then whichever of them the way it has moved (`m.way`,
// motion.js) agrees with, and when that cannot tell, both. Returns one or two directions, the first
// the more likely.
// shortcut: AGREE_DEG is a guess.
const AGREE_DEG = 30;
const apart = (a, b) => Math.abs(((((a - b + 180) % 360) + 360) % 360) - 180);
function ways(ac, m) {
  const [h, k] = [ac.true_heading, ac.track];
  if (h == null || k == null || apart(h, k) <= AGREE_DEG) return [h ?? k];
  const fits = m?.way == null ? [] : [h, k].filter((d) => apart(d, m.way) <= AGREE_DEG);
  return fits.length === 1 ? fits : [h, k];
}

// Metres east/north of the site. Flat earth is fine at this range.
export const local = (p, site) => ({
  x: (p.lon - site.lon) * RAD * 6371000 * Math.cos(site.lat * RAD),
  y: (p.lat - site.lat) * RAD * 6371000,
});

// Where `pos` sits on each runway, seen from both ends: metres along it and metres off its centreline.
const lanes = (pos, site, runways) =>
  runways.flatMap((rw) =>
    [0, 1].map((i) => {
      const a = local(rw.ends[i], site);
      const b = local(rw.ends[1 - i], site);
      const len = Math.hypot(b.x - a.x, b.y - a.y);
      const ux = (b.x - a.x) / len;
      const uy = (b.y - a.y) / len;
      return {
        airport: rw.airport,
        runway: rw.ends[i].id,
        opposite: rw.ends[1 - i].id,
        up: (rw.elevM ?? site.elevM) - site.elevM, // runway height above the site
        len,
        ux,
        uy,
        along: (pos.x - a.x) * ux + (pos.y - a.y) * uy,
        cross: Math.abs((pos.x - a.x) * uy - (pos.y - a.y) * ux),
        // 1 = pointing straight down the runway, -1 = straight back up it
        facing: (deg) => Math.sin(deg * RAD) * ux + Math.cos(deg * RAD) * uy,
      };
    }),
  );

// Each path gives the aircraft's position `age` seconds after its last report, or null once it is silent.

// Default: it keeps doing what it is doing.
function straight(ac, pos, alt0, vz, site) {
  const speed = (ac.gs ?? 0) * KT;
  const track = (ac.track ?? 0) * RAD;
  const selected = ac.nav_altitude_mcp == null ? null : ac.nav_altitude_mcp * FT - site.elevM;
  const toSelected = selected != null && (selected - alt0) * vz > 0; // only trust it if the aircraft is going that way
  const vx = speed * Math.sin(track);
  const vy = speed * Math.cos(track);
  return {
    at: (age) => {
      // Climb or descend to the selected altitude when broadcast, otherwise level off after 2 min.
      let alt = alt0 + vz * (toSelected ? age : Math.min(age, 120));
      if (toSelected) alt = vz > 0 ? Math.min(alt, selected) : Math.max(alt, selected);
      return { x: pos.x + vx * age, y: pos.y + vy * age, alt: Math.max(alt, 100), vx, vy, vz: (alt <= 100 && vz <= 0) || (toSelected ? alt === selected : age >= 120) ? 0 : vz, speed, directionKnown: ac.track != null };
    },
  };
}

// A helicopter can turn or stop at any moment, so its straight line is only a guess. `m` is how it has
// been moving lately (motion.js), or null for none known.
// - Hovering: it stays where it is, or drifts on the way it has been if it has been flying slowly and
//   straight. Circling: it goes to the place it has been in lately that is nearest the site. Neither
//   follows how it flew before it slowed or turned.
// - Otherwise it flies straight on, but its heading grows less sure: none at first, then over SPREAD_S
//   out to a spread set by how much it has turned in the last minute. The line is turned about where
//   it is now through nine equally likely headings within that spread, and `ground` is the distance
//   from the site that at least half of them get as close as: the loudness at least half would give.
//   `spread` (radians) is how far the heading may have turned by then. With under 20 s of reports
//   there is nothing to spread it by: it stays on its heading, as unsure as a typical one.
// Following its present turn, and its change of speed, were tried: on the recordings they raised
// more false alarms than they removed.
// shortcut: the spread is fitted to 10 helicopters in two short recordings: the
// heading they actually went 30 to 120 s on, against how much they had turned. Fit it again on more.
const SPREAD_S = 30;
const FAN = [-1.59, -0.97, -0.59, -0.28, 0, 0.28, 0.59, 0.97, 1.59]; // nine equally likely headings, in spreads
const ROUGH_DEG = 10; // a window that starts where a helicopter's heading is less sure than this is rough
function helicopter(ac, pos, alt0, vz, site, m) {
  const line = straight(ac, pos, alt0, vz, site);
  if (!m?.area) return line; // nothing known of how it has been flying
  if (m.hovering || m.circling) {
    const drift = m.slow && !m.circling ? m.drift : { x: 0, y: 0 };
    const to = m.hovering ? pos : m.area.map((p) => local(p, site)).sort((a, b) => Math.hypot(a.x, a.y) - Math.hypot(b.x, b.y))[0];
    return {
      at: (age) => {
        const k = Math.min(1, Math.max(0, age) / 20); // from where it is to where it is going, over 20 s
        return { ...line.at(age), x: pos.x + (to.x - pos.x) * k + drift.x * age, y: pos.y + (to.y - pos.y) * k + drift.y * age };
      },
    };
  }
  const widest = Math.min(90, 4 + 22 * (m.wander ?? 1)) * RAD; // wander not known yet: a typical 1 deg/s
  return {
    at: (age) => {
      const p = line.at(age);
      const spread = widest * Math.min(1, Math.max(0, age) / SPREAD_S);
      if (m.wander == null) return { ...p, spread };
      const dx = p.x - pos.x;
      const dy = p.y - pos.y;
      const ground = FAN.map((z) => {
        const a = z * spread;
        return Math.hypot(pos.x + dx * Math.cos(a) + dy * Math.sin(a), pos.y - dx * Math.sin(a) + dy * Math.cos(a));
      }).sort((a, b) => a - b)[4];
      return { ...p, ground, spread };
    },
  };
}

// m/s: an aircraft on the ground whose last reported rate is a descent faster than this has just landed.
// shortcut: none of 24 recorded takeoff rolls reported on the ground had one; some reported in the air did,
// as they rotated, so there it says nothing.
const DESCENT_MS = -1;

// After touchdown: the rollout. It brakes down the runway at ROLLOUT_DECEL, with reverse thrust and
// brakes as loud as the approach at first and quieter as it slows, and goes quiet at taxiing speed.
// shortcut: guesses, from 10 arrivals at that airport that went on being heard for half of the 30 s
// after touchdown, against a fifth with no aircraft about. 2 m/s² takes an airliner from 125 kt to
// 30 kt in about 25 s. A level by type, and reverse thrust that some use and some do not, are unknown.
const ROLLOUT_DECEL = 2; // m/s²
const ROLLOUT_MS = [65, 15]; // m/s: as loud as the approach at the first, quiet below the second
const ROLLOUT_DB = [-4, -14]; // source power adjustment at those speeds, and straight between them
function rollout(lane, x0, y0, v0) {
  const fade = (v) => ROLLOUT_DB[0] + ((ROLLOUT_DB[1] - ROLLOUT_DB[0]) * (ROLLOUT_MS[0] - Math.min(v, ROLLOUT_MS[0]))) / (ROLLOUT_MS[0] - ROLLOUT_MS[1]);
  const stop = (v0 - ROLLOUT_MS[1]) / ROLLOUT_DECEL; // seconds until it is down to taxiing speed
  return (age) => {
    const t = Math.max(0, age); // before the report it was here or nearer the threshold: here will do
    if (t > stop) return null;
    const gone = v0 * t - (ROLLOUT_DECEL * t * t) / 2;
    return { x: x0 + lane.ux * gone, y: y0 + lane.uy * gone, alt: lane.up, boost: fade(v0 - ROLLOUT_DECEL * t), phase: 'rollout', vx: lane.ux * (v0 - ROLLOUT_DECEL * t), vy: lane.uy * (v0 - ROLLOUT_DECEL * t), vz: 0 };
  };
}

// An aircraft that has just landed, still fast on the runway: the rest of its rollout, marked
// `rollout`. `alt0` as for takeoff(), `heading` the way it points.
function landedRoll(ac, pos, site, runways, alt0, heading) {
  const speed = (ac.gs ?? 0) * KT;
  if (!(speed > ROLLOUT_MS[1]) || heading == null) return null;
  const lane = lanes(pos, site, runways).find((l) => l.cross < 40 && l.along > 0 && l.along < l.len && !(alt0 - l.up > 60) && l.facing(heading) > 0.94);
  if (!lane) return null;
  const roll = rollout(lane, pos.x, pos.y, speed);
  return { ...lane, phase: 'landing on', rollout: true, at: roll };
}

// On final approach to a known runway: it follows the centreline down to touchdown, and rolls out,
// instead of "flying" straight on past the airport.
function landing(ac, pos, alt0, vz, site, runways) {
  const speed = (ac.gs ?? 0) * KT;
  const lane = lanes(pos, site, runways)
    .filter(
      (l) =>
        l.along > -20000 &&
        l.along < 300 &&
        l.cross < 150 + 0.035 * Math.max(0, -l.along) && // within about 2° of the centreline
        alt0 - l.up < 150 + 0.105 * Math.max(0, -l.along) && // below a 6° path to the threshold
        ac.track != null &&
        l.facing(ac.track) > 0.96 &&
        vz < -0.5 &&
        speed > 20 &&
        speed < 115,
    )
    .sort((a, b) => a.cross - b.cross)[0]; // parallel runways: the one it is lined up with
  if (!lane) return null;
  const toGo = 300 - lane.along; // touchdown is about 300 m past the threshold
  const roll = rollout(lane, pos.x + lane.ux * toGo, pos.y + lane.uy * toGo, speed);
  return {
    ...lane,
    phase: 'landing on',
    at: (age) => {
      const gone = speed * age;
      if (gone >= toGo) return roll(age - toGo / speed);
      return { x: pos.x + lane.ux * gone, y: pos.y + lane.uy * gone, alt: lane.up + (alt0 - lane.up) * (1 - gone / toGo), phase: 'approach', vx: lane.ux * speed, vy: lane.uy * speed, vz: -(alt0 - lane.up) * speed / toGo };
    },
  };
}

// On a runway: it accelerates down the runway, lifts off, and climbs straight out. `alt0` is given for
// aircraft that report themselves as flying, which only count if they are at runway level. It may be
// on the centreline up to LINE_UP_M before the runway's end. Above 15 m/s it is rolling; slower, it is
// rolling only in the first half of the runway, facing down it, at ROLL_KT or more and faster than its
// report before (`m.gaining`, motion.js). Otherwise it is lined up. `heading` is the way it points.
// shortcut: an aircraft taxiing back along the runway looks lined up; needs taxiway data to tell apart.
function takeoff(ac, pos, site, runways, alt0, m, heading) {
  const speed = (ac.gs ?? 0) * KT;
  const ahead = (l) => heading != null && l.facing(heading) > 0.94;
  const starting = ac.gs >= ROLL_KT && m?.gaining;
  let rolling = speed > 15;
  const lane = lanes(pos, site, runways).find((l) => {
    if (!(l.cross < 40 && l.along > -LINE_UP_M && l.along < l.len && !(alt0 - l.up > 60))) return false;
    if (rolling) return ahead(l);
    if (l.along >= l.len / 2) return false; // stopped or slow: it will use the long way
    if (starting && ahead(l)) return (rolling = true);
    return heading == null || Math.abs(l.facing(heading)) > 0.94;
  });
  if (!lane) return null;
  const [accel, liftoff, climbSpeed, climbRate] = TAKEOFF[ac.category] ?? TAKEOFF_JET;
  const v0 = rolling ? speed : 0;
  const start = rolling ? 0 : LINE_UP_S + (ac.seen_pos ?? 0);
  const tClimb = Math.max(0, (climbSpeed - v0) / accel);
  const tLiftoff = Math.max(0, (liftoff - v0) / accel);
  return {
    ...lane,
    phase: rolling ? 'taking off from' : 'lined up on',
    at: (age) => {
      if (!rolling && age < start) return null; // idling on the runway
      const t = Math.max(0, age - start);
      const v = Math.min(climbSpeed, Math.max(1, v0 + accel * t)); // never 0: even at brake release it points down the runway (source.js)
      const gone = t < tClimb ? v0 * t + (accel * t * t) / 2 : v0 * tClimb + (accel * tClimb * tClimb) / 2 + climbSpeed * (t - tClimb);
      return { x: pos.x + lane.ux * gone, y: pos.y + lane.uy * gone, alt: lane.up + climbRate * Math.max(0, t - tLiftoff), phase: climbRate * Math.max(0, t - tLiftoff) < 450 ? 'takeoff' : 'cutback', vx: lane.ux * v, vy: lane.uy * v, vz: t > tLiftoff ? climbRate : 0 };
    },
  };
}

// Takes a flight's next sample into the window at `h.floor`. done: the first audible stretch has ended,
// with more than DIP_S of quiet after it; later ones are left for a later poll.
function hear(h, heardAt, db, dist, alt, rough) {
  if (!(db >= h.floor) || h.done) return;
  if (h.win && heardAt - h.win.endS > DIP_S) {
    if (h.win.endS >= 0) return (h.done = true);
    h.win = null; // that pass was over before now
  }
  const win = (h.win ??= { startS: heardAt, peakDb: -Infinity, ...(rough && { rough: true }) });
  win.endS = heardAt;
  if (db > win.peakDb) Object.assign(win, { peakDb: db, peakDistM: dist, peakAltFt: alt / FT });
}

// Returns the first stretch of time this aircraft is predicted to be louder than `floor` at the site,
// dips of up to DIP_S included, or null. Times are seconds from now (negative startS = already audible)
// and include how long the sound takes to arrive. `runways` near the site let it recognise takeoffs and landings; `landed`
// marks an aircraft that was on final approach a few minutes ago, so on a runway it is rolling out or
// slowing down, not about to depart. `trim` adds dB to a size category's source level, e.g. { A3: -4 }.
// `maxAge` is how old a position may be: lost.js raises it to carry on an aircraft the feed has stopped
// reporting.
// `motion` is how the aircraft has been moving (motion.js): a helicopter's window has `rough: true` when
// it starts where its heading is too unsure to stand behind.
// On the ground, when its heading and track disagree and how it has moved cannot tell which is right,
// both are tried and the window heard soonest is the one returned: a stale heading never hides a takeoff.
// The rest of a rollout after landing is marked `rollout: true`: it is not an approach.
//
// The result also carries `path`: the whole predicted flight, audible or not, as one sample every 2 s:
// { t, heardAt, x, y, alt, dist, db }. `t` is when the aircraft is there and `heardAt` when that sound
// reaches the site (both seconds from now), x/y are metres east/north of the site, alt is metres above
// it, dist is the straight-line distance, db the predicted level. A helicopter's x/y are its straight
// line, and its dist and db are what at least half its likely headings give. Pass floor: -Infinity to
// get the path of an aircraft that is never audible.
export const predict = (ac, site, opts) => predictAt(ac, site, opts, [opts.floor])[0];

// predict() at each of `floors` in turn (`opts.floor` is not used), working out the flight only once.
// The results share one `path`: it is read, never changed.
export function predictAt(ac, site, { loss, runways = [], landed = false, trim = {}, maxAge = MAX_AGE_S, motion = null, weather = null, weatherAt = null }, floors) {
  const none = floors.map(() => null);
  if (!located(ac, maxAge)) return none; // no position, or too old to extrapolate
  const pos = local(ac, site);
  const vz = ((ac.baro_rate ?? ac.geom_rate ?? 0) * FT) / 60;
  const heli = ac.category === 'A7';
  let path;
  if (ac.alt_baro === 'ground') {
    const [way, other] = ways(ac, motion);
    if (other != null) {
      const heard = [way, other].map((h) => predictAt({ ...ac, true_heading: h, track: h }, site, { loss, runways, landed, trim, maxAge, motion, weather, weatherAt }, floors));
      // Which way is heard soonest can differ from one floor to the next.
      return floors.map((_, i) => heard.map((wins) => wins[i]).filter(Boolean).sort((a, b) => a.startS - b.startS || b.peakDb - a.peakDb)[0] ?? null);
    }
    // The feed goes on giving the last rate of descent for a while: on the ground, that is a landing.
    path = landed || (vz < DESCENT_MS && !motion?.gaining) ? landedRoll(ac, pos, site, runways, undefined, way) : takeoff(ac, pos, site, runways, undefined, motion, way);
  } else {
    const altFt = ac.alt_geom ?? ac.alt_baro;
    if (typeof altFt !== 'number') return none;
    const alt0 = altFt * FT - site.elevM;
    // A helicopter low over a runway hovers, passes or lands anywhere: never a jet lined up or on final.
    const final = !heli && landing(ac, pos, alt0, vz, site, runways);
    // Many aircraft keep reporting "flying" on the runway: at runway level and not climbing means rolling.
    const rolling = !heli && !final && vz < 1.5 && takeoff(ac, pos, site, runways, alt0, motion, headingOf(ac));
    path = rolling ? (landed ? landedRoll(ac, pos, site, runways, alt0, headingOf(ac)) : rolling) : final || (heli ? helicopter(ac, pos, alt0, vz, site, motion) : straight(ac, pos, alt0, vz, site));
  }
  if (!path) return none;

  const wall = heli ? loss * 0.8 : loss; // shortcut: uncalibrated rotor-thump allowance; replace with measured low-frequency losses

  const kind = engine(ac);
  const samples = [];
  const heard = floors.map((floor) => ({ floor, win: null, done: false }));
  // Start in the past: sound arriving now left the aircraft several seconds ago, and it may already be audible.
  for (let t = -30; t <= HORIZON_S; t += 2) {
    const p = path.at(t + (ac.seen_pos ?? 0));
    if (p) {
      const ground = p.ground ?? Math.hypot(p.x, p.y);
      const dist = Math.max(Math.hypot(ground, p.alt), 30);
      const beta = elevation(p.alt, ground);
      const lateralM = ground; // instantaneous short segment: Doc 29 4.5.5 nearest-point geometry
      const heardAt = t + dist / SOUND_MS;
      // A helicopter's distance is what its fanned headings give, but its x/y are the straight line: the
      // bearing the wind is judged from may not be where most headings put it. Weather may only add there.
      const air = weatherLevel(weather, { bearing: Math.atan2(p.x, p.y) / RAD, elevation: beta, distance: dist, altitude: p.alt }, weatherAt);
      const db =
        source(ac, p, trim) +
        (p.ground != null ? Math.max(0, air) : air) -
        propagation(dist, beta, lateralM, kind) -
        wall +
        ANCHOR_DB;
      samples.push({ t, heardAt, x: p.x, y: p.y, alt: p.alt, dist, db });
      for (const h of heard) hear(h, heardAt, db, dist, p.alt, p.spread > ROUGH_DEG * RAD);
    }
  }

  // A pass that was over before now is none, but an aircraft's path (no floor) is kept for the map.
  return heard.map(({ floor, win }) =>
    !win || (win.endS < 0 && floor !== -Infinity) ? null : {
      hex: ac.hex,
      flight: ac.flight?.trim(),
      t: ac.t,
      desc: ac.desc,
      category: ac.category,
      phase: path.phase,
      airport: path.airport,
      runway: path.runway,
      opposite: path.opposite,
      ...(path.rollout && { rollout: true }),
      margin: win.peakDb - floor,
      ...win,
      path: samples,
    },
  );
}

// Wind only breaks an unobserved runway's tie; geometry supplies true bearings, not runway numbers.
export function windEnds(rw, weather, now, inUse = new Set()) {
  const ends = rw.ends;
  if (ends.some(e => inUse.has(`${rw.airport} ${e.id}`))) return ends;
  if (!weather || !Number.isFinite(now) || !Number.isFinite(weather.at) || now < weather.at || now - weather.at > 3600_000) return ends;
  const { wind_speed_10m: speed, wind_direction_10m: from } = weather;
  // shortcut: 3 m/s wind and 2 m/s along the runway are uncalibrated cutoffs; revisit with more departures.
  if (!Number.isFinite(speed) || speed < 3 || !Number.isFinite(from) || from < 0 || from > 360) return ends;
  const v = local(ends[1], ends[0]);
  const headwind = speed * (v.x * Math.sin(from * RAD) + v.y * Math.cos(from * RAD)) / Math.hypot(v.x, v.y);
  return Math.abs(headwind) >= 2 ? [ends[headwind > 0 ? 0 : 1]] : ends;
}

// For an aircraft still taxiing, or stopped at a holding point beside a runway end: the loudest it
// would be if it took off, or null. It is assumed to use the runway end it is about to enter, else a
// direction seen in use (`inUse` holds "AIRPORT RUNWAY"), else any runway at its airport.
// Fresh wind excludes clear tailwind ends only on runways with no observed use.
// shortcut: a holding point is told only by where it is (HOLDING_M); an aircraft parked that close to a
// runway end is taken for one waiting to depart.
export function ifDeparts(ac, site, opts, inUse = new Set()) {
  if (ac.alt_baro !== 'ground' || ac.lat == null) return null;
  const holding = () => lanes(local(ac, site), site, opts.runways ?? []).some((l) => l.cross < HOLDING_M[0] && Math.abs(l.along) < HOLDING_M[1]);
  if (!(ac.gs >= 5) && !holding()) return null;
  const ends = (opts.runways ?? [])
    .flatMap((rw) =>
      rw.ends.map((end, i) => ({
        ...end,
        key: `${rw.airport} ${end.id}`,
        opposite: `${rw.airport} ${rw.ends[1 - i].id}`,
        away: Math.hypot(...Object.values(local(end, ac))),
      })),
    )
    .sort((a, b) => a.away - b.away);
  if (!(ends[0]?.away < 5000)) return null; // not at an airport we have runways for
  const here = ends.filter((e) => e.key.split(' ')[0] === ends[0].key.split(' ')[0]);
  const used = here.filter((e) => inUse.has(e.key));
  const allowed = new Set((opts.runways ?? []).flatMap(rw => windEnds(rw, opts.weather, opts.weatherAt, inUse).map(e => `${rw.airport} ${e.id}`)));
  const possible = here.filter(e => allowed.has(e.key));
  const near = possible[0];
  const likely = near?.away < 500 && !inUse.has(near.opposite) ? [near] : used.length ? used : possible;
  return (
    likely
      .map((end) => predict({ ...ac, lat: end.lat, lon: end.lon, gs: 0, track: undefined, true_heading: undefined, seen_pos: 0 }, site, opts))
      .filter(Boolean)
      .sort((a, b) => b.peakDb - a.peakDb)[0] ?? null
  );
}

// The largest aircraft likely to take off from a runway this long (metres or more): heavy, airliner,
// small jet or turboprop, light aircraft. Anything smaller can use it too.
// shortcut: by length alone; an airport's own fleet would be better, e.g. heavies at a short cargo field.
const DEPARTS = [[2400, 'A5'], [1500, 'A3'], [900, 'A2'], [0, 'A1']];

// Each of those classes taking off from each end of each runway, as { airport, runway, category, path }
// lists, one an end, `path` being when each sample is heard and its level, in turn. The slider changes
// only the floor these are held against, so the last set and settings are kept, and nothing older.
let climbs = { key: '', ends: [] };
function departures(site, opts) {
  const { lat, lon, elevM } = site;
  const { loss, runways, trim } = opts;
  const key = JSON.stringify({ lat, lon, elevM, loss, runways, trim, weather: freshWeather(opts.weather, opts.weatherAt) });
  if (climbs.key !== key) climbs = { key, ends: (runways ?? []).flatMap((rw) => {
    // Every class that fits the runway is tried, not only the largest: tuning can make a smaller one
    // the louder here, and its takeoff is the one that would be heard first.
    const len = Math.hypot(...Object.values(local(rw.ends[0], rw.ends[1])));
    const fits = DEPARTS.slice(DEPARTS.findIndex(([m]) => len >= m)).map(([, c]) => c);
    return rw.ends.map((end) => fits.map((category) => {
      const ac = { hex: `${rw.airport} ${end.id}`, category, alt_baro: 'ground', gs: 0, lat: end.lat, lon: end.lon, seen_pos: 0 };
      const w = predict(ac, site, { ...opts, runways: [rw], landed: false, floor: -Infinity }); // lined up at the threshold
      return { airport: rw.airport, runway: end.id, category, path: Float64Array.from(w?.path.flatMap((p) => [p.heardAt, p.db]) ?? []) };
    }));
  }) };
  return climbs.ends;
}

// Takeoffs the feed may show too late: the feed often sees an aircraft only once it is rolling or
// airborne, so a departure can be heard before the page has warned of it. For each runway end, the
// takeoff of the loudest aircraft likely to use it, as predict() models it, if that would be heard at
// the set: { airport, runway, category, leadS, peakDb }, soonest first. `leadS` is how long after it
// starts to roll it is heard, the most warning the page could give from the moment it is rolling.
// `opts` as for predict(). Depends only on the set and the settings, not on the traffic.
// Both directions count here: wind is too weak an assurance to hide an unseen departure.
export function unseen(site, opts) {
  return departures(site, opts)
    .map((classes) => classes
      .map(({ path, ...end }) => {
        const h = { floor: opts.floor, win: null, done: false };
        for (let i = 0; i < path.length; i += 2) hear(h, path[i], path[i + 1]);
        return h.win && { ...end, leadS: h.win.startS - LINE_UP_S, peakDb: h.win.peakDb };
      })
      .filter(Boolean)
      .sort((a, b) => a.leadS - b.leadS)[0])
    .filter(Boolean)
    .sort((a, b) => a.leadS - b.leadS);
}
