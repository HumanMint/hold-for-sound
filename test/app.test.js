import test from 'node:test';
import assert from 'node:assert/strict';
import { createCore } from '../public/listen-core.js';
import { createShare } from '../public/share-core.js';
import { open, saved, sky, jet } from './fixtures/page.mjs';

// What the page says over time, from app.js itself on a page with nothing real in it (fixtures/page.mjs).

test('an empty list no longer promises eight quiet minutes on old data', async (t) => {
  const page = await open(t, { saved: saved(), answer: () => sky() });
  assert.match(page.$('none').textContent, /8 minutes/);
  page.setClock(21_000);
  await page.tick(1);
  assert.equal(page.said().word, 'No data');
  assert.equal(page.$('none').textContent, '—');
});

test('No data keeps the aircraft and open details without old times or confidence, until a fresh answer', async (t) => {
  let answer = () => sky([jet(8)]);
  const page = await open(t, { saved: saved(), answer: () => answer() });
  const row = page.$('upcoming').children[0];
  const value = (name) => row.querySelector('.' + name).textContent;
  const facts = () => Object.fromEntries(row.querySelector('.facts').children.map((d) => [d.firstChild.textContent, d.lastChild.textContent]));
  const select = (hex) => page.send('hfs:select', { hex });
  await select(row.dataset.hex);
  assert.match(value('sure'), /confidence/);
  answer = () => sky();
  await page.tick(5);
  assert.match(value('doing'), /contact lost .* ago/);
  answer = () => new Promise(() => {});
  await page.tick(21);
  assert.equal(page.said().word, 'No data');
  assert.equal(page.$('upcoming').children[0], row);
  assert.equal(value('flight'), 'TST1');
  assert.equal(row.firstElementChild.getAttribute('aria-expanded'), 'true');
  assert.deepEqual(['when', 'lasts', 'sure'].map(value), ['—', '—', '—']);
  assert.doesNotMatch(value('doing'), /ago/);
  assert.equal(facts().Audible, '—');
  assert.equal(facts()['Contact lost'], '—');
  assert.equal(facts()['From set'], '—');
  await select(null);
  await select(row.dataset.hex);
  assert.equal(facts().Audible, '—');
  answer = () => sky([jet(8)]);
  await page.tick(4);
  assert.match(value('sure'), /confidence/);
  assert.match(facts().Audible, / to /);
});

const pair = (a, b) => [jet(a), jet(b, { hex: 'bbb222', flight: 'TST2' })];

test('aircraft already audible keep their order, but the next ones follow their start times', async (t) => {
  let planes = pair(0, 1);
  const page = await open(t, { saved: saved(), answer: () => sky(planes) });
  const order = () => page.$('upcoming').children.map((r) => r.dataset.hex);
  assert.deepEqual(order(), ['aaa111', 'bbb222']);
  planes = pair(1, 0);
  await page.tick(5);
  assert.deepEqual(order(), ['aaa111', 'bbb222']);
  planes = pair(12, 10);
  await page.tick(5);
  assert.deepEqual(order(), ['bbb222', 'aaa111']);
});

test('an open row outlives its audible window, using only the latest report until dismissed', async (t) => {
  let planes = pair(8, 10);
  const page = await open(t, { saved: saved(), answer: () => sky(planes) });
  const list = page.$('upcoming');
  const row = list.children[0];
  const value = (name) => row.querySelector('.' + name).textContent;
  const facts = () => Object.fromEntries(row.querySelector('.facts').children.map((d) => [d.firstChild.textContent, d.lastChild.textContent]));
  const select = (hex) => page.send('hfs:select', { hex });
  await select(row.dataset.hex);
  assert.match(facts().Audible, / to /);
  planes[0] = jet(8, { track: 180, alt_baro: 7500 });
  await page.tick(5);
  assert.equal(list.children[0], row);
  assert.equal(row.firstElementChild.getAttribute('aria-expanded'), 'true');
  assert.equal(value('sure'), 'Not expected to be heard');
  assert.deepEqual(['when', 'lasts', 'loud'].map(value), ['—', '', '']);
  assert.equal(row.querySelector('.level').hidden, true);
  assert.equal(facts().Altitude, '7,500 ft');
  assert.equal(facts().Audible, '—');
  assert.equal(facts()['Est. peak'], '—');
  assert.equal(facts()['At peak'], undefined);
  assert.deepEqual(latest(page, 'update').windows.map((w) => w.hex), ['bbb222']);
  planes = [];
  await page.tick(5);
  assert.equal(list.children[0], row);
  assert.equal(value('flight'), 'TST1');
  assert.equal(value('sure'), 'No current prediction');
  assert.equal(facts().Altitude, undefined);
  assert.equal(facts()['From set'], undefined);
  planes = pair(8, 10);
  await page.tick(5);
  assert.equal(list.children[0], row);
  assert.match(facts().Audible, / to /);
  assert.equal(row.querySelector('.level').hidden, false);
  planes[0] = jet(8, { track: 180, alt_baro: 7500 });
  await page.tick(5);
  await select(null);
  assert.deepEqual(list.children.map((li) => li.dataset.hex), ['bbb222']);
});

test('an ended pass stays open through a feed outage, with no quiet claim, and can still be closed', async (t) => {
  const page = await once(t, [jet(-4)]);
  const list = page.$('upcoming');
  const row = list.children[0];
  await page.send('hfs:select', { hex: row.dataset.hex });
  await page.advance(Math.ceil(latest(page, 'status').until) - page.now());
  assert.equal(list.children[0], row);
  assert.equal(page.$('none').hidden, true);
  assert.equal(page.said().state, 'hold', 'still checking the end');
  await page.tick(21);
  assert.equal(page.said().word, 'No data');
  assert.equal(row.querySelector('.sure').textContent, '—');
  await page.send('hfs:select', { hex: null });
  assert.equal(list.children.length, 0);
});

test('a brief gap in a pass clears the time but leaves the following row in place', async (t) => {
  const page = await once(t, pair(0, 10), { every: 60 });
  const list = page.$('upcoming');
  const [first, next] = list.children;
  first.getBoundingClientRect = () => ({ height: 117 });
  const windows = latest(page, 'update').windows;
  const pass = windows.shift();
  const redraw = () => page.send('hfs:audibility', null);
  await redraw();
  assert.equal(list.children[0], first);
  assert.equal(list.children[1], next);
  assert.equal(first.querySelector('.when').textContent, '—');
  assert.equal(first.querySelector('.lasts').textContent, '');
  assert.equal(first.querySelector('.level').hidden, true);
  assert.equal(first.style.minHeight, '117px');
  assert.equal(windows.length, 1);
  await page.advance(500);
  windows.unshift(pass);
  await redraw();
  assert.equal(list.children[0], first);
  assert.equal(first.querySelector('.when').textContent, 'Now');
  assert.equal(first.querySelector('.level').hidden, false);
  assert.equal(first.style.minHeight, '');
  windows.shift();
  await redraw();
  await page.tick(1);
  assert.equal(list.children[1], next);
  await page.tick(2);
  assert.equal(first.querySelector('.sure').textContent, 'Checking flight data');
  await page.tick(17);
  assert.equal(list.children.length, 1);
  assert.equal(list.children[0], next);
});

test('while reading one aircraft the others keep their order and new ones join at the end', async (t) => {
  let planes = pair(8, 10);
  const page = await open(t, { saved: saved(), answer: () => sky(planes) });
  const order = () => page.$('upcoming').children.map((li) => li.dataset.hex);
  await page.send('hfs:select', { hex: 'aaa111' });
  planes = [...pair(12, 8), jet(2, { hex: 'ccc333' })];
  await page.tick(5);
  assert.deepEqual(order(), ['aaa111', 'bbb222', 'ccc333']);
  await page.send('hfs:select', { hex: null });
  assert.deepEqual(order(), ['ccc333', 'bbb222', 'aaa111']);
});

for (const openRow of [true, false]) {
  test(`the ${openRow ? 'open' : 'focused'} aircraft stays in view when its prediction becomes first`, async (t) => {
    let planes = pair(8, 10);
    const page = await open(t, { saved: saved(), answer: () => sky(planes) });
    const box = page.$('.traffic');
    const list = page.$('upcoming');
    const row = list.children[1];
    if (openRow) await page.send('hfs:select', { hex: row.dataset.hex });
    else page.doc.activeElement.closest = () => row;
    Object.assign(box, { scrollHeight: 650, clientHeight: 320, scrollTop: 95 });
    box.getBoundingClientRect = () => ({ top: 0, bottom: 320 });
    row.getBoundingClientRect = () => ({ top: 40 + list.children.indexOf(row) * 95 - box.scrollTop, bottom: 135 });
    planes = pair(10, 8);
    await page.tick(5);
    assert.equal(list.children[openRow ? 1 : 0], row);
    assert.equal(row.getBoundingClientRect().top, 40);
  });
}

test('on a phone the page keeps the open aircraft in place when a row above goes away', async (t) => {
  const page = await once(t, pair(8, 10));
  t.mock.method(globalThis, 'matchMedia', () => ({ matches: false }));
  const root = page.doc.scrollingElement;
  const list = page.$('upcoming');
  const row = list.children[1];
  await page.send('hfs:select', { hex: row.dataset.hex });
  Object.assign(root, { scrollTop: 910, clientHeight: 740 });
  page.$('listen').getBoundingClientRect = () => ({ top: 890 });
  page.$('.traffic').getBoundingClientRect = () => ({ top: -10, bottom: 880 });
  row.getBoundingClientRect = () => ({ top: 900 + list.children.indexOf(row) * 95 - root.scrollTop, bottom: 700 });
  latest(page, 'update').windows.shift();
  await page.tick(1);
  assert.equal(list.children[1], row);
  assert.equal(row.getBoundingClientRect().top, 85);
  await page.tick(2);
  assert.equal(list.children[0], row);
  assert.equal(row.getBoundingClientRect().top, 85);
});

