import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { feedResponse, retryAfter, retryIn, wait, pacer, again, ageOf, setBack, ASK_S } from '../public/feed.js';

test('feed errors handle proxy HTML, malformed success and provider retry delays', async () => {
  await assert.rejects(feedResponse(new Response('<html>Bad gateway</html>', { status: 502 })),
    error => error.name === 'FeedError' && /service is unavailable/.test(error.message) && !error.message.includes('Unexpected'));
  await assert.rejects(feedResponse(new Response('not JSON')), /unreadable response/);
  await assert.rejects(feedResponse(Response.json({})), /incomplete data/);
  await assert.rejects(feedResponse(new Response('rate limit exceeded', { status: 429, headers: { 'retry-after': '120' } })),
    error => error.retryAfter === 120 && /service is busy/.test(error.message));
  await assert.rejects(feedResponse(new Response('', { status: 429 })), error => error.retryAfter === 60);
  await assert.rejects(feedResponse(new Response('', { status: 429, headers: { 'retry-after': '5' } })), error => error.retryAfter === 5);
  assert.deepEqual(await feedResponse(Response.json({ ac: [], age: 0 })), { ac: [], age: 0 });
});

test('aborting a response body keeps AbortError so sharing changes do not show a feed failure', async () => {
  const stream = new ReadableStream({ start(controller) { controller.error(new DOMException('Aborted', 'AbortError')); } });
  await assert.rejects(feedResponse(new Response(stream)), { name: 'AbortError' });
});

test('Retry-After accepts seconds and HTTP dates without turning invalid values into waits', () => {
  const now = Date.parse('2026-11-11T00:00:00Z');
  assert.equal(retryAfter('18', now), 18);
  assert.equal(retryAfter('Wed, 11 Nov 2026 00:02:00 GMT', now), 120);
  for (const value of [null, '', 'invalid', '-1', 'Infinity', 'Tue, 10 Nov 2026 23:59:00 GMT']) {
    assert.equal(retryAfter(value, now), 0);
  }
});

test('quota errors are explicit and long retry countdowns stay readable', async () => {
  await assert.rejects(feedResponse(Response.json({ code: 'flight_quota' }, { status: 429, headers: { 'retry-after': '44283' } })), e => /quota exhausted/.test(e.message) && e.retryAfter === 44283);
  assert.equal(retryIn(44283), '12h 18m');
  assert.equal(retryIn(65), '1m 5s');
  assert.equal(retryIn(4.5), '5s');
});

test('however long the server says a pause lasts, the page asks it again within a minute', async () => {
  // The overnight session: a quota answer said 6 h, and the page made no request for 6 h 17 min. The
  // server answers a paused request itself, so asking costs the provider nothing, and a pause it ends
  // early (a restart with a new key) is seen within a minute.
  const now = Date.parse('2026-11-11T02:00:07Z');
  const quota = await feedResponse(Response.json({ code: 'flight_quota' }, { status: 429, headers: { 'retry-after': '22620' } })).catch((e) => e);
  assert.equal(ASK_S, 60);
  assert.deepEqual(wait(quota.retryAfter, now), { retryAt: now + 22_620_000, askAt: now + 60_000 }, 'the countdown says 6h 17m; the next ask is a minute away');
  // The rest wait as long as they are told, up to that minute, and a failure that names no wait asks at the next poll.
  const busy = await feedResponse(new Response('', { status: 429 })).catch((e) => e);
  assert.deepEqual(wait(busy.retryAfter, now), { retryAt: now + 60_000, askAt: now + 60_000 });
  assert.deepEqual(wait(5, now), { retryAt: now + 5000, askAt: now + 5000 });
  assert.deepEqual(wait(0, now), { retryAt: now, askAt: now });
  // Asking again while still paused: the server's newer word is the countdown, and a failure with no
  // word of its own (a gateway error) keeps the one already shown.
  const later = now + 60_000;
  assert.deepEqual(wait(22_560, later, now + 22_620_000), { retryAt: later + 22_560_000, askAt: later + 60_000 });
  assert.deepEqual(wait(0, later, now + 22_620_000), { retryAt: now + 22_620_000, askAt: later });
  assert.equal(retryIn(22_620), '6h 17m');
});

test('the poller, every 5 s against a server paused for 6 h, asks once a minute and sees the pause end early', async () => {
  // The server's pause would run 6h 17m; it is restarted with a new key 10 minutes in.
  const start = Date.parse('2026-11-11T02:00:07Z');
  const pausedUntil = start + 22_620_000;
  const restarted = start + 10 * 60_000;
  const answer = (now) => (now < restarted
    ? new Response(JSON.stringify({ code: 'flight_quota' }), { status: 429, headers: { 'retry-after': String(Math.ceil((pausedUntil - now) / 1000)) } })
    : Response.json({ ac: [] }));
  const pace = pacer();
  const asked = [];
  let data = 0;
  for (let now = start; now <= start + 30 * 60_000 && !data; now += 5000) {
    if (!pace.due(now)) continue; // poll() in app.js
    asked.push(now);
    try {
      await feedResponse(answer(now));
      pace.worked();
      data = now;
    } catch (e) {
      pace.failed(e.retryAfter, now);
      assert.equal(pace.retryAt, pausedUntil, 'the countdown shown is the server\'s');
    }
  }
  assert.ok(data && data - restarted <= ASK_S * 1000, `data ${(data - restarted) / 1000} s after the restart`);
  assert.ok(asked.every((at, i) => !i || at - asked[i - 1] === 60_000), 'once a minute while paused');
  assert.equal(pace.retryAt, 0);
  // poll() asks the pacer, and nothing else, whether to ask.
  const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  const poll = app.slice(app.indexOf('async function poll() {')).split('\n');
  assert.deepEqual(poll.slice(1, 4).map((line) => line.trim()), ['if (!site || paused()) return;', 'if (!site.runways) findRunways();', 'if (!pace.due(Date.now())) return;']);
  assert.ok(app.includes('pace.failed(e.retryAfter, Date.now());') && app.includes('pace.worked();'));
  assert.doesNotMatch(app, /feedRetryAt|askAt/);
});

