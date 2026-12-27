// What the page shares once its user has switched sharing on, with no page in it: the session, the
// records made from the page's events, and the batches posted to the server, which keeps them
// (log.js). share.js is the page around this. It runs the same under `node --test`
// (test/share.test.js).
//
// No sound is ever in a record, and nothing from before the switch went on. What comes nearest to
// sound is the engine's own spectrogram around each aircraft, each long aircraft-like noise and each
// mark (`spec`, below): how loud each of 304 pitches was, 8 times a second. That cannot be played back and
// is not an audio recording, but loud sounds near the microphone, speech among them, do show in
// it, and the page says so beside its switch. Nothing finer may be added.
//
//   const share = createShare({ post, announce, changed, trimmed, clock, mono, storage, locks })
//       mono            a clock that is never set: how long the server's wait has run
//       locks           Web Locks for one tab to capture unexplained noise
//       storage         local storage for the last hour of unexplained noise times only
//       post(text, signal)   sends one batch. A promise of the server's answer: { full: true } when
//                       its log has no more room, { retry: seconds } when it refused the batch for now, { spec: false } when it has none for spectrogram
//                       (log.js), anything else once the batch is dealt with. It rejects when the batch
//                       did not get through, and the same batch is sent again next time.
//                       `signal` aborts when sharing is switched off: the request is to be cancelled.
//       announce(id, since)    the session and the earliest sample allowed, or null when off
//       changed()       `on` went false by itself, because the log is full
//       trimmed()       `spec` went false: the log has no more room for spectrogram
//   share.start()   share.stop()       the switch. Nothing is kept, recorded or sent before start().
//   share.update(d)  share.status(d)  share.tune(d)  share.heard(d)     the page's events.
//   Only hfs:measurement from the current session goes to heard(), never the panel's hfs:heard.
//   share.mark(heard)                  the person hears an aircraft (true), or says it is quiet (false)
//   share.flush()                      send what is waiting: every 20 s, after a mark, when the page is hidden.
//                                      The spectrogram goes last, so the rest is not kept waiting behind it.
//   share.on                           whether a session is being shared now
//   share.spec                         whether its spectrogram still is: false for the rest of a session
//                                      once the server has no more room for it. The rest goes on.
//
// The records, one JSON object each (README.md says how to read a log):
//   site    { at, lat, lon, elevM, airports, env }    first, and again when the set or environment changes.
//           Coordinates as the page uses them. Never the address typed or the place's name.
//   poll    { at, age, n, floor, learned, trim, demo, windows, taxi }    every `hfs:update`.
//           `age` is the feed's delay in seconds and `n` how many aircraft it listed. Windows omit
//           microphone timing adjustments. A window is { hex, flight, t, cat, phase, airport,
//           runway, start, end, peak, dist, alt, seen, lost, unsure }: `seen` is how many seconds old its position was. `demo: true` while the
//           demo sound has tuned the page.
//   status  { at, state, until, checking, early, unsure }    the flight-only prediction at the start
//           and whenever it changes. Only a match from this session can extend its Hold.
//   tune    { at, floor, trim, demo }     what the microphone (or the demo) told the page it had learned
//   listen  { at, rate }                  the microphone started, or started again, at this sample rate
//   mic     { at, ready, signal, level, background, rise, noise, expected, heard, stale, bands }    once a second.
//           The engine's status (hear.js) and coarse() of that second. `stale: true` on old flight data.
//           No `bands` for a second whose audio began before the switch went on, and null or left out
//           what rests on sound from before it: `signal` that second, `level` and `rise` for 6 s, `noise`
//           and `heard` for 30 s.
//   pass    an observation as the engine filed it (hear.js), with `lost: true` if its peak was due while
//           the track was an estimate, and `stale: true` if the flight data was old while it was heard,
//           or went old and came back during it (listen-core.js): neither is learned from. Not sent if
//           any of it was measured from sound in the 30 s before the switch went on, or earlier.
//   mark    { at, heard }                 the person tapped "I hear an aircraft" (true) or "Quiet now" (false)
//   spec    { from, at, rate, cols, bins, fmin, octave, lo, step, data }    up to 10 s of the engine's
//           spectrogram, in a post of its own. `data` is base64 of `cols` columns of `bins` bytes, the
//           first column at `at` and `rate` of them a second. A byte is a level: lo + step × byte, in dB
//           below full scale. Bin b is centred on fmin × 2^(b / octave) Hz. `from` is when its stretch began:
//           chunks with one `from` follow each other without a gap. See "The spectrogram" below for when.