test('the timeline stays put below a changing list unless the page is scrolling', async (t) => {
  let planes = [jet(8)];
  const page = await open(t, { saved: saved(), answer: () => sky(planes) });
  const root = page.doc.scrollingElement;
  Object.assign(root, { scrollTop: 900, clientHeight: 844 });
  const top = () => 883 + 117 * page.$('upcoming').children.length - root.scrollTop;
  page.$('listen').getBoundingClientRect = () => ({ top: top() });
  planes = pair(8, 10);
  await page.tick(5);
  assert.equal(top(), 100);
  const update = page.events.findLast(([name]) => name === 'update')[1];
  page.win.dispatchEvent(new Event('scroll'));
  update.windows.pop();
  await page.send('hfs:audibility', null);
  assert.equal(root.scrollTop, 1017, 'leave the scroll alone');
});

// Keep one prediction on the page. Later requests have no answer yet.
function once(t, planes, more) {
  let first = true;
  return open(t, { saved: saved(), answer: () => {
    if (!first) return new Promise(() => {});
    first = false;
    return sky(planes, more);
  } });
}

const latest = (page, name) => page.events.findLast(([kind]) => kind === name)[1];

function checkState(page, state, word) {
  sameReadout(page);
  assert.equal(page.said().state, state);
  assert.equal(page.said().word, word);
  assert.equal(page.$('bar').className, state);
  assert.equal(page.$('bar').querySelector('.word').textContent, word);
  assert.ok(page.said().title.startsWith(word));
  assert.equal(latest(page, 'status').state, state);
}

test('Heads up starts the first millisecond the next flight is less than a minute away', async (t) => {
  const page = await once(t, [jet(10)]);
  const at = Math.floor(latest(page, 'status').until - 60_000) + 1;
  await page.advance(at - page.now() - 1);
  checkState(page, 'clear', 'Clear');
  await page.advance(1);
  checkState(page, 'soon', 'Heads up');
});

test('a 59 → 62 → 60 second correction keeps Heads up only for the same approaching aircraft', async (t) => {
  const page = await once(t, [jet(10)]);
  const w = latest(page, 'update').windows[0];
  const predict = async (seconds, hex = 'aaa111') => {
    Object.assign(w, { hex, start: page.now() + seconds * 1000 });
    await page.send('hfs:audibility', null);
  };
  for (const seconds of [59, 62, 60]) {
    await predict(seconds);
    checkState(page, 'soon', 'Heads up');
    assert.equal(latest(page, 'status').until, w.start);
  }
  await predict(66);
  checkState(page, 'clear', 'Clear');
  await predict(59);
  await predict(62, 'bbb222');
  checkState(page, 'clear', 'Clear');
  await predict(0);
  checkState(page, 'hold', 'Hold');
});

test('a corrected arrival cannot keep Heads up through stale flight data', async (t) => {
  let calls = 0;
  const page = await open(t, { saved: saved(), answer() {
    if (++calls === 1) return sky([jet(8)], { age: 19 });
    return sky([jet(10)]);
  } });
  checkState(page, 'soon', 'Heads up');
  page.doc.addEventListener('hfs:update', ({ detail }) => { detail.windows[0].start = page.now() + 62_000; });
  await page.tick(2);
  checkState(page, '', 'No data');
  await page.tick(3);
  checkState(page, 'clear', 'Clear');
});

test('only a displayed Heads up gets a warning in the log, including a return after ten seconds of Clear', async (t) => {
  const page = await once(t, [jet(10)], { every: 60 });
  const log = () => page.$('log').children.filter((li) => li.dataset.kind === 'soon' || /Heads up/.test(li.firstChild.textContent));
  const at = Math.floor(latest(page, 'status').until - 60_000) + 1;
  await page.advance(at - page.now() - 1);
  assert.equal(log().length, 0);
  await page.advance(1);
  assert.equal(log().length, 1);
  assert.equal(log()[0].dataset.kind, 'soon');
  assert.match(log()[0].firstChild.textContent, /^Heads up: TST1/);
  assert.equal(log()[0].lastChild.textContent, new Date(at).toLocaleTimeString('en-GB'));
  await page.tick(1);
  assert.equal(log().length, 1);
  const w = latest(page, 'update').windows[0];
  w.start += 15_000;
  await page.tick(1);
  checkState(page, 'clear', 'Clear');
  await page.tick(9);
  w.start -= 15_000;
  await page.tick(1);
  checkState(page, 'soon', 'Heads up');
  assert.equal(log().length, 2);
});

test('repeated corrections neither fill the log nor restart the lamps, even for a 39 ms Heads up', async (t) => {
  const page = await open(t, { saved: saved(), answer: () => sky([jet(10)]) });
  const lamps = ['status', 'bar'].map((id) => t.mock.method(page.$(id).querySelector('.lamp'), 'animate'));
  t.mock.method(globalThis, 'matchMedia', () => ({ matches: false }));
  const entries = () => page.$('log').children.filter((li) => li.dataset.kind === 'soon');
  latest(page, 'update').windows[0].start = page.now() + 58_960;
  await page.send('hfs:audibility', null);
  checkState(page, 'soon', 'Heads up');
  page.doc.addEventListener('hfs:update', ({ detail }) => { detail.windows[0].start = page.now() + 64_960; });
  await page.tick(10);
  checkState(page, 'clear', 'Clear');
  for (let i = 0; i < 178; i++) {
    await page.advance(4961);
    checkState(page, 'soon', 'Heads up');
    await page.advance(39);
    checkState(page, 'clear', 'Clear');
  }
  assert.equal(entries().length, 1);
  for (const lamp of lamps) assert.equal(lamp.mock.callCount(), 2);
  const w = latest(page, 'update').windows[0];
  Object.assign(w, { hex: 'bbb222', flight: 'TST2', start: page.now() + 59_000 });
  await page.send('hfs:audibility', null);
  assert.equal(entries().length, 2);
  assert.match(entries()[0].firstChild.textContent, /TST2/);
  w.start = page.now();
  await page.send('hfs:audibility', null);
  checkState(page, 'hold', 'Hold');
  for (const lamp of lamps) assert.equal(lamp.mock.callCount(), 4);
});

test('a returning approach with a new aircraft gets a log entry and lamp pulse for the group', async (t) => {
  const page = await open(t, { saved: saved(), answer: () => sky(pair(14, 15)) });
  const lamps = ['status', 'bar'].map((id) => t.mock.method(page.$(id).querySelector('.lamp'), 'animate'));
  t.mock.method(globalThis, 'matchMedia', () => ({ matches: false }));
  const entries = () => page.$('log').children.filter((li) => li.dataset.kind === 'soon');
  const predict = (windows, seconds) => {
    windows.length = seconds.length;
    windows.forEach((w, i) => Object.assign(w, { start: page.now() + seconds[i] * 1000, end: page.now() + 100_000 }));
  };
  predict(latest(page, 'update').windows, [57]);
  await page.send('hfs:audibility', null);
  assert.equal(entries().length, 1);
  const polls = [[77], [57, 59], [77], [57, 59]];
  page.doc.addEventListener('hfs:update', ({ detail }) => predict(detail.windows, polls.shift()));
  await page.tick(5);
  checkState(page, 'clear', 'Clear');
  await page.tick(5);
  checkState(page, 'soon', 'Heads up');
  assert.equal(entries().length, 2);
  assert.match(entries()[0].firstChild.textContent, /TST1 \+ TST2/);
  for (const lamp of lamps) assert.equal(lamp.mock.callCount(), 3);
  await page.tick(10);
  assert.equal(entries().length, 2, 'the same group coming back is a repeat');
});

test('overlapping passes keep one name as their order and end change, even when one drops out briefly', async (t) => {
  let planes = pair(4, 3);
  const page = await open(t, { saved: saved(), answer: () => sky(planes) });
  const group = /^2 aircraft · TST1 \+ TST2/;
  checkState(page, 'soon', 'Heads up');
  assert.match(page.said().then, group);
  for (planes of [pair(0, 1), pair(0.5, 0), pair(-1, -7), pair(-2, -1)]) {
    await page.tick(5);
    checkState(page, 'hold', 'Hold');
    assert.match(page.said().then, group);
    assert.equal(latest(page, 'status').until, Math.max(...latest(page, 'update').windows.map((w) => w.end)));
  }
});

const match = (page, hex, how = 'envelope', demo = false) => page.send('hfs:heard', {
  demo, stale: false, status: { at: page.now(), ready: true, signal: true, noise: false, heard: [{ hex, how }] },
});

function sharing(page) {
  const events = [];
  const share = createShare({ post: async (text) => events.push(...JSON.parse(text).events) });
  for (const name of ['update', 'status']) {
    share[name](latest(page, name));
    page.doc.addEventListener('hfs:' + name, (e) => share[name](e.detail));
  }
  return { share, events };
}

for (const demo of [false, true]) {
  test(`shared status excludes ${demo ? 'demo' : 'pre-consent'} matches, including when sharing restarts during a check`, async (t) => {
    let km = 0;
    const page = await open(t, { saved: saved(), answer: () => sky([jet(km)]) });
    const { share, events } = sharing(page);
    share.start();
    const since = page.now();
    await page.tick(10);
    km = -7;
    await page.advance(19_999);
    checkState(page, 'clear', 'Clear');
    await share.flush();
    events.length = 0;
    await match(page, 'aaa111', 'envelope', demo);
    checkState(page, 'hold', 'Hold');
    await share.flush();
    assert.deepEqual(events, [], 'the match still draws on sound before consent');
    await page.advance(1);
    await match(page, 'aaa111', 'envelope', demo);
    await share.flush();
    assert.deepEqual(events.filter((e) => e.k === 'status'), [], 'elapsed time cannot qualify the panel’s match');
    const reading = { demo, rate: 16000, columns: [], observations: [], status: {
      at: page.now(), ready: true, signal: true, expected: [], heard: [{ hex: 'aaa111', how: 'envelope' }],
    } };
    share.heard(reading);
    share.heard({ ...reading, since: since - 1 });
    await share.flush();
    assert.deepEqual(events.filter((e) => e.k === 'status'), [], 'missing or old session');
    share.heard({ ...reading, since });
    await share.flush();
    assert.deepEqual(events.filter((e) => e.k === 'status'), demo ? [] : [{ k: 'status', at: since + 30_000, state: 'hold', until: since + 35_000, checking: true }]);
    share.stop();
    events.length = 0;
    await page.advance(500);
    share.start();
    checkState(page, 'hold', 'Hold');
    await page.advance(1501);
    checkState(page, 'clear', 'Clear');
    await share.flush();
    assert.deepEqual(events.filter((e) => e.k === 'status'), [{ k: 'status', at: since + 30_500, state: 'clear', until: null }]);
  });
}

