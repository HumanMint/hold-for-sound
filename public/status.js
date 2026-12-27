// What the status banner says, worked out from the audible windows. Pure functions, shared by the
// page and the tests.

export const STALE_MS = 20_000; // flight data older than this is not trusted
// A public server keeps a quiet sky's answer for a minute, or 30 s beside a runway, rather than 10 s
// (cadence.js), and says so with `every`, the seconds it keeps the answer. The data may then be that
// much older, and is trusted a third longer than that: 80 s, or 40 s. The server only goes quiet when
// nothing could be heard within this time.
// shortcut: the third over a slow answer is a guess, like the 10 s over a fast one. The page polls every
// 5 s and the feed is a second or two behind, so a 30 s answer is read at most about 37 s old.
export const staleAfter = (every = 0) => (every > 10 ? Math.max(STALE_MS, (every * 4000) / 3) : STALE_MS);
export const SOON_MS = 60_000; // an aircraft this close turns "clear" into "heads up"

// Overlapping windows run together into one hold. `windows` have start/end in epoch ms and are sorted
// by start. Returns the holds that have not ended yet, in order, each { start, end, first, members }, where
// `first` is the aircraft that starts it.
export function holds(windows, now) {
  const out = [];
  for (const w of windows) {
    if (w.end <= now || w.unsure || w.notHeard) continue; // expired, uncertain or currently not heard: no hold rests on that
    const last = out.at(-1);
    if (last && w.start <= last.end) {
      last.end = Math.max(last.end, w.end);
      last.members.push(w);
    } else out.push({ start: w.start, end: w.end, first: w, members: [w] });
  }
  return out;
}

// `state` is 'hold' (audible now), 'soon' (audible within a minute), 'clear', or '' when the flight
// data is too old to say. `until` is the moment the countdown runs to: the end of this hold, or the
// start of the next one (null when nothing is predicted). `current` is the hold under way and `next`
// the one after it. `staleMs` is staleAfter() for the newest answer.
// A window marked `unsure` belongs to an aircraft the feed lost so long ago that nothing can be
// predicted from its last position any more, though it was still due to be heard (lost.js). It is no
// hold, and while one is open the state is never 'clear': it is 'soon', with the window as `unsure`.
export function status(windows, now, lastData, staleMs = STALE_MS) {
  if (now - lastData > staleMs) return { state: '' }; // never call it clear on old data
  const [a, b] = holds(windows, now);
  if (a && a.start <= now) return { state: 'hold', until: a.end, current: a, next: b };
  const quiet = windows.find((w) => w.notHeard && w.start <= now && w.end > now);
  const unsure = windows.find((w) => w.unsure && w.start <= now && w.end > now);
  if (unsure) return { state: 'soon', unsure, until: a ? a.start : null, next: a };
  if (quiet) return { state: 'soon', notHeard: quiet, until: a ? a.start : null, next: a };
  return { state: a && a.start - now < SOON_MS ? 'soon' : 'clear', until: a ? a.start : null, next: a };
}

export const SETTLE_MS = 10_000; // how long a hold that stopped early is kept up before it is called clear
// The longest a hold waits for newer flight data to agree that it is over. An answer the server keeps
// for 10 s is replaced within 15 s (the page polls every 5 s) and is a second or two old: this leaves
// room for that, and is also when such an answer stops being trusted, so with no newer data the wait
// ends in no data and not in clear. It is no longer for one kept 30 or 60 s: the server keeps an answer
// that long only when nothing in it could come near.
export const CONFIRM_MS = STALE_MS;

// A hold is not called over on the first sign of it. A borderline aircraft can drop out of the
// predictions for a poll or two, and a fresh report of an aircraft the feed had lost can end the
// hold sooner than the estimate said (lost.js): so a hold that stops well before it was due
// (`early`) is kept up for 10 s. One that ends on time was timed by a prediction made before it
// ended, and the next one often adds a second or two. Either is kept up until flight data newer than
// its end agrees. `was` is what this returned last time, or null, and `dataAt` is the moment the newest
// flight data describes: a poll that ran on an answer from before the end agrees to nothing. While it
// is holding on, the result has `checking: true`, and `until` is the latest the wait can end. A hold that
// comes back during the check and then ends still has to wait it out: `settle` is when its 10 s are over, and
// `need` the moment the flight data has to have reached.
export function steady(s, now, was, dataAt = now) {
  if (!s.state || was?.state !== 'hold') return s; // no data, or nothing to hold on to
  let { settle = 0, need = 0 } = was;
  if (s.state === 'hold') return settle > now || need > dataAt ? { ...s, settle, need } : s;
  const lostAt = was.checking ? was.lostAt : now;
  const due = was.checking ? was.due : was.until; // when the hold was predicted to end
  const early = due - lostAt >= 3000;
  if (early) settle = Math.max(settle, lostAt + SETTLE_MS);
  need = Math.max(need, early ? lostAt : due);
  if (now - lostAt >= CONFIRM_MS || (dataAt >= need && now >= settle)) return s;
  return { state: 'hold', checking: true, early, lostAt, due, settle, need, until: early && dataAt >= need ? settle : lostAt + CONFIRM_MS, current: was.current, next: s.next };
}

// Only a real prediction can put an aircraft in this map or renew its deadline. An early
// disappearance starts its 20 s then, even while another aircraft keeps the group on Hold.
// A late redraw cannot move the deadline past the predicted end plus those 20 s.
function participants(was, now) {
  const recent = new Map();
  for (const [hex, member] of was?.recent ?? []) {
    const until = member.until ?? Math.min(now, Math.ceil(member.w.end)) + CONFIRM_MS;
    if (until > now) recent.set(hex, { ...member, until });
  }
  return recent;
}

// Apply only after all three steady() checks. Their histories and deadlines stay independent of
// anything the microphone adds here. No data still wins, and a new hold always starts at once.
export function caution(s, now, was, matches) {
  if (!s.state) return s;
  const recent = participants(was, now);
  if (s.state === 'hold') {
    if (s.checking) return { ...s, group: was.group, recent };
    // Keep the names of recent participants through a brief dropout, without keeping their times.
    const group = new Map(s.current.members.map((w) => [w.hex, { w, at: now }]));
    if (was?.group && s.current.members.some((w) => was.group.has(w.hex))) {
      for (const [hex, member] of was.group) {
        if (!group.has(hex) && member.w.start <= member.at && now - member.at <= SETTLE_MS) group.set(hex, member);
      }
    }
    for (const w of s.current.members) if (w.start <= now) recent.set(w.hex, { w, group });
    return { ...s, group, recent };
  }

  // shortcut: allow up to 5 s of drift during the first two polls after a warning. Remember
  // the original expiry even through Clear: a brief dip under a minute must not restart it.
  const warned = new Map();
  let drift = false;
  for (const w of s.next?.members ?? []) {
    const left = w.start - now;
    const expiry = was?.warned?.get(w.hex);
    if (left < SOON_MS) warned.set(w.hex, expiry ?? now + 10_000);
    else if (expiry && left <= SOON_MS + 5000) {
      warned.set(w.hex, expiry);
      if (now < expiry) drift = true;
    }
  }
  // Sharing needs the same forecast, including drift, when a match rests on private sound.
  const forecast = { ...s, state: drift ? 'soon' : s.state, recent, warned };
  // A match can arrive late, or return after a gap, even after the flight check said Clear.
  for (const hex of matches) {
    const member = recent.get(hex);
    if (member) return { state: 'hold', checking: true, until: member.until, group: member.group, match: member.w, withoutMatch: forecast, next: s.next, recent, warned };
  }
  return forecast;
}
