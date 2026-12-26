// Quiet microphone evidence for this window only. listen-core.js asks twice, of the engine and of its detector
// on the whole sound, and believes only what both say.
// shortcut: 20 s of continuous listening and a 3 dB rise are uncalibrated; check more aircraft and inputs.
export const UNHEARD_MS = 20_000;
export const MIC_FRESH_MS = 2000;

// A flight update alone moves the ends, but adds no listening time.
export function unheard(known, windows, now, sample) {
  const before = new Map(known);
  // Nor does a window that goes for a while, such as when the warning level is moved, end what was heard in it.
  const bad = sample?.demo || sample?.stale;
  for (const [hex, k] of before) if (bad || (sample !== undefined && !(k.heard && k.end > now))) known.delete(hex);
  if (bad) return [];
  const s = sample?.status;
  const fresh = s?.signal && s.at != null && now >= s.at && now - s.at <= MIC_FRESH_MS;
  const sound = fresh && (s.rise >= 3 || s.noise || s.heard?.length);
  const clean = fresh && s.ready && Number.isFinite(s.rise);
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