test('a shared match expires on its own clock even when the panel never matched', async (t) => {
  let km = 0;
  const page = await open(t, { saved: saved(), answer: () => sky([jet(km)]) });
  const { share, events } = sharing(page);
  const since = page.now();
  share.start();
  await page.tick(10);
  km = -7;
  await page.tick(20);
  await share.flush();
  events.length = 0;
  share.heard({ since, rate: 16000, columns: [], observations: [], status: {
    at: page.now(), ready: true, signal: true, expected: [], heard: [{ hex: 'aaa111', how: 'doppler' }],
  } });
  checkState(page, 'clear', 'Clear');
  await page.advance(2001);
  await share.flush();
  assert.deepEqual(events.filter((e) => e.k === 'status'), [
    { k: 'status', at: since + 30_000, state: 'hold', until: since + 35_000, checking: true },
    { k: 'status', at: since + 32_001, state: 'clear', until: null },
  ]);
});

test('a private match cannot mark its own end when the mic place changes', async (t) => {
  let km = -4.8;
  const page = await open(t, { saved: saved(), answer: () => sky([jet(km)]) });
  const { share, events } = sharing(page);
  km = -7;
  await page.tick(8);
  share.start();
  await match(page, 'aaa111');
  checkState(page, 'hold', 'Hold');
  await page.change('env', 'indoors');
  checkState(page, 'clear', 'Clear');
  await share.flush();
  assert.deepEqual(events.filter((e) => e.k === 'status').map((e) => e.state), ['clear']);
});

test('sharing follows a changing forecast underneath a private match', async (t) => {
  let rows = [jet(-4.8)];
  const page = await open(t, { saved: saved(), answer: () => sky(rows) });
  const { share, events } = sharing(page);
  rows = [jet(-7)];
  await page.advance(9500);
  const since = page.now();
  share.start();
  await match(page, 'aaa111');
  rows = pair(-7, 8);
  await page.advance(500);
  checkState(page, 'hold', 'Hold');
  const next = latest(page, 'update').windows[0];
  await page.advance(1501);
  checkState(page, 'soon', 'Heads up');
  await share.flush();
  assert.deepEqual(events.filter((e) => e.k === 'status'), [
    { k: 'status', at: since, state: 'clear', until: null },
    { k: 'status', at: since + 500, state: 'soon', until: Math.round(next.start) },
  ]);
});

test('two matches leave room for the complete runway warning in the slim bar', async (t) => {
  const { runways, ...site } = saved().site;
  const rows = [jet(14, { flight: 'WJA1234' }), jet(15, { hex: 'bbb222', flight: 'WWA2234' })];
  const page = await open(t, { saved: { ...saved(), site }, answer: (url) => url.includes('geocode') ? Response.json(site) : sky(rows) });
  const heard = rows.map(({ hex }) => ({ hex, how: 'doppler' }));
  await page.send('hfs:heard', { status: { at: page.now(), ready: true, signal: true, heard } });
  checkState(page, 'clear', 'Clear');
  assert.ok(page.$('bar').attributes.has('data-runways-unknown'));
  assert.equal(page.said().note, 'Mic hears WJA1234 +1\nTakeoffs not predicted');
  assert.equal(page.said().what, 'Mic hears WJA1234 +1 · Takeoffs not predicted');
  assert.equal(page.said().title, 'Clear · ' + page.said().what);
});

for (const demo of [false, true]) {
  test(`a fresh ${demo ? 'demo' : 'mic'} match qualifies Clear after the fixed cap, through its last fresh millisecond`, async (t) => {
    let km = -4.8;
    const page = await open(t, { saved: saved(), answer: () => sky([jet(km)]) });
    const cap = Math.ceil(latest(page, 'status').until) + 20_000;
    km = -7;
    await page.advance(cap - page.now() - 1);
    await match(page, 'aaa111', 'envelope', demo);
    checkState(page, 'hold', 'Hold');
    await page.advance(1);
    const note = demo ? 'Demo hears TST1' : 'Mic hears TST1';
    function qualified() {
      checkState(page, 'clear', 'Clear');
      const { what, note: bar, title } = page.said();
      assert.deepEqual([what, bar, title], [note, note, `Clear · ${note}`]);
    }
    qualified();
    assert.ok(page.$('log').firstChild.firstChild.textContent.includes(note));
    for (let i = 0; i < 10; i++) {
      await page.tick(1);
      await match(page, 'aaa111', 'envelope', demo);
      qualified();
    }
    await page.tick(2);
    qualified();
    await page.advance(1);
    assert.equal(page.said().note, '');
    assert.doesNotMatch(page.said().title, /hears/);
    await match(page, 'aaa111', 'doppler', demo);
    qualified();
    await match(page, null, 'level', demo);
    assert.equal(page.said().note, '');
  });
}

test('a named match preserves the takeoff warning on every Clear and disappears on reset', async (t) => {
  const { runways, ...site } = saved().site;
  const page = await open(t, { saved: { ...saved(), site }, answer: (url) => url.includes('geocode') ? Response.json(site) : sky([jet(14)]) });
  await match(page, 'aaa111');
  const note = 'Mic hears TST1 · Takeoffs not predicted';
  assert.deepEqual([page.said().what, page.said().note, page.said().title], [note, 'Mic hears TST1\nTakeoffs not predicted', `Clear · ${note}`]);
  await page.send('hfs:audibility', { at: page.now(), hexes: [], reset: true });
  assert.equal(page.said().what, 'Takeoffs not predicted');
  assert.equal(page.said().note, 'Takeoffs not predicted');
  assert.ok(page.said().count);
});

test('an active helicopter cannot shorten the flight check countdown from the other quiet rules', async (t) => {
  const page = await once(t, [jet(1, { t: 'R44', category: 'A7', gs: 0, alt_baro: 1000 })], { every: 60 });
  const [w] = latest(page, 'update').windows;
  w.end = page.now() + 16_000;
  await page.advance(250);
  const at = page.now();
  await page.send('hfs:audibility', { at, hexes: [], both: [w.hex], plain: [w.hex] });
  checkState(page, 'hold', 'Hold');
  assert.equal(page.said().what, 'Checking flight data');
  assert.equal(page.said().count, '0:20');
  assert.equal(latest(page, 'status').until, at + 20_000);
  // Once the quiet evidence expires all three rules predict the helicopter again.
  await page.advance(2001);
  assert.equal(latest(page, 'status').until, w.end);
  assert.equal(page.said().what, 'until it is quiet');
});

test('a late or returning match restores Hold immediately, only until the original deadline', async (t) => {
  let km = -4.8;
  const page = await open(t, { saved: saved(), answer: () => sky([jet(km)]) });
  const end = Math.ceil(latest(page, 'status').until);
  km = -7;
  await page.tick(8);
  checkState(page, 'clear', 'Clear');
  for (const at of [end + 5000, end + 19_999]) {
    await page.advance(at - page.now());
    await match(page, 'aaa111');
    checkState(page, 'hold', 'Hold');
    assert.equal(latest(page, 'status').until, end + 20_000);
    if (at === end + 5000) await match(page, null, 'level');
    else await page.advance(1);
    checkState(page, 'clear', 'Clear');
  }
  await match(page, 'aaa111');
  checkState(page, 'clear', 'Clear');
});

for (const reset of ['stop', 'mute', 'again', 'clip', 'set', 'environment']) {
  test(`a listening reset ends a match immediately: ${reset}`, async (t) => {
    let km = -4.8;
    const page = await open(t, { saved: saved(), answer: () => sky([jet(km)]) });
    const core = createCore({
      load: () => null, save() {},
      send: (name, detail) => page.doc.dispatchEvent(new CustomEvent(name, { detail })),
    });
    const feed = latest(page, 'update');
    core.update(feed);
    core.begin(reset === 'stop' ? 'demo' : 'mic', 16000);
    await page.settle();
    km = -7;
    await page.tick(4);
    await match(page, 'aaa111', 'envelope', reset === 'stop');
    await page.tick(1);
    assert.equal(page.said().what, 'Still hearing TST1');
    if (reset === 'clip') core.hear(new Float32Array(4000), page.now(), true);
    else if (reset === 'set') core.update({ ...feed, site: { ...feed.site, lat: 35 } });
    else if (reset === 'environment') core.update({ ...feed, env: 'indoors' });
    else if (reset === 'mute') core.mute(true);
    else core[reset]();
    checkState(page, 'clear', 'Clear');
  });
}

for (const demo of [true, false]) {
  test(`a fading ${demo ? 'demo' : 'microphone'} match from the shorter pass keeps the check after flight confirmation`, async (t) => {
    let planes = pair(-4.8, -5);
    const page = await open(t, { saved: saved(), answer: () => sky(planes) });
    const end = Math.ceil(latest(page, 'status').until);
    planes = pair(-7, -7);
    await page.advance(end - page.now());
    assert.equal(page.said().what, 'Checking flight data');
    for (let i = 0; i < 8; i++) {
      await match(page, 'bbb222', demo ? 'envelope' : 'doppler', demo);
      await page.tick(1);
      checkState(page, 'hold', 'Hold');
      assert.equal(latest(page, 'status').checking, true);
    }
    assert.equal(page.said().what, 'Still hearing TST2');
    await match(page, null, 'level');
    checkState(page, 'clear', 'Clear');
  });
}

