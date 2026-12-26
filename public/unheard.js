// Quiet microphone evidence for this window only. A sound too loud for the input is a sound heard.
// shortcut: 20 s of continuous listening and a 3 dB rise are uncalibrated; check more aircraft and inputs.
export const UNHEARD_MS = 20_000;
export const MIC_FRESH_MS = 2000;

// A flight update alone moves the ends, but adds no listening time.
export function unheard(known, windows, now, sample) {
  const before = new Map(known);
  // Nor does a window missing from one update, such as while the warning level is moved, end what was heard in it.
  if (sample !== undefined) known.clear();
  if (sample?.demo || sample?.stale) return [];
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
    // The clip itself, not the seconds its warning stays up.
    if (w.start <= now && (sound || s?.clipAt >= w.start)) k.heard = true;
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
