// Quiet microphone evidence for this window only. listen-core.js believes only what unheard() and quiet() both say.
// shortcut: 20 s of continuous listening and a 3 dB rise are uncalibrated; check more aircraft and inputs.
export const UNHEARD_MS = 20_000;
export const MIC_FRESH_MS = 2000;

// 20 s of quiet from one reading to the next, with nothing heard since the first. A helicopter due at two readings
// in a row is the same one, however its window was predicted in between. Any gap starts again.
export function quiet(known, windows, now, sample) {
  const s = sample?.status;
  if (sample?.demo || sample?.stale || !s?.ready || !s.signal || !Number.isFinite(s.rise) || now < s.at || now - s.at > MIC_FRESH_MS) {
    known.clear();
    return [];
  }
  const active = windows.filter((w) => w.category === 'A7' && !w.lost && !w.unsure && w.start <= now && w.end > now);
  const here = new Set(active.map((w) => w.hex));
  for (const hex of known.keys()) if (!here.has(hex)) known.delete(hex);
  const out = [];
  for (const w of active) {
    let k = known.get(w.hex);
    if (!k || s.at - k.at > MIC_FRESH_MS || s.at < k.at) k = { from: Math.max(s.at, w.start), heard: false };
    k.at = s.at;
    k.heard ||= s.rise >= 3 || s.noise || (s.heard ?? []).length > 0;
    known.set(w.hex, k);
    if (!k.heard && s.at - k.from >= UNHEARD_MS) out.push(w.hex);
  }
  return out;
}

// What was heard lasts as long as its window, through any gap. `clean: false` is a reading that is no evidence of
// quiet. A flight update alone moves the ends, but adds no listening time.
export function unheard(known, windows, now, sample) {
  const before = new Map(known);
  // Nor does a window that goes for a while, such as when the warning level is moved, end what was heard in it.
  const bad = sample?.demo || sample?.stale;
  for (const [hex, k] of before) if (bad || (sample !== undefined && !(k.heard && k.end > now))) known.delete(hex);
  if (bad) return [];
  const s = sample?.status;
  const fresh = s?.signal && s.at != null && now >= s.at && now - s.at <= MIC_FRESH_MS;
  const sound = fresh && (s.rise >= 3 || s.noise || s.heard?.length);
  const clean = fresh && s.ready && s.clean !== false && Number.isFinite(s.rise);
  const out = [];
  for (const w of windows) {
    if (w.category !== 'A7' || w.end <= now) continue;
    const last = before.get(w.hex);
    const k = last && w.start < last.end ? last : {};
    k.end = w.end;
    known.set(w.hex, k);
    if (w.start <= now && sound) k.heard = true;
    if (k.heard) continue;
    if (w.start > now || w.lost || w.unsure || (sample !== undefined && !clean)) k.from = null;
    else if (clean) {
      if (k.from == null || s.at < k.at || s.at - k.at > MIC_FRESH_MS) k.from = Math.max(s.at, w.start);
      k.at = s.at;
    }
    if (k.from != null && now - k.at <= MIC_FRESH_MS && k.at - k.from >= UNHEARD_MS) out.push(w.hex);
  }
  return out;
}

// Apply only to a current, reported helicopter window. Keep the window so the banner cannot go Clear.
export function notHeard(windows, evidence, now) {
  const ids = evidence && now >= evidence.at && now - evidence.at <= MIC_FRESH_MS ? evidence.hexes : [];
  return windows.map((w) => ids.includes(w.hex) && w.category === 'A7' && !w.lost && !w.unsure && w.start <= now && w.end > now ? { ...w, notHeard: true } : w);
}