for (const kind of ['unrelated', 'steady', 'stalled', 'continuous']) {
  test(`a finished hold has a bounded check with ${kind} sound`, async (t) => {
    let km = -4.8;
    const page = await open(t, { saved: saved(), answer: () => sky([jet(km)]) });
    const end = Math.ceil(latest(page, 'status').until);
    assert.ok(end > page.now() && end - page.now() < 5000);
    km = -7;
    await page.advance(end - page.now());
    for (let i = 0; i < 20; i++) {
      if (kind === 'steady') await match(page, null, 'level');
      else if (kind !== 'stalled' || !i) await match(page, kind === 'unrelated' ? 'bbb222' : 'aaa111');
      await page.tick(1);
      if (kind === 'continuous' && i < 19) checkState(page, 'hold', 'Hold');
      else if (i >= 5) checkState(page, 'clear', 'Clear');
    }
  });
}

test('Hold and Now start together at the predicted arrival, even in a hidden tab', async (t) => {
  const page = await once(t, [jet(3)]);
  const when = () => page.$('upcoming').children[0].querySelector('.when').textContent;
  const start = Math.ceil(latest(page, 'status').until);
  await page.show(false);
  await page.advance(start - page.now() - 1);
  checkState(page, 'soon', 'Heads up');
  assert.notEqual(when(), 'Now');
  await page.advance(1);
  checkState(page, 'hold', 'Hold');
  assert.equal(when(), 'Now');
});

for (const fresh of [false, true]) {
  test(`a Hold across a brief outage waits for a report past its end, returning ${fresh ? 'after' : 'before'} that end`, async (t) => {
    let polls = 0;
    const page = await open(t, { saved: saved(), answer() {
      if (++polls === 1) return sky([jet(-2.6)]);
      if (polls < 5) return new Promise(() => {});
      return new Promise((done) => setTimeout(() => done(sky([jet(-7)], { took: fresh ? 2 : 0 })), fresh ? 2000 : 675));
    } });
    checkState(page, 'hold', 'Hold');
    await page.advance(20_001);
    checkState(page, '', 'No data');
    await page.advance(fresh ? 1999 : 674);
    if (!fresh) {
      assert.equal(page.said().what, 'Checking flight data');
      await page.advance(4999);
      checkState(page, 'hold', 'Hold');
      await page.advance(1);
    }
    checkState(page, 'clear', 'Clear');
  });
}

test('the hold goes into checking at its end and stays until confirmation runs out', async (t) => {
  const page = await once(t, [jet(-4)], { every: 60 });
  const end = Math.ceil(latest(page, 'status').until);
  await page.advance(end - page.now() - 1);
  checkState(page, 'hold', 'Hold');
  assert.equal(page.said().what, 'until it is quiet');
  await page.advance(1);
  checkState(page, 'hold', 'Hold');
  assert.equal(page.said().what, 'Checking flight data');
  assert.equal(page.$('upcoming').children[0].querySelector('.when').textContent, '—');
  assert.equal(page.$('none').hidden, true);
  await page.advance(3000);
  assert.equal(page.$('upcoming').children[0].querySelector('.sure').textContent, 'Checking flight data');
  await page.advance(16_999);
  checkState(page, 'hold', 'Hold');
  await page.advance(1);
  checkState(page, 'clear', 'Clear');
  assert.equal(page.$('upcoming').children.length, 0);
  assert.equal(page.$('none').hidden, false);
});

for (const every of [10, 30, 60]) {
  test(`No data as soon as an answer kept for ${every} s is too old`, async (t) => {
    const page = await once(t, [], { every, age: every === 10 ? 0 : 1.4567 });
    const { dataAt, staleMs } = latest(page, 'update');
    await page.advance(Math.floor(dataAt + staleMs) - page.now());
    checkState(page, 'clear', 'Clear');
    await page.advance(1);
    checkState(page, '', 'No data');
  });
}

test('selecting an aircraft after a clock setback cannot bring back an old Clear between ticks', async (t) => {
  const page = await once(t, []);
  await page.advance(22_100);
  checkState(page, '', 'No data');
  const asked = page.asked.length;
  page.setClock(-11_000);
  await page.send('hfs:select', { hex: 'aaa111' });
  checkState(page, '', 'Waiting');
  assert.equal(latest(page, 'update').dataAt, 0);
  assert.equal(page.asked.length, asked);
  await page.advance(900);
  assert.equal(page.asked.length, asked + 1);
});

test('small clock corrections, however many, cannot bring back a Clear', async (t) => {
  const page = await once(t, []);
  const { dataAt, staleMs } = latest(page, 'update');
  await page.advance(Math.floor(dataAt + staleMs) + 1 - page.now());
  checkState(page, '', 'No data');
  for (let i = 0; i < 6; i++) {
    page.setClock(-900);
    await page.send('hfs:select', { hex: 'aaa111' });
    checkState(page, '', 'No data');
    await page.advance(1000);
    checkState(page, '', 'No data');
  }
});

test('a small clock correction after a sleep cannot bring back a Clear', async (t) => {
  const page = await once(t, []);
  await page.advance(10_001);
  page.setClock(10_000);
  await page.send('hfs:select', { hex: 'aaa111' });
  checkState(page, '', 'No data');
  page.setClock(-600);
  await page.send('hfs:select', { hex: 'aaa111' });
  checkState(page, '', 'No data');
});

test('neither a clap nor a stalled microphone ends a hold sooner than the quiet it interrupted would have', async (t) => {
  // A helicopter flies away. It is not heard from `quiet` seconds in by the plain rule, and from `later` by both.
  // Nothing comes from the microphone in the seconds `stalled`. Returns when the hold ends.
  const over = async (name, quiet, later, stalled = []) => {
    let s = 0;
    await t.test(name, async (t) => {
      const page = await open(t, {
        saved: saved(),
        answer: () => sky([jet(-2.05 - 0.041 * s, { t: 'R44', category: 'A7', alt_baro: 1000, gs: 80 })]),
      });
      while (page.said().word === 'Hold') {
        s++;
        await page.advance(1000);
        const list = (from) => (s >= from ? ['aaa111'] : []);
        if (!stalled.includes(s)) await page.send('hfs:audibility', { at: page.now(), hexes: list(later), plain: list(quiet) });
      }
    });
    return s;
  };
  const end = await over('no microphone', Infinity, Infinity);
  const quiet = await over('quiet', end - 6, end - 6);
  assert.ok(end > 10 && quiet > end, `${end} ${quiet}`);
  assert.equal(await over('quiet, and a clap', end - 6, Infinity), quiet);
  assert.equal(await over('quiet, and a stall', end - 6, end - 6, [end - 4, end - 3, end - 2]), quiet);
});

test('a small clock correction after a sleep cannot keep a Clear past its time', async (t) => {
  const page = await once(t, []);
  await page.advance(9000);
  page.setClock(10_000);
  await page.send('hfs:select', { hex: 'aaa111' });
  await page.advance(900);
  page.setClock(-600);
  await page.advance(200);
  checkState(page, '', 'No data');
});

test('a redraw between two small clock changes cannot keep stale data clear', async (t) => {
  const page = await once(t, []);
  await page.advance(19_100);
  page.setClock(-600);
  await page.send('hfs:audibility', { at: page.now(), hexes: [] });
  page.setClock(-600);
  await page.advance(1000);
  checkState(page, '', 'Waiting');
  assert.equal(latest(page, 'update').dataAt, 0);
});

test('a clock reset on a five-second poll asks for flight data only once', async (t) => {
  const page = await open(t, { saved: saved(), answer: () => sky() });
  await page.advance(4900);
  page.setClock(-11_000);
  await page.advance(100);
  assert.equal(page.asked.length, 2);
  checkState(page, 'clear', 'Clear');
  await page.tick(5);
  assert.equal(page.asked.length, 3);
});

test('a clock change on return asks once, on the tick that starts a fresh sky', async (t) => {
  const page = await open(t, { saved: saved(), answer: () => sky() });
  await page.show(false);
  await page.advance(700);
  page.setClock(-11_000);
  await page.show(true);
  checkState(page, '', 'Waiting');
  await page.advance(300);
  checkState(page, 'clear', 'Clear');
  assert.equal(page.asked.length, 2);
});

test('a clock set back while hidden cannot revive a Clear on return', async (t) => {
  const page = await once(t, [jet(10)]);
  await page.show(false);
  await page.advance(700);
  page.setClock(-60_000);
  await page.show(true);
  checkState(page, '', 'Waiting');
  await page.advance(50);
  assert.equal(latest(page, 'update').dataAt, 0);
});

test('a warning due while asleep gives way to No data on waking', async (t) => {
  const page = await once(t, [jet(10)]);
  await page.advance(700);
  page.setClock(90_000);
  await page.advance(50);
  checkState(page, '', 'No data');
});

for (const km of [3, -4]) {
  test(`the ${km > 0 ? 'Heads up' : 'Hold'} countdown changes on whole seconds from its target, even across other redraws`, async (t) => {
    const page = await once(t, [jet(km)]);
    const { until } = latest(page, 'status');
    const end = Math.ceil(until);
    const row = page.$('upcoming').children[0];
    const check = (s) => {
      const count = `0:${String(s).padStart(2, '0')}`;
      const { word, title, bar } = page.said();
      assert.deepEqual([page.said().count, bar, title], [count, count, `${word} ${count}`]);
      assert.equal(km > 0 ? row.querySelector('.when').textContent : row.querySelector('.lasts').textContent, km > 0 ? count : count + ' left');
    };
    for (let s = Math.ceil((end - page.now()) / 1000); s > 0; s--) {
      check(s);
      await page.advance(end - (s - 1) * 1000 - page.now() - 1);
      await page.send('hfs:audibility', null);
      check(s);
      await page.advance(1);
    }
    assert.equal(page.said().what, km > 0 ? 'until it is quiet' : 'Checking flight data');
  });
}