import { BINS, FMIN, FMAX } from './hear.js';
import { MIC_FRESH_MS } from './unheard.js';

const PER = 8; // of the engine's bins to a band: a sixth of an octave
export const BANDS = BINS / PER; // 38, from 50 Hz to 4 kHz

// One second of the engine's spectrogram (its columns, 8 of them) as a single coarse spectrum: the
// mean power in each band over the second, in whole dB below full scale. It is kept for the whole
// session, as the cheap record of what the microphone was given.
export function coarse(columns) {
  const bands = new Array(BANDS);
  for (let band = 0; band < BANDS; band++) {
    let power = 0;
    for (const { db } of columns) for (let b = band * PER; b < (band + 1) * PER; b++) power += 10 ** (db[b] / 10);
    bands[band] = Math.round(10 * Math.log10(power / (columns.length * PER)));
  }
  return bands;
}

// The spectrogram in full, as the engine made it: a byte for each bin of each column, in half-dB
// steps from LO up to full scale. Anything quieter than LO, which is under a 16-bit microphone's own
// noise, reads as LO.
export const STEP = 0.5;
export const LO = -127.5;
const COLUMNS_S = 8; // hear.js makes a column every eighth of a second
const REACH_MS = 125; // and its `at` is the middle of the quarter second of audio it describes
const OCTAVE = Math.round(BINS / Math.log2(FMAX / FMIN)); // 48 bins to the octave
export const BEFORE_MS = 30_000; // kept from before something was first expected, heard or marked
export const AFTER_MS = 30_000; // and after the last of it
export const AFTER_MARK_MS = 60_000; // longer after a mark: that is when the page and the ears disagreed
// Aircraft-like noise that no predicted aircraft explains (no transponder, or not an aircraft at all)
// starts a stretch only once it has lasted NOISE_MS, and is kept from AROUND_MS before it began to
// AROUND_MS after it, NOISE_HOUR_MS of it in any hour at most. Most such noise is short, and kept like
// an aircraft it filled most of a night (287 of 420 min) and the session's room with it.
export const NOISE_MS = 20_000;
export const AROUND_MS = 10_000;
export const NOISE_HOUR_MS = 15 * 60_000;
const HOUR_MS = 3600_000;
const NOISE_KEY = 'hfs:noise-hour';
const NOISE_LIMIT = (NOISE_HOUR_MS / 1000) * COLUMNS_S;
const RING = (BEFORE_MS / 1000) * COLUMNS_S; // columns remembered, in case they turn out to be wanted
const CHUNK = 10 * COLUMNS_S; // columns to a `spec` record: 24 KB, 32 KB as base64
const GAP_MS = 1500 / COLUMNS_S; // a column later than this after the one before it does not follow it

function base64(bytes) {
  let text = '';
  for (let i = 0; i < bytes.length; i += 8192) text += String.fromCharCode.apply(null, bytes.subarray(i, i + 8192));
  return btoa(text);
}

const whole = (v) => (Number.isFinite(v) ? Math.round(v) : null);
const tenth = (v) => (Number.isFinite(v) ? Math.round(v * 10) / 10 : null);
const some = (list) => (list?.length ? list : undefined); // an empty list is left out of a record
const who = (w) => ({ hex: w.hex, flight: w.flight, t: w.t, cat: w.category, phase: w.phase, airport: w.airport, runway: w.runway });

const site = ({ at, site: { lat, lon, elevM, runways = [] }, env }) => ({ k: 'site', at, lat, lon, elevM, airports: [...new Set(runways.map((r) => r.airport))], env });

function poll(d, demo) {
  return {
    k: 'poll',
    at: d.at,
    age: d.dataAt === 0 ? null : tenth((d.at - (d.dataAt ?? d.at)) / 1000),
    n: d.aircraft.length,
    floor: d.floor,
    learned: d.learned ?? null,
    trim: Object.keys(d.trim ?? {}).length ? d.trim : undefined,
    demo: demo || undefined,
    windows: d.windows.map((w) => ({ ...who(w), start: whole(w.start), end: whole(w.end), peak: tenth(w.peakDb), dist: whole(w.peakDistM), alt: whole(w.peakAltFt), seen: tenth((d.at - w.seenAt) / 1000), lost: w.lost, unsure: w.unsure })),
    taxi: some(d.taxiing.map((w) => ({ ...who(w), peak: tenth(w.peakDb), secs: whole(w.endS - w.startS) }))),
  };
}

