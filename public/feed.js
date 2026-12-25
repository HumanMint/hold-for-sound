// HTTP failures must stay failures, including an HTML error page from the public proxy.
// Retry-After is shared with the server, which pauses the upstream across all watched locations.
export function retryAfter(value, now = Date.now()) {
  if (!value) return 0;
  const seconds = Number(value);
  const ms = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(value) - now;
  return Number.isFinite(ms) ? Math.max(0, Math.ceil(ms / 1000)) : 0;
}

export async function feedResponse(response) {
  const fail = (message) => Object.assign(new Error(message), {
    name: 'FeedError', retryAfter: retryAfter(response.headers.get('retry-after')) || (response.status === 429 ? 60 : 0),
  });
  let quota = false;
  if (response.status === 429) {
    try { quota = (await response.json())?.code === 'flight_quota'; }
    catch (error) { if (error.name === 'AbortError') throw error; }
  }
  if (!response.ok) throw fail(quota ? 'Flight-data provider quota exhausted.' : response.status === 429
    ? 'Flight-data service is busy. Retrying automatically.'
    : 'Flight-data service is unavailable. Retrying automatically.');
  let data;
  try { data = await response.json(); } catch (error) {
    if (error.name === 'AbortError') throw error;
    throw fail('Flight-data service returned an unreadable response. Retrying automatically.');
  }
  if (!Array.isArray(data?.ac)) throw fail('Flight-data service returned incomplete data. Retrying automatically.');
  return data;
}

// After a poll that failed: `retryAt`, when the server said data may come back (the countdown shown;
// an earlier one is kept when this failure gave none), and `askAt`, when to ask it again. The server
// holds every pause itself and answers a paused request without asking the provider, so the page asks
// again within ASK_S whatever it was told. A pause the server ends early (restarted with a new key,
// say) is then seen within a minute, not after the hours a provider's quota reset can say.
export const ASK_S = 60;
export function wait(retryAfterS, now, retryAt = 0) {
  return {
    retryAt: retryAfterS > 0 ? now + retryAfterS * 1000 : Math.max(retryAt, now),
    askAt: now + Math.min(retryAfterS || 0, ASK_S) * 1000,
  };
}

// The poller's side of that: app.js asks `due(now)` before each poll, and tells it how each one went.
// `retryAt` is the countdown to show.
export function pacer() {
  let retryAt = 0;
  let askAt = 0;
  return {
    get retryAt() { return retryAt; },
    due: (now) => now >= askAt,
    failed(retryAfterS, now) { ({ retryAt, askAt } = wait(retryAfterS, now, retryAt)); },
    worked() { retryAt = askAt = 0; },
  };
}

// A page left in a hidden tab would ask all day for nobody: it stops once it has been hidden this long
// (paused() in app.js), and asks again the moment it is shown.
// shortcut: a browser that freezes hidden tabs sooner than that runs nothing here, and the tab's title keeps
// the last word it had until the tab is shown.
export const PAUSE_MS = 30 * 60_000;

// In public the server gives the same answer for 10 to 60 s (cadence.js), and says in it for how many
// seconds more: `left`. A poll that certainly falls before that is over does not ask, and runs on the
// answer the page holds, as the server would have given it again: the same rows, with a larger `age`.
// Whatever is in doubt asks, as every poll did before.
// `held` is { answer, asked, got }: an answer as it came, and stamp() when its request started and when
// it had come. Returns whether the poll at `now` runs on it, or has to ask.
export const stamp = () => ({ at: Date.now(), ran: performance.now() });
const EARLY_MS = 1500; // asks this much before the answer runs out, for a request that is slower to arrive than the last was
const TRIP_MS = 2000; // an answer longer on its way than this: how old it is, is not known well enough to keep
const SLIP_MS = 1000; // the two clocks this far apart: the page slept, or its clock was set
export function again(held, now) {
  // The server fetches the weather after the first answer without it: the next one may have it.
  if (!held?.answer.left || !held.answer.weather) return false;
  const { answer, asked, got } = held;
  const since = now.at - asked.at; // from the start of the request, so never later than the server's own count
  if (got.at < asked.at || now.at < got.at) return false; // the clock was set back: any age would be wrong
  if (since >= answer.left * 1000 - EARLY_MS || got.at - asked.at > TRIP_MS) return false;
  if (Math.abs(since - (now.ran - asked.ran)) > SLIP_MS) return false;
  return true;
}

// How old the flight data in `held` is at `now`, in seconds: what the server said it was, and all the
// time since it was asked for, less what the server spent getting it (`took`), which it had counted. An
// answer slow on its way, or one that came while the tablet slept, is as old as that makes it. Of the
// two clocks the one that went further counts: performance.now() may stop while a device sleeps, and
// Date.now() can be set back.
export const ageOf = ({ answer, asked }, now) => (answer.age ?? 0) + Math.max(0, Math.max(now.at - asked.at, now.ran - asked.ran) / 1000 - (answer.took ?? 0));
// Whether the device's clock was set back between two stamps: every time the page holds is then ahead
// of the clock, and old data would look new for as long as it was set back by.
export const setBack = (was, now) => now.at - was.at < now.ran - was.ran - SLIP_MS;

export function retryIn(seconds) {
  const s = Math.max(0, Math.ceil(seconds));
  if (s >= 3600) return `${Math.floor(s / 3600)}h ${Math.floor(s % 3600 / 60)}m`;
  if (s >= 60) return `${Math.floor(s / 60)}m ${s % 60}s`;
  return `${s}s`;
}