test('a later prediction changes the countdown immediately and replaces the old deadline', async (t) => {
  let km = 3;
  const page = await open(t, { saved: saved(), answer: () => sky([jet(km)]) });
  const old = Math.ceil(latest(page, 'status').until);
  km = 4;
  await page.advance(4999);
  assert.equal(page.said().count, '0:02');
  await page.advance(1);
  assert.equal(page.said().count, '0:14');
  await page.advance(old - page.now());
  assert.equal(page.said().word, 'Heads up');
  assert.equal(page.said().count, '0:12');
});

// A public server's answers: one kept for 10 s, and its age and what is left of it as each request comes.
const cached = (rows, every = 10) => {
  let hit = null;
  return () => {
    const now = Date.now();
    if (!hit || now - hit.at >= every * 1000) hit = { at: now, ac: rows(now) };
    return sky(hit.ac, { every, age: (now - hit.at) / 1000 + 1, left: every - (now - hit.at) / 1000, weather: { at: now } });
  };
};
// A jet that flies over the set at 250 kt, reported where it is.
const over = (km, from = Date.now()) => (now) => [jet(km - 0.1286 * ((now - from) / 1000))];

test('a hold that has ended is kept up until flight data newer than its end, not only another poll', async (t) => {
  const start = Date.parse('2026-12-25T12:00:00Z');
  const page = await open(t, { saved: saved(), answer: cached(over(8, start)) });
  let last = page.said();
  let due = 0;
  let clearAt = 0;
  for (let s = 0; s < 240 && !clearAt; s++) {
    await page.tick(1);
    const said = page.said();
    if (last.state === 'hold' && said.what === 'Checking flight data' && !due) due = page.now();
    if (due && said.state !== 'hold') clearAt = page.now();
    last = said;
  }
  assert.ok(due && clearAt, 'it held, checked, and ended');
  assert.equal(last.state, 'clear');
  const update = page.events.findLast(([name, d]) => name === 'update' && d.at <= clearAt)[1];
  assert.ok(update.dataAt >= due - 1000, `cleared on data ${(due - update.dataAt) / 1000} s older than the end of the hold`);
  assert.ok(clearAt - due <= 17_000, `${(clearAt - due) / 1000} s`);
});

test('a changed mic place, level or learned level is worked out at once, with the provider failing', async (t) => {
  // An airliner overhead 6 km up: nothing on a soundstage or for a noisy set, and heard outdoors on a quiet one.
  let up = true;
  const high = jet(0, { alt_baro: 20_000, gs: 300 });
  const page = await open(t, { saved: { ...saved(), env: 'stage', floor: '40' }, answer: () => (up ? sky([high]) : new Response('', { status: 503, headers: { 'retry-after': '60' } })) });
  assert.equal(page.said().state, 'clear');
  up = false;
  await page.tick(6);
  const asked = page.asked.length;
  assert.equal(page.said().state, 'clear', 'paused, on data 6 s old');
  const dataAt = page.events.findLast(([name]) => name === 'update')[1].dataAt;

  page.events.length = 0;
  await page.change('env', 'outdoors'); // the level goes to that place's own, 45
  await page.change('floor', '20');
  assert.equal(page.said().state, 'hold');
  const updates = page.events.filter(([name]) => name === 'update').map(([, d]) => d);
  assert.deepEqual([updates.at(-1).env, updates.at(-1).floor, updates.at(-1).weather], ['outdoors', 20, null]);
  assert.ok(updates.every((d) => d.dataAt === dataAt), 'and the data is no newer for it');
  assert.ok(!page.events.some(([name, d]) => name === 'status' && d.state === 'clear' ), 'never clear in between');
  assert.equal(page.asked.length, asked, 'without asking a paused provider');

  // The microphone learns that nothing under 65 dBA is noticed here, then less.
  await page.send('hfs:tune', { floor: 65, trim: {} });
  await page.tick(9);
  assert.equal(page.said().what, 'Checking flight data');
  await page.send('hfs:tune', { floor: 20, trim: {} });
  assert.equal(page.said().what, 'until it is quiet');

  await page.tick(10);
  assert.equal(page.said().state, '', 'the outage is still an outage');
  await page.change('floor', '65');
  assert.equal(page.said().word, 'No data');
});

test('a new mic place gets the Hold even when its end has not changed', async (t) => {
  const page = await once(t, [jet(-4)]);
  await page.tick(12);
  const hold = latest(page, 'status');
  assert.ok(hold.checking);
  await page.tick(1);
  page.events.length = 0;
  await page.change('env', 'stage');
  assert.equal(latest(page, 'update').env, 'stage');
  assert.deepEqual(page.events.filter(([name]) => name === 'status').map(([, d]) => d), [hold]);
  checkState(page, 'hold', 'Hold');
});

test('a level learned from an update is worked out after the rest of the page has had that update', async (t) => {
  const page = await open(t, { saved: saved(), answer: () => sky([jet(0, { alt_baro: 20_000, gs: 300 })]) });
  const got = [];
  let told = false;
  page.doc.addEventListener('hfs:update', (e) => {
    if (!told) page.doc.dispatchEvent(new CustomEvent('hfs:tune', { detail: { floor: 20, trim: {} } }));
    told = true;
    got.push(e.detail.learned);
  });
  page.events.length = 0;
  await page.tick(5);
  assert.deepEqual(got.slice(0, 2), [null, 20]);
  assert.deepEqual(page.events.filter(([name]) => name === 'status').map(([, d]) => d.state), ['hold'], 'clear for the level before is never sent');
});

test('an answer that spent 21 s on its way is as old as that, not fresh', async (t) => {
  let give;
  const page = await open(t, { saved: saved(), answer: () => (give ? new Response('', { status: 503, headers: { 'retry-after': '60' } }) : new Promise((done) => (give = done))) });
  await page.tick(21);
  give(sky([], { age: 1, took: 0.2 }));
  await page.settle();
  assert.equal(page.said().word, 'No data');
});

test('a clock set back does not make old data look current', async (t) => {
  let up = true;
  const page = await open(t, { saved: saved(), answer: () => (up ? sky([]) : new Response('', { status: 503, headers: { 'retry-after': '60' } })) });
  up = false;
  await page.tick(6);
  assert.equal(page.said().state, 'clear', 'on data 6 s old');
  page.setClock(-600_000);
  await page.tick(1);
  assert.equal(page.said().state, '');
  await page.tick(30);
  assert.equal(page.said().state, '', 'and it stays so for as long as there is no new answer');
  assert.equal(page.events.findLast(([name]) => name === 'update')[1].dataAt, 0, 'on the map and the timeline too');
  up = true;
  await page.tick(65);
  assert.equal(page.said().state, 'clear', 'an answer since then is taken as ever');
});

test('an answer or a failure that comes after a newer answer changes nothing', async (t) => {
  for (const slow of [() => sky([], { source: 'the slow one' }), () => new Response('', { status: 503, headers: { 'retry-after': '60' } })]) {
    await t.test(async (t) => {
      let give;
      let n = 0;
      const page = await open(t, { saved: saved(), answer: () => (++n === 2 ? new Promise((done) => (give = done)) : sky([jet(0)], n > 2 ? { left: 10, weather: { at: Date.now() } } : {})) });
      await page.tick(10); // the second poll, at 5 s, still waits; the third has its answer
      assert.equal(n, 3);
      assert.equal(page.said().state, 'hold');
      page.events.length = 0;
      give(slow());
      await page.settle();
      assert.equal(page.said().state, 'hold');
      assert.match(page.$('feed').textContent, / · 1 aircraft .* from api\.adsb\.lol/);
      assert.deepEqual(page.events, []);
      await page.tick(5);
      assert.equal(n, 3, 'the newer answer is still the one held: nothing to ask');
    });
  }
});

test('changing the set takes the old one\'s Clear down at once, not at the next second', async (t) => {
  const page = await open(t, { saved: saved(), answer: (url) => (url.includes('geocode') ? Response.json({ name: 'Elsewhere', lat: 35, lon: -118, elevM: 0, runways: [] }) : url.includes('lat=35') ? new Promise(() => {}) : sky([])) });
  assert.equal(page.said().state, 'clear');
  page.form.q.value = 'Elsewhere';
  page.form.requestSubmit();
  await page.settle();
  assert.equal(page.$('where').textContent, 'Elsewhere');
  assert.deepEqual([page.said().state, page.said().title, page.said().what], ['', 'Waiting', 'for flight data']);
});

test('a crew link with other settings for the same set is worked out at once, with the provider paused', async (t) => {
  let up = true;
  const page = await open(t, {
    saved: { ...saved(), env: 'stage', floor: '40' },
    answer: (url) => (url.includes('geocode') ? Response.json(saved().site) : up ? sky([jet(0, { alt_baro: 20_000, gs: 300 })]) : new Response('', { status: 503, headers: { 'retry-after': '60' } })),
  });
  up = false;
  await page.tick(6);
  assert.equal(page.said().state, 'clear');
  location.hash = '#set=34.0000,-118.0000&env=outdoors&level=20';
  page.win.dispatchEvent(new Event('hashchange'));
  page.$('crew-confirm').returnValue = 'use';
  page.$('crew-confirm').dispatchEvent(new Event('close'));
  await page.settle();
  assert.equal(page.said().state, 'hold');
});