const LEVEL_MS = 6000; // how far back the engine's level reaches (SMOOTH in hear.js)
const LOOK_MS = 30_000; // and what it hears in the sound: tones are looked for over the last 30 s (LOOK in hear.js)
// When a pass began to be measured: its first point, or for noise with none, its start.
const measured = (o) => o.curve?.from ?? o.at - (o.seconds ?? 0) * 1000;
const status = (at, d) => ({ k: 'status', at, state: d.state, until: whole(d.until), checking: d.checking || undefined, early: d.early || undefined, unsure: d.unsure ?? undefined });

const mic = ({ status: s, columns, stale }) => ({
  k: 'mic',
  at: Math.round(s.at),
  ready: s.ready,
  signal: s.signal,
  level: s.level,
  background: s.background,
  rise: s.rise,
  noise: s.noise,
  expected: some(s.expected),
  heard: some(s.heard.map((h) => ({ hex: h.hex, how: h.how, confidence: h.confidence, candidates: some(h.candidates), tones: some(h.tones), fundamental: h.fundamental ?? undefined }))),
  stale: stale || undefined,
  bands: columns.length ? coarse(columns) : undefined,
});

// shortcut: a record's columns are read back `rate` apart from its first (log.js). At 44.1 kHz they are
// 125.011 ms apart, so a time read back can be up to 1 ms early by the end of a record, though every column
// was reserved and checked at its own time. Cutting records to fix it costs extra posts.
function spec(from, columns) {
  const bytes = new Uint8Array(columns.length * BINS);
  columns.forEach((col, i) => bytes.set(col.bytes, i * BINS));
  return { k: 'spec', from, at: columns[0].at, rate: COLUMNS_S, cols: columns.length, bins: BINS, fmin: FMIN, octave: OCTAVE, lo: LO, step: STEP, data: base64(bytes) };
}

const newId = () => [...crypto.getRandomValues(new Uint8Array(8))].map((byte) => byte.toString(16).padStart(2, '0')).join('');