test('a poll before the server has another answer runs on the one held, older; whatever is in doubt asks', () => {
  // Asked for at 0, came at 1 s, all of it spent by the server: 55 s left then, and rows 2 s old.
  const answer = { ac: [{ hex: 'aaa111', seen_pos: 0.5 }], every: 60, age: 2, took: 1, left: 55, weather: { at: 0 } };
  const at = (ms, ran = ms) => ({ at: 1e12 + ms, ran });
  const held = { answer, asked: at(0), got: at(1000) };
  assert.deepEqual([again(held, at(5000)), ageOf(held, at(5000))], [true, 6]);
  assert.deepEqual([again(held, at(50_000)), ageOf(held, at(50_000))], [true, 51]);
  assert.deepEqual(answer.ac, [{ hex: 'aaa111', seen_pos: 0.5 }], 'the rows held are as they came');
  assert.equal(again(held, at(53_500)), false, 'counted from the start of the request, and 1.5 s early');
  assert.equal(again(null, at(5000)), false);
  assert.equal(again({ ...held, answer: { ...answer, left: undefined } }, at(5000)), false, 'a server that does not say');
  assert.equal(again({ ...held, answer: { ...answer, weather: null } }, at(5000)), false, 'the weather is still to come');
  assert.equal(again({ ...held, got: at(4500) }, at(5000)), false, 'stalled on its way: it would count as 4.5 s newer than it is');
  assert.equal(again(held, at(-1)), false, 'before it was asked for');
  assert.equal(again({ ...held, got: at(2000) }, at(1500, 2100)), false, 'the clock went back a little since it came: an age below its own');
  assert.equal(again({ ...held, got: at(-500, 100) }, at(300, 900)), false, 'the clock went back a little while it was on its way');
  assert.equal(again(held, at(30_000, 10_000)), false, 'the page slept, or its clock went forward');
  assert.equal(again(held, at(10_000, 30_000)), false, 'its clock went back');
});

test('time on the way counts as age, whatever the clocks did meanwhile', () => {
  const at = (ms, ran = ms) => ({ at: 1e12 + ms, ran });
  const held = (got, took = 0.3) => ({ answer: { ac: [], age: 2, took }, asked: at(0), got });
  assert.equal(ageOf(held(at(400)), at(300)), 2, 'all of it the server at work: already in its age');
  assert.equal(ageOf(held(at(21_300)), at(21_300)), 23, '21 s on its way');
  assert.equal(ageOf(held(at(60_300, 300)), at(60_300, 300)), 62, 'asleep for a minute of it');
  assert.equal(ageOf(held(at(-599_000, 1300)), at(-599_000, 1300)), 3, 'the clock set back 10 min meanwhile');
  assert.equal(ageOf(held(at(1000), 1.4), at(1000)), 2, 'never younger than the server said');
  assert.equal(ageOf({ answer: {}, asked: at(0), got: at(0) }, at(5000)), 5);
  assert.deepEqual([at(1000), at(3_600_000, 1000), at(-1000, 1000), at(400, 1000)].map((now) => setBack(at(0), now)), [false, false, true, false], 'on time, asleep, set back, drifting');
});

test('running on held answers, pages get each new one on the same poll as when they always asked', () => {
  // Two pages at one place, polls that drift, and requests 20 to 1500 ms on their way.
  let seed = 7;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const polls = [];
  for (const page of [0, 1]) for (let n = 0; n < 2000; n++) polls.push({ page, at: page * 1700 + n * 5001.5 + random() * 40, up: 20 + random() * 1480 });
  polls.sort((a, b) => a.at + a.up - b.at - b.up); // as they reach the server
  const watch = (every, reuse) => {
    const held = [];
    const got = []; // which answer each poll ran on
    let asks = 0;
    let hit = { until: -1, n: 0 };
    for (const { page, at, up } of polls) {
      const now = { at, ran: at };
      if (!reuse || !again(held[page], now)) {
        asks++;
        if (at + up > hit.until) hit = { until: at + up + every * 1000, n: hit.n + 1 };
        held[page] = { answer: { n: hit.n, left: (hit.until - at - up) / 1000, weather: {} }, asked: now, got: now };
      }
      got.push(held[page].answer.n);
    }
    return { got, asks };
  };
  for (const [every, most] of [[4, 1.01], [10, 0.7], [30, 0.3], [60, 0.15]]) {
    const always = watch(every, false);
    const held = watch(every, true);
    assert.deepEqual(held.got, always.got, `${every} s: no answer later, and none more from the provider`);
    assert.ok(held.asks < most * always.asks, `${every} s: ${held.asks} requests for ${always.asks}`);
  }
  // A shared session is kept by the server only as it answers, and a failure drops the answer held.
  const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.ok(app.includes('if (shared || !again(held, asked)) {'));
  assert.match(app, /catch \(e\) \{\n    if \(late\(\)\) return;\n    if \(held\) held.answer = \{ \.\.\.held\.answer, left: 0 \};/);
});