test('a tab hidden for 30 minutes stops asking and says Paused, and asks at once when shown', async (t) => {
  const page = await open(t, { saved: saved(), answer: () => sky([]) });
  await page.show(false);
  await page.tick(29 * 60);
  assert.equal(page.said().title, 'Clear 8:00+');
  await page.tick(61);
  const asked = page.asked.length;
  assert.deepEqual([page.said().state, page.said().title, page.said().word, page.$('feed').textContent], ['', 'Paused', 'Paused', '']);
  await page.tick(3600);
  assert.equal(page.asked.length, asked);
  assert.equal(page.said().title, 'Paused');
  sameReadout(page);
  assert.ok(page.events.filter(([name]) => name === 'status').at(-1)[1].state === '' && page.events.findLast(([name]) => name === 'update')[1].dataAt === 0, 'on the map and the timeline too');
  page.events.length = 0;
  await page.show(true);
  assert.equal(page.asked.length, asked + 1);
  assert.equal(page.said().state, 'clear');
  assert.deepEqual(page.events.map(([name]) => name), ['update', 'status'], 'nothing is said of before');
  // Hidden for less, it goes on; and each time counts from when it was hidden.
  await page.show(false);
  await page.tick(1000);
  await page.show(true);
  await page.show(false);
  await page.tick(1000);
  assert.equal(page.said().state, 'clear');
});

test('a hidden tab that is listening or sharing is never paused', async (t) => {
  const page = await open(t, { saved: saved(), answer: () => sky([]) });
  await page.show(false);
  for (let min = 0; min < 45; min++) {
    await page.tick(60);
    await page.send('hfs:heard', { demo: false });
  }
  assert.equal(page.said().state, 'clear');
  await page.send('hfs:share', { id: 'abc', token: 'def' });
  await page.tick(45 * 60);
  assert.equal(page.said().state, 'clear');
  await page.send('hfs:share', { id: null, token: null });
  await page.tick(1);
  assert.equal(page.said().word, 'Paused');
});

const RUNWAY = { airport: 'KTST', elevM: 0, ends: [{ id: '09', lat: 34.01, lon: -118.02 }, { id: '27', lat: 34.01, lon: -117.98 }] };

test('a taxi advisory under Clear has no amber warning in the log', async (t) => {
  let planes = [];
  const page = await open(t, { saved: saved({ runways: [RUNWAY] }), answer: () => sky(planes) });
  planes = [jet(0, { lat: 34.011, lon: -118.02, alt_baro: 'ground', gs: 8, track: undefined, true_heading: 180 })];
  await page.tick(5);
  checkState(page, 'clear', 'Clear');
  const [entry] = page.$('log').children;
  assert.equal(entry.dataset.kind, 'advisory');
  assert.match(entry.firstChild.textContent, /taxiing/);
  assert.doesNotMatch(entry.firstChild.textContent, /Heads up/);
  planes.push(jet(14, { hex: 'bbb222' }));
  await page.tick(5);
  assert.match(page.said().bar, /or less$/);
  sameReadout(page);
});

test('while the runways are not known every Clear says so, and they are asked for each minute and taken up in place', async (t) => {
  let runways;
  const parked = jet(0, { hex: 'bbb222', lat: 34.011, lon: -118.02, alt_baro: 'ground', gs: 8, track: undefined, true_heading: 180 });
  const { runways: none, ...site } = saved().site;
  const page = await open(t, { saved: { ...saved(), site }, answer: (url) => (url.includes('geocode') ? Response.json({ ...site, runways }) : sky([parked])) });
  const lookups = () => page.asked.filter((url) => url.includes('geocode'));
  assert.deepEqual(page.said(), { state: 'clear', word: 'Clear', count: '', what: 'Takeoffs not predicted', then: '', bar: '', note: 'Takeoffs not predicted', title: 'Clear · Takeoffs not predicted' });
  assert.equal(page.$('none').textContent, 'None predicted.');
  assert.deepEqual(lookups(), ['api/geocode?q=34,-118']);
  await page.tick(179);
  assert.equal(lookups().length, 3, 'once a minute');
  page.events.length = 0;
  runways = [RUNWAY];
  await page.tick(1);
  assert.equal(lookups().length, 4);
  assert.match(page.said().what, /^until a takeoff at KTST$/);
  assert.match(page.said().then, /^Audible \d+:\d\d into a takeoff\.$/);
  assert.deepEqual(page.events.findLast(([name]) => name === 'update')[1].taxiing, [], 'one on the ground may have landed unseen: as on a first poll');
  assert.ok(page.events.every(([name, d]) => name !== 'status' || d.state), 'and the data on show is not dropped for it');
  assert.deepEqual(JSON.parse(page.store.get('hfs')).site.runways, [RUNWAY]);
  await page.tick(120);
  assert.equal(lookups().length, 4, 'known: not asked for again');
});

test('a countdown to the next aircraft says takeoffs are not predicted too, and a hold is only a hold', async (t) => {
  const { runways, ...site } = saved().site;
  let rows = [jet(14)];
  const page = await open(t, { saved: { ...saved(), site }, answer: (url) => (url.includes('geocode') ? Response.json(site) : sky(rows)) });
  const { count, what, then, bar, note, title } = page.said();
  assert.match(count, /^1:\d\d$/);
  assert.deepEqual([what, bar, note, title], ['Takeoffs not predicted', count, 'Takeoffs not predicted', `Clear ${count} · Takeoffs not predicted`]);
  assert.match(then, /^Next: TST1/);
  rows = [jet(0)];
  await page.tick(5);
  assert.deepEqual([page.said().state, page.said().what, page.said().note], ['hold', 'until it is quiet', '']);
});

test('a saved set with no runways is asked about once more if it was saved when that could mean a failure', async (t) => {
  for (const [v, asks] of [[undefined, 1], [2, 0]]) {
    await t.test(async (t) => {
      const page = await open(t, { saved: { ...saved(), v }, answer: (url) => (url.includes('geocode') ? Response.json(saved().site) : sky([])) });
      await page.tick(61);
      assert.equal(page.asked.filter((url) => url.includes('geocode')).length, asks);
      assert.deepEqual([page.said().count, page.said().what], ['8:00+', 'nothing predicted'], 'none near: nothing is left out');
    });
  }
});

test('an aircraft the feed has lost is still held for after the slider or the mic place went away and back', async (t) => {
  for (const there of [async (page) => { await page.change('floor', '65'); await page.change('floor', '45'); }, async (page) => { await page.change('env', 'stage'); await page.change('env', 'outdoors'); }]) {
    await t.test(async (t) => {
      let rows = [jet(0, { alt_baro: 8000 })];
      const page = await open(t, { saved: saved(), answer: () => sky(rows) });
      rows = [];
      await page.tick(5);
      assert.equal(page.said().what, 'until it is quiet', 'on an estimate');
      sameReadout(page);
      await there(page);
      assert.equal(page.said().what, 'until it is quiet');
      await page.tick(12);
      assert.equal(page.said().state, 'hold');
    });
  }
});

test('an answer that comes once the tab is paused is dropped, and coming back starts afresh', async (t) => {
  let give;
  let slow = false;
  const page = await open(t, { saved: saved(), answer: () => (slow ? new Promise((done) => (give = done)) : sky([])) });
  await page.show(false);
  await page.tick(29 * 60 + 50);
  slow = true;
  await page.tick(11);
  assert.equal(page.said().word, 'Paused');
  page.events.length = 0;
  give(sky([jet(0)]));
  await page.settle();
  assert.deepEqual(page.events, []);
  await page.show(true); // its own request still waits
  assert.equal(page.said().word, 'Waiting');
});

test('a paused tab stays paused when the clock is set back', async (t) => {
  const page = await open(t, { saved: saved(), answer: () => sky([]) });
  await page.show(false);
  await page.tick(30 * 60 + 1);
  const asked = page.asked.length;
  page.setClock(-600_000);
  await page.tick(5);
  assert.deepEqual([page.said().word, page.asked.length], ['Paused', asked]);
});

test('runways that come while the flight data is old leave it saying so', async (t) => {
  let runways;
  const parked = jet(0, { hex: 'bbb222', lat: 34.011, lon: -118.02, alt_baro: 'ground', gs: 8, track: undefined, true_heading: 180 });
  const { runways: none, ...site } = saved().site;
  let up = true;
  const page = await open(t, { saved: { ...saved(), site }, answer: (url) => (url.includes('geocode') ? Response.json({ ...site, runways }) : up ? sky([parked]) : new Response('', { status: 503, headers: { 'retry-after': '20' } })) });
  up = false;
  await page.tick(480);
  runways = [RUNWAY];
  await page.tick(61);
  assert.deepEqual(JSON.parse(page.store.get('hfs')).site.runways, [RUNWAY]);
  assert.equal(page.said().word, 'No data');
  assert.match(page.said().then, /^Last data 9:\d\d ago/);
  up = true;
  await page.tick(65);
  assert.equal(page.said().state, 'clear');
  assert.deepEqual(page.events.findLast(([name]) => name === 'update')[1].taxiing, [], 'the first answer since is a first look again');
});

test('a slow answer does not hide a failure since', async (t) => {
  let give;
  let n = 0;
  const page = await open(t, { saved: saved(), answer: () => (++n === 1 ? sky([]) : n === 2 ? new Promise((done) => (give = done)) : new Response('', { status: 429, headers: { 'retry-after': '3600' } })) });
  await page.tick(27);
  const { then } = page.said();
  assert.match(then, /Retry in 59m/);
  const asked = n;
  give(sky([], { age: 1, took: 0.1 }));
  await page.settle();
  await page.tick(1);
  assert.match(page.said().then, /Retry in 59m/);
  await page.tick(5);
  assert.equal(n, asked, 'and the provider is still left alone');
});

test('a widened hold belongs to its mic place: gone on a soundstage, there again outdoors', async (t) => {
  const high = { ...saved(), floor: '20' };
  const page = await open(t, { saved: high, answer: () => sky([jet(0, { alt_baro: 20_000, gs: 300 })]) });
  const end = () => page.events.findLast(([name]) => name === 'update')[1].windows[0]?.end;
  await page.send('hfs:timing', { offsets: {}, lag: 15 });
  await page.tick(5);
  const announced = end();
  await page.change('env', 'stage');
  assert.deepEqual([page.said().what, end()], ['Checking flight data', undefined]);
  await page.send('hfs:timing', { offsets: {}, lag: 0 });
  await page.change('env', 'outdoors');
  await page.change('floor', '20');
  assert.deepEqual([page.said().what, end()], ['until it is quiet', announced]);
  await page.change('env', 'stage');
  await page.tick(20);
  assert.equal(page.said().state, 'clear');
});