// `room` is the most characters in one batch and `max` the most kept waiting while the network is
// down: at a busy airport about 20 minutes of them, 4 MB.
export function createShare({ post, storage, locks, announce = () => {}, changed = () => {}, trimmed = () => {}, clock = Date.now, mono = () => performance.now(), id = newId, room = 30_000, max = 4_000_000 }) {
  let session = null; // while sharing: { id, since, n, pending, sending, off }: `since` when it began, `pending` and
  // `sending` a batch not yet through and the sending of it, `off` what cancels that
  let queue = []; // records waiting to be sent, as { text, keep }
  let bulk = []; // and the chunks of spectrogram, as text: each is a post of its own, after the rest
  let waiting = 0; // characters in both
  let feed = null; // the last `hfs:update`
  let banner = null; // the last status without a match: a new session cannot use an earlier reading
  let key = ''; // the set and environment the last `site` record was for
  let demo = false; // the demo sound has tuned the page
  let micAt = 0; // `at` of the last second of microphone recorded

  // When the network has been down too long the oldest go: of the spectrogram first, which is nearly
  // all of the bulk, then of the rest. `keep` marks what cannot be made again from anything else:
  // the set, the marks and the passes go last of all.
  function add(record, keep = false) {
    if (record.at < session.since) return; // nothing from before the switch went on
    const text = JSON.stringify(record);
    if (record.k === 'spec') bulk.push(text);
    else queue.push({ text, keep });
    waiting += text.length;
    while (waiting > max && bulk.length + queue.length > 1) {
      waiting -= (bulk.length ? bulk.shift() : queue.splice(Math.max(0, queue.findIndex((r) => !r.keep)), 1)[0].text).length;
    }
  }

  // ---- The spectrogram around each aircraft, each long noise and each mark ----
  // The last 30 s of columns are remembered, as bytes of this module's own: the engine goes on using
  // its arrays. A stretch is wanted from 30 s before the page or the engine expects or names an
  // aircraft until 30 s after the last of it, from 30 s before a mark until a minute after, and around
  // noise that no aircraft explains as NOISE_MS says. Wanted columns are sent 10 s at a time.
  // Stretches that touch or overlap are one: a column is never sent twice, and one that follows the
  // last column sent carries on that column's stretch.
  let ring = []; // { at, measured, bytes }, the newest last
  const wanted = []; // disjoint stretches around aircraft and marks
  const noiseWanted = []; // around unexplained noise, while the hour's allowance lasts
  let noiseFrom = null; // when the unexplained noise going on now began
  let sentTo = 0; // `at` of the last column put in a record
  let stretch = 0; // when the stretch it belongs to began
  let chunk = []; // the columns of the record being filled

  function cut() {
    if (chunk.length) add(spec(stretch, chunk));
    chunk = [];
  }
  function take(col) {
    if (col.at - sentTo > GAP_MS) {
      cut();
      stretch = col.at;
    }
    chunk.push(col);
    sentTo = col.at;
    if (chunk.length === CHUNK) cut();
  }
  // One tab owns the allowance for its sharing session. A denied or late
  // grant leaves the session sharing aircraft and marks as usual.
  async function claimNoise(s) {
    try {
      await locks?.request(NOISE_KEY, { ifAvailable: true }, (lock) => {
        if (!lock || session !== s) return;
        const times = JSON.parse(storage.getItem(NOISE_KEY) ?? '[]');
        if (!Array.isArray(times) || !times.every((at, i) => Number.isSafeInteger(at) && (!i || at >= times[i - 1]))) return;
        // For forward reservations the newest full allowance is sufficient,
        // even if an earlier version left a longer list.
        if (times.length > NOISE_LIMIT) {
          times.splice(0, times.length - NOISE_LIMIT);
          storage.setItem(NOISE_KEY, JSON.stringify(times));
        }
        s.spent = times;
        return new Promise((release) => { s.releaseNoise = release; });
      });
    } catch {
      // Locks or local storage unavailable.
    } finally {
      s.spent = null;
    }
  }

  // A new holder's clock or buffered columns can be behind the previous
  // holder. Never spend backwards into an hour whose times have been pruned.
  function reserve(cols) {
    const active = session.spent.slice();
    const allowed = new Set();
    for (const col of cols) {
      if (!Number.isSafeInteger(col.at) || col.at < active.at(-1)) continue;
      while (active.length && active[0] < col.at - HOUR_MS) active.shift(); // an hour counted with both ends in it
      if (active.length >= NOISE_LIMIT) continue;
      active.push(col.at);
      allowed.add(col);
    }
    if (allowed.size) {
      try {
        storage.setItem(NOISE_KEY, JSON.stringify(active));
        session.spent = active;
      } catch {
        return new Set(); // nothing may be queued without a saved reservation
      }
    }
    return allowed;
  }

  // Both the measurement and the whole millisecond recorded for it must fit.
  const inside = (ranges, col) => ranges.some(({ from, to }) => Math.min(col.at, col.measured) >= from && Math.max(col.at, col.measured) <= to);
  function capture(cols) {
    const noise = cols.filter((col) => col.at > sentTo && !inside(wanted, col) && inside(noiseWanted, col));
    const allowed = session.spent && noise.length && reserve(noise);
    for (const col of cols) {
      if (col.at <= sentTo) continue;
      if (inside(wanted, col) || (allowed && allowed.has(col))) take(col);
      else cut();
    }
  }

  function want(from, to, noise = false) {
    if (!session.spec) return;
    // A mark can arrive ahead of queued sound. Merge only overlapping stretches,
    // keeping earlier ones until the measurements themselves pass their ends.
    const ranges = noise ? noiseWanted : wanted;
    for (let i = ranges.length - 1; i >= 0; i--) {
      const r = ranges[i];
      if (from > r.to || to < r.from) continue;
      from = Math.min(from, r.from);
      to = Math.max(to, r.to);
      ranges.splice(i, 1);
    }
    ranges.push({ from, to });
    capture(ring);
  }

  function recordColumns(columns) {
    if (!session.spec || !columns.length) return;
    const fresh = columns.map(({ at, db }) => ({
      at: Math.round(at), measured: at, bytes: Uint8ClampedArray.from(db, (v) => (v - LO) / STEP),
    }));
    capture(fresh);
    ring.push(...fresh);
    if (ring.length > RING) ring.splice(0, ring.length - RING);
    const last = fresh.at(-1).measured;
    for (const ranges of [wanted, noiseWanted]) {
      for (let i = ranges.length - 1; i >= 0; i--) if (ranges[i].to < last) ranges.splice(i, 1);
    }
  }

  // The server has no more room for spectrogram: none is kept or sent for the rest of the session.
  function unspec() {
    session.spec = false;
    waiting -= bulk.reduce((sum, text) => sum + text.length, 0);
    [bulk, ring, chunk] = [[], [], []];
    trimmed();
  }

  // The set as it is now: when sharing begins, as of then.
  function place() {
    key = `${feed.site.lat},${feed.site.lon} ${feed.env}`;
    add({ ...site(feed), at: Math.max(feed.at, session.since) }, true);
  }

  // A shared match can only raise the flight forecast, never feed back into its history.
  // The page's alarms follow its own microphone, so expire this match independently.
  function recordStatus() {
    if (!session || !banner) return;
    clearTimeout(session.alarm);
    const at = clock();
    if (at < session.since) return;
    const m = session.match;
    let d = banner;
    if (banner.state && banner.state !== 'hold' && m && at >= m.at && at - m.at <= MIC_FRESH_MS) {
      const until = banner.deadlines?.find(([hex, end]) => end > at && m.hexes.includes(hex))?.[1];
      if (until) {
        d = { state: 'hold', checking: true, until };
        session.alarm = setTimeout(recordStatus, Math.min(until, Math.floor(m.at + MIC_FRESH_MS) + 1) - at);
      }
    }
    const record = status(null, d);
    const value = JSON.stringify(record);
    if (value === session.lastStatus) return;
    session.lastStatus = value;
    add({ ...record, at });
  }

  function end(full) {
    clearTimeout(session.alarm);
    session.releaseNoise?.();
    session.off.abort();
    session = null;
    [queue, bulk, waiting, ring, chunk, sentTo] = [[], [], 0, [], [], 0];
    wanted.length = noiseWanted.length = 0;
    noiseFrom = null;
    announce(null);
    if (full) changed();
  }

  // The next batch: records from the front of the line, as many as there is room for (always one).
  // With none of those left, one chunk of spectrogram.
  function pack(s, turn = false) {
    const batch = queue.length && !(turn && bulk.length) ? [] : [bulk.shift()];
    for (let size = 0; queue.length && (!batch.length || size + queue[0].text.length <= room); size += batch.at(-1).length) batch.push(queue.shift().text);
    waiting -= batch.reduce((sum, text) => sum + text.length, 0);
    return `{"id":"${s.id}","n":${s.n++},"sent":${clock()},"events":[${batch.join(',')}]}`;
  }

  // After the server refused a batch for now, each flush sends at most RECOVER posts, the last of them
  // spectrogram if any waits, until nothing is left: a backlog all at once would take the requests a
  // minute the flight data shares with it.
  const RECOVER = 3;
  async function send(s) {
    try {
      for (let n = 1; session === s; n++) {
        const last = s.recovering && n >= RECOVER;
        if (!(s.pending ??= queue.length || bulk.length ? pack(s, last) : null)) break;
        const answer = await post(s.pending, s.off.signal);
        if (session !== s) return; // switched off while it was on its way
        if (answer?.full) return end(true);
        // Refused for now: nothing more is sent, by any flush, until the server's wait is over.
        if (answer?.retry > 0) return void Object.assign(s, { retryAt: mono() + answer.retry * 1000, recovering: true });
        s.pending = null;
        if (!queue.length && !bulk.length) s.recovering = false;
        if (answer?.spec === false && s.spec) unspec();
        if (last) break;
      }
    } catch {
      // Not through: said nowhere, and tried again at the next flush.
    }
  }

  return {
    get on() { return !!session; },
    get spec() { return !!session?.spec; },

    start() {
      if (session) end();
      session = { id: id(), since: clock(), n: 0, pending: null, sending: null, off: new AbortController(), spec: true };
      claimNoise(session);
      [key, micAt] = ['', 0];
      if (feed) place();
      recordStatus();
      announce(session.id, session.since);
      this.flush(); // the server learns of the session now, so that it keeps the feed from the next poll on
    },

    // Off: nothing more is kept or recorded, what was waiting is not sent, and a batch on its way is cancelled.
    stop() {
      if (session) end();
    },

    update(d) {
      if (d.flight) d = { ...d, ...d.flight };
      feed = d;
      if (!session) return;
      const moved = key !== `${d.site.lat},${d.site.lon} ${d.env}`;
      if (moved) {
        session.match = null;
        place();
      }
      add(poll(d, demo));
      if (moved) this.flush(); // a session that began before the first update is made known to the server here
    },

    status(d) {
      banner = d.flight ?? d;
      if (session && !banner.state) session.match = null;
      recordStatus();
    },

    tune(d) {
      demo = !!d.demo;
      if (session) add({ k: 'tune', at: clock(), floor: d.floor ?? null, trim: d.trim ?? {}, demo: demo || undefined });
    },

    // A second of listening (listen-core.js). Nothing the demo sound produced is recorded, or remembered,
    // and no column whose audio began before the switch went on.
    heard(d) {
      if (!session || d.demo || d.since !== session.since) return;
      if (d.reset) {
        session.match = null;
        recordStatus();
        return;
      }
      const { at, expected, heard, noise } = d.status;
      if (at == null || at < session.since) return;
      const named = !d.stale && d.status.ready && d.status.signal && !d.status.clipping
        ? heard.filter((h) => h.hex && (h.how === 'doppler' || h.how === 'envelope')).map((h) => h.hex)
        : [];
      session.match = named.length ? { at, hexes: named } : null;
      recordStatus();
      if (at - micAt > 5000) add({ k: 'listen', at: Math.round(at), rate: d.rate });
      if (at - micAt > 2000) noiseFrom = null; // the microphone stopped: noise after it is another noise
      micAt = at;
      const columns = d.columns.filter((col) => col.at - REACH_MS >= session.since);
      // Keep the existing recording limits too. A timeout alone cannot establish consent:
      // even a recent match can depend on a much older background or loudness history.
      const after = (ms) => at - ms >= session.since;
      const record = mic({ ...d, columns: columns.length === d.columns.length ? columns : [] });
      if (!after(1000)) record.signal = null;
      if (!after(LEVEL_MS)) Object.assign(record, { level: null, rise: null });
      if (!after(LOOK_MS)) Object.assign(record, { noise: null, heard: undefined });
      add(record);
      for (const o of d.observations) if (measured(o) - LOOK_MS >= session.since) add({ k: 'pass', ...o, stale: o.stale || d.stale || undefined }, true);
      // The page predicts an aircraft audible now (an estimate and a "cannot tell" count), or the
      // engine expects one, or has named one or the aircraft its noise could be.
      const aircraft = expected.length || heard.some((h) => h.hex || h.candidates?.length) || feed?.windows.some((w) => w.start <= at && w.end >= at);
      if (aircraft) want(at - BEFORE_MS, at + AFTER_MS);
      // Or noise it takes for an aircraft, with none to explain it: once it has gone on for NOISE_MS.
      noiseFrom = noise ? (noiseFrom ?? at - 1000) : null; // from the start of its first second
      if (session.spent && noise && !aircraft && at - noiseFrom >= NOISE_MS) want(noiseFrom - AROUND_MS, at + AROUND_MS, true);
      recordColumns(columns);
    },

    mark(heard) {
      if (!session) return;
      const at = clock();
      add({ k: 'mark', at, heard }, true);
      want(at - BEFORE_MS, at + AFTER_MARK_MS);
    },

    // One batch at a time, each until the server has answered for it. A batch that did not get
    // through is kept as it is and sent again, so the server can tell a repeat by its number. Asked
    // again while it is sending, it gives the same promise: there is never a second line to the server.
    // shortcut: when the page is closed only the batch it sends at that moment arrives: everything
    // waiting but the spectrogram (its last 20 s at most are lost). If a batch was already on its way
    // just then, what was recorded since it was made is lost too, and while the server's wait after a
    // refusal is on nothing is sent at all. Send those with requests of their own if that ever matters.
    // shortcut: the spectrogram goes as base64 in JSON like everything else, a third more to upload
    // than its bytes (12 MB an hour at most, not 9). Post the bytes themselves if mobile data matters.
    flush() {
      const s = session;
      if (!s) return Promise.resolve();
      cut(); // what there is of the spectrogram goes now, not when its 10 s are full
      if (!s.sending && !(mono() < s.retryAt) && (s.pending || queue.length || bulk.length)) s.sending = send(s).finally(() => (s.sending = null));
      return s.sending ?? Promise.resolve();
    },
  };
}