test('what is learned while a widened hold is on never ends it early', async (t) => {
  for (const tell of [
    async (page) => { await page.send('hfs:timing', { offsets: {}, lag: 0 }); await page.send('hfs:tune', { floor: 55, trim: { A5: -2 } }); },
    async (page) => { await page.send('hfs:timing', { offsets: {}, lag: null, demo: true }); await page.send('hfs:tune', { floor: null, trim: {}, demo: true }); },
    async (page) => { page.lose(); await page.tick(5); await page.send('hfs:tune', { floor: 54, trim: {} }); },
    (page) => page.change('floor', '54'),
  ]) for (let after = 5; after < 24; after++) {
    await t.test(async (t) => {
      const start = Date.parse('2026-12-25T12:00:00Z');
      let lost = false;
      const page = await open(t, { saved: { ...saved(), floor: '55' }, answer: () => sky(lost ? [] : over(0, start)(Date.now())) });
      page.lose = () => (lost = true);
      await page.send('hfs:timing', { offsets: {}, lag: 15 });
      await page.tick(after);
      const { end } = page.events.findLast(([name]) => name === 'update')[1].windows[0];
      await tell(page);
      while (page.now() < end - 1000) {
        assert.equal(page.said().state, 'hold', `${(end - page.now()) / 1000} s before the end it announced`);
        await page.tick(1);
      }
    });
  }
});

test('coming back to a paused tab shows nothing from before: no old error, and no late failure', async (t) => {
  const down = (s) => new Response('', { status: 503, headers: { 'retry-after': `${s}` } });
  // Refused with a wait that ends before the pause or after it, and with an answer before that or none ever.
  for (const [wait, first, asks] of [[8, () => sky([]), 1], [20, () => sky([]), 0], [8, () => down(8), 1]]) {
    await t.test(async (t) => {
      const waiting = [];
      let answer = first;
      const page = await open(t, { saved: saved(), answer: () => answer() });
      await page.show(false);
      await page.tick(29 * 60 + 40);
      answer = () => down(wait);
      await page.tick(5);
      answer = () => new Promise((done) => waiting.push(done));
      await page.tick(17);
      assert.equal(page.said().word, 'Paused');
      assert.ok(waiting.length === asks || first().status === 503, `${waiting.length} still on their way`);
      const before = waiting.length;
      await page.tick(3600);
      await page.show(true);
      assert.deepEqual([page.said().word, waiting.length], ['Waiting', before + 1]);
      for (const give of waiting.slice(0, before)) give(down(3600));
      await page.settle();
      await page.tick(1);
      assert.equal(page.said().word, 'Waiting');
      waiting.at(-1)(sky([]));
      await page.settle();
      assert.equal(page.said().state, 'clear');
    });
  }
});

test('a landing seen braking is still one when the runways come', async (t) => {
  let runways;
  let gs = 100;
  let east = 0;
  const { runways: none, ...site } = saved().site;
  const row = () => jet(0, { hex: 'brk001', lat: 34.01, lon: -118.018 + (east += gs * 0.5144 * 5) / 92_000, alt_baro: 'ground', gs, track: 90 });
  const page = await open(t, { saved: { ...saved(), site }, answer: (url) => (url.includes('geocode') ? Response.json({ ...site, runways }) : sky([row()])) });
  gs = 75;
  await page.tick(5);
  gs = 45;
  await page.tick(5);
  gs = 32;
  await page.tick(45);
  runways = [RUNWAY];
  await page.tick(10);
  const { tracks } = page.events.findLast(([name]) => name === 'update')[1];
  assert.deepEqual(JSON.parse(page.store.get('hfs')).site.runways, [RUNWAY]);
  assert.ok(tracks.every((w) => w.phase !== 'taking off from'), JSON.stringify(tracks.map((w) => w.phase)));
});

test('clipping appears only on the slim bar, independently of refresh and flight status', async (t) => {
  let fail = false;
  const page = await open(t, { saved: saved(), answer: () => fail ? new Response('', { status: 503 }) : sky([jet(0)]) });
  const bar = page.$('bar');
  const before = page.said();
  await page.send('hfs:clipping', true);
  assert.equal(bar.querySelector('.clipping').textContent, 'Input clipping');
  assert.deepEqual(page.said(), before);
  fail = true;
  await page.tick(5);
  assert.equal(bar.querySelector('.failure').textContent, 'Refresh failed');
  assert.equal(bar.querySelector('.clipping').textContent, 'Input clipping');
  assert.equal(page.$('setup-status').querySelector('.clipping').textContent, '');
  await page.send('hfs:clipping', false);
  assert.equal(bar.querySelector('.clipping').textContent, '');
  assert.equal(bar.querySelector('.failure').textContent, 'Refresh failed');
});

for (const [word, ac] of [['Clear', []], ['Heads up', [jet(8)]], ['Hold', [jet(0)]]]) {
  test(`${word} shows a failed refresh on both readouts until success`, async (t) => {
    let fail = false;
    const page = await open(t, { saved: saved(), answer: () => fail ? new Response('', { status: 503 }) : sky(ac) });
    const warning = (age) => {
      assert.equal(page.said().word, word);
      for (const id of ['status', 'bar']) {
        assert.equal(page.$(id).querySelector('.failure').textContent, age ? 'Refresh failed' : '');
        assert.equal(page.$(id).querySelector('.age').textContent, age);
      }
      assert.equal(page.said().title.includes('Refresh failed'), !!age);
    };
    fail = true;
    await page.tick(5);
    warning('Data 5s old');
    await page.tick(2);
    warning('Data 7s old');
    fail = false;
    await page.tick(3);
    warning('');
  });
}

test('a planned wait and a pending request are silent, a failed retry warns through checking until expiry', async (t) => {
  let reject;
  const page = await open(t, { saved: saved(), answer: () => reject ? new Promise((_, fail) => { reject = fail; }) : sky([jet(-4)], { left: 10, weather: {} }) });
  reject = true;
  await page.tick(5);
  assert.equal(page.asked.length, 1);
  await page.tick(6);
  assert.equal(page.$('status').querySelector('.failure').textContent, '');
  reject(new Error());
  await page.settle();
  assert.equal(page.said().what, 'Checking flight data');
  assert.equal(page.$('bar').querySelector('.failure').textContent, 'Refresh failed');
  await page.tick(10);
  assert.equal(page.said().word, 'No data');
  assert.equal(page.$('status').querySelector('.failure').textContent, '');
});

test('a check names only its aircraft, even after the row grace period, then releases it', async (t) => {
  const page = await once(t, pair(-4, 14), { every: 60 });
  const [row, next] = page.$('upcoming').children;
  await page.send('hfs:select', { hex: row.dataset.hex });
  await page.advance(Math.ceil(latest(page, 'status').until) - page.now() + 3000);
  assert.equal(page.said().what, 'Checking flight data');
  assert.equal(row.querySelector('.sure').textContent, 'Checking flight data');
  assert.match(next.querySelector('.sure').textContent, /confidence/);
  assert.deepEqual(latest(page, 'status').cues, [['aaa111', 'Checking']]);
  await page.tick(17);
  assert.deepEqual(latest(page, 'status').cues, []);
  assert.equal(row.querySelector('.sure').textContent, 'Not expected to be heard');
});

test('a match follows an open row past confirmation until the last fresh millisecond', async (t) => {
  let km = -4.8;
  const page = await open(t, { saved: saved(), answer: () => sky([jet(km)]) });
  const row = page.$('upcoming').children[0];
  await page.send('hfs:select', { hex: row.dataset.hex });
  km = -7;
  await page.advance(Math.ceil(latest(page, 'status').until) + 19_999 - page.now());
  await match(page, 'aaa111');
  assert.equal(row.querySelector('.sure').textContent, 'Still hearing');
  await page.advance(1);
  assert.equal(page.said().what, 'Mic hears TST1');
  assert.deepEqual(latest(page, 'status').cues, [['aaa111', 'Mic hears']]);
  assert.equal(row.querySelector('.sure').textContent, 'Mic hears');
  await page.tick(2);
  assert.equal(row.querySelector('.sure').textContent, 'Not expected to be heard');
});

for (const [first, next, conflict] of [['FIRST', 'SECOND', true], ['FIRST', '', false], ['', 'SECOND', false]]) {
  test(`a check follows a hex from "${first}" to "${next}" only without a conflicting flight`, async (t) => {
    let plane = jet(0, { flight: first });
    const page = await open(t, { saved: saved(), answer: () => sky([plane]) });
    await page.send('hfs:select', { hex: plane.hex });
    plane = jet(-7, { flight: next });
    await page.tick(5);
    assert.equal(page.said().what, 'Checking flight data');
    assert.deepEqual(latest(page, 'status').cues, conflict ? [] : [[plane.hex, 'Checking']]);
    const row = page.$('upcoming').children[0];
    assert.equal(row.querySelector('.sure').textContent, conflict ? 'Not expected to be heard' : 'Checking flight data');
  });
}

test('a check cannot return to a conflicting flight after its callsign goes missing', async (t) => {
  let plane = jet(0, { flight: 'FIRST' });
  const page = await open(t, { saved: saved(), answer: () => sky([plane]) });
  await page.send('hfs:select', { hex: plane.hex });
  for (const flight of ['SECOND', '']) {
    plane = jet(-7, { flight });
    await page.tick(5);
    assert.equal(page.said().what, 'Checking flight data');
    assert.deepEqual(latest(page, 'status').cues, []);
    assert.equal(page.$('upcoming').children[0].querySelector('.sure').textContent, 'Not expected to be heard');
  }
  await page.tick(6);
  await match(page, plane.hex);
  assert.equal(page.said().what, 'Still hearing FIRST');
  assert.deepEqual(latest(page, 'status').cues, []);
  plane = jet(0, { flight: 'SECOND' });
  await page.tick(4);
  plane = jet(-7, { flight: 'SECOND' });
  await page.tick(5);
  assert.deepEqual(latest(page, 'status').cues, [[plane.hex, 'Checking']], 'a new check stands on its own');
});

test('a late match cannot carry a blocked check through its deadline onto Clear', async (t) => {
  let plane = jet(0, { flight: 'FIRST' });
  const page = await open(t, { saved: saved(), answer: () => sky([plane]) });
  plane = jet(-7, { flight: 'SECOND' });
  await page.tick(5);
  plane = jet(-7, { flight: '' });
  await page.tick(19);
  await match(page, plane.hex);
  await page.tick(1);
  assert.equal(page.said().what, 'Mic hears FIRST');
  assert.deepEqual(latest(page, 'status').cues, []);
});

test('a continuous microphone match cannot follow a reassigned hex through a blank callsign', async (t) => {
  let flight = 'FIRST';
  const page = await open(t, { saved: saved(), answer: () => sky([jet(-7, { flight })]) });
  await match(page, 'aaa111');
  assert.deepEqual(latest(page, 'status').cues, [['aaa111', 'Mic hears']]);
  for (const name of ['SECOND', '']) {
    flight = name;
    await page.show(true);
    await match(page, 'aaa111');
    assert.deepEqual(latest(page, 'status').cues, []);
  }
  await match(page, null, 'level');
  flight = 'SECOND';
  await page.show(true);
  await match(page, 'aaa111');
  assert.deepEqual(latest(page, 'status').cues, [['aaa111', 'Mic hears']]);
});

test('a returning match restores a dropped row during the check and on Clear', async (t) => {
  let km = 0;
  const page = await open(t, { saved: saved(), answer: () => sky([jet(km)]) });
  km = -7;
  await page.tick(16);
  const rows = () => page.$('upcoming').children;
  for (const cue of ['Still hearing', 'Mic hears']) {
    assert.equal(rows().length, 0);
    await match(page, 'aaa111');
    assert.deepEqual(latest(page, 'status').cues, [['aaa111', cue]]);
    assert.equal(rows().length, 1);
    assert.equal(rows()[0].querySelector('.flight').textContent, 'TST1');
    assert.equal(rows()[0].querySelector('.sure').textContent, cue);
    assert.equal(rows()[0].querySelector('.when').textContent, '—');
    await page.tick(9);
  }
});

function gesture(page, pointerType = 'touch') {
  return (type, row, detail = 1) => {
    const e = Object.assign(new Event(type), { pointerType, button: 0, isPrimary: true, detail });
    const target = row ? row.firstElementChild : page.$('.traffic');
    target.closest = (s) => !row ? null : s === 'button' ? target : row;
    Object.defineProperty(e, 'target', { value: target });
    (type === 'click' ? page.$('.traffic') : type === 'pointerdown' ? page.win : page.doc).dispatchEvent(e);
  };
}

for (const type of ['mouse', 'touch', 'pen']) {
  test(`a ${type} press keeps rows still and values live until the native click`, async (t) => {
    let planes = pair(8, 10);
    const page = await open(t, { saved: saved(), answer: () => sky(planes) });
    const list = page.$('upcoming');
    const [first, second] = list.children;
    const send = gesture(page, type);
    send('pointerdown', first);
    const when = first.querySelector('.when').textContent;
    planes = [...pair(12, 8), jet(0, { hex: 'ccc333', flight: 'TST3' })];
    await page.show(true);
    assert.equal(page.said().word, 'Hold');
    assert.notEqual(first.querySelector('.when').textContent, when);
    assert.deepEqual(list.children.map(li => li.dataset.hex), ['aaa111', 'bbb222']);
    send('pointerup', first);
    await page.advance(400);
    send('click', first);
    assert.equal(first.firstElementChild.getAttribute('aria-expanded'), 'true');
    assert.equal(second.firstElementChild.getAttribute('aria-expanded'), 'false');
    assert.equal(list.children.length, 3);
  });
}

test('a changed flight cancels its tap, while clicks with no known press use the native target', async (t) => {
  let planes = pair(8, 10);
  const page = await open(t, { saved: saved(), answer: () => sky(planes) });
  const [a, b] = page.$('upcoming').children;
  const send = gesture(page);
  send('pointerdown', a);
  planes = pair(12, 8);
  planes[0].flight = 'OTHER';
  await page.show(true);
  send('pointerup', a);
  send('click', a);
  assert.equal(a.firstElementChild.getAttribute('aria-expanded'), 'false');
  assert.equal(b.firstElementChild.getAttribute('aria-expanded'), 'false');
  send('click', b);
  assert.equal(b.firstElementChild.getAttribute('aria-expanded'), 'true');
  send('click', b, 0);
  assert.equal(b.firstElementChild.getAttribute('aria-expanded'), 'false');
  send('pointerdown', b);
  send('pointerup', a);
  send('click', null); // a drag's common ancestor
  assert.equal(b.firstElementChild.getAttribute('aria-expanded'), 'false');
});

test('a press that slides onto the next row opens neither, and the next tap or key works', async (t) => {
  const page = await open(t, { saved: saved(), answer: () => sky(pair(8, 10)) });
  const [a, b] = page.$('upcoming').children;
  const send = gesture(page, 'touch');
  const opened = () => [a, b].map((li) => li.firstElementChild.getAttribute('aria-expanded'));
  send('pointerdown', a);
  send('pointerup', a);
  send('click', b);
  assert.deepEqual(opened(), ['false', 'false']);
  send('pointerdown', b);
  send('pointerup', b);
  send('click', b);
  assert.deepEqual(opened(), ['false', 'true']);
  send('pointerdown', b);
  send('click', a, 0); // the keyboard, with a finger still down
  assert.deepEqual(opened(), ['true', 'false']);
});

for (const end of ['pointercancel', 'scroll', 'release', 'timeout']) {
  test(`the list catches up on ${end} without a click`, async (t) => {
    let planes = pair(8, 10);
    const page = await open(t, { saved: saved(), answer: () => sky(planes) });
    const list = page.$('upcoming');
    const [a, b] = list.children;
    const send = gesture(page);
    send('pointerdown', a);
    planes = pair(12, 8);
    await page.show(true);
    assert.equal(list.children[0], a);
    if (end === 'release') {
      send('pointerup', a);
      await page.advance(500);
    } else if (end === 'timeout') {
      await page.advance(1900);
      send('pointerup', a);
      await page.advance(100);
    } else if (end === 'scroll') page.win.dispatchEvent(new Event('scroll'));
    else send(end, a);
    assert.equal(list.children[0], b);
  });
}

function sameReadout(page) {
  const heading = page.$('setup-status');
  assert.equal(heading.className, page.$('bar').className);
  for (const field of ['.word', '.count', '.note', '.failure', '.age']) {
    assert.equal(heading.querySelector(field).textContent, page.$('bar').querySelector(field).textContent, field);
  }
}

test('Setup matches Heads up without a countdown when a lost flight might still be audible', async (t) => {
  const page = await once(t, [jet(14)]);
  const [w] = latest(page, 'update').windows;
  Object.assign(w, { start: page.now(), unsure: true });
  await page.send('hfs:audibility', null);
  assert.equal(page.said().what, 'an aircraft may still be audible');
  assert.equal(page.said().bar, '');
  checkState(page, 'soon', 'Heads up');
});

test('Setup carries both qualifications when a match arrives after confirmation', async (t) => {
  let km = 0;
  const site = saved({ runways: undefined });
  const page = await open(t, { saved: site, answer: (url) => url.includes('geocode') ? Response.json(site.site) : sky([jet(km, { flight: 'FIRST' })]) });
  km = -7;
  await page.tick(5);
  assert.equal(page.said().what, 'Checking flight data');
  sameReadout(page);
  await page.tick(19);
  page.$('change').dispatchEvent(new Event('click'));
  assert.equal(page.said().note, 'Takeoffs not predicted');
  sameReadout(page);
  await page.tick(1);
  await match(page, 'aaa111');
  assert.equal(page.said().note, 'Mic hears FIRST\nTakeoffs not predicted');
  sameReadout(page);
  await page.tick(2);
  await page.advance(1);
  assert.equal(page.said().note, 'Takeoffs not predicted');
  sameReadout(page);
});

test('setup follows a new Hold, its countdown, a failed refresh and expiry while open', async (t) => {
  let ac = [];
  const page = await open(t, { saved: saved(), answer: () => ac ? sky(ac) : new Response('', { status: 503 }) });
  page.$('change').dispatchEvent(new Event('click'));
  const heading = page.$('setup-status');
  function agrees(word) {
    assert.ok(page.$('settings').open);
    sameReadout(page);
    assert.equal(heading.hidden, false);
    assert.equal(heading.className, page.said().state);
    assert.equal(heading.querySelector('.word').textContent, word);
    assert.equal(heading.querySelector('.count').textContent, page.said().bar);
    assert.equal(heading.querySelector('.failure').textContent, page.$('status').querySelector('.failure').textContent);
  }
  agrees('Clear');
  ac = [jet(0)];
  await page.tick(5);
  agrees('Hold');
  const count = page.said().bar;
  ac = null;
  await page.tick(5);
  agrees('Hold');
  assert.notEqual(page.said().bar, count);
  await page.tick(16);
  agrees('No data');
});

test('setup has no readout before a set is watched', async (t) => {
  const page = await open(t, { answer: () => sky() });
  assert.ok(page.$('settings').open);
  assert.equal(page.$('setup-status').querySelector('.word').textContent, '');
});
