import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { read, PAGE_FIELDS } from '../log.js';
import { details } from '../public/details.js';
import { follow } from '../public/lost.js';
import { ENVIRONMENTS } from '../public/predict.js';

// The server itself, run as `npm start` runs it, for what only shows with real requests.

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const temp = () => mkdtempSync(join(tmpdir(), 'hfs-server-'));
const wait = (ms) => new Promise((done) => setTimeout(done, ms));

// server.js on a port of its own, with nothing from this shell's settings. No `tailscale` on its PATH,
// so it listens on localhost only.
async function serve(t, env) {
  const port = 20_000 + Math.floor(Math.random() * 20_000);
  const child = spawn(process.execPath, ['server.js'], { cwd: ROOT, env: { ...process.env, PATH: '/nonexistent', PORT: port, PASSWORD: '', REPLAY: '', RECEIVER: '', LOG_DIR: '', ...env } });
  t.after(() => child.kill());
  await new Promise((done, fail) => {
    child.stdout.on('data', (text) => String(text).includes('http://127.0.0.1') && done());
    child.on('exit', (code) => fail(new Error(`server.js exited with ${code}`)));
  });
  return `http://127.0.0.1:${port}`;
}

test('a recording of one snapshot is replayed as that snapshot, again and again', async (t) => {
  const file = join(temp(), 'one.jsonl');
  writeFileSync(file, `${JSON.stringify({ at: 1_800_000_000_000, ac: [{ hex: 'a1b2c3', lat: 33.94, lon: -118.4, alt_baro: 2000 }] })}\n`);
  const url = await serve(t, { REPLAY: file });
  for (let i = 0; i < 2; i++) {
    const res = await fetch(`${url}/api/aircraft?lat=33.938&lon=-118.440`);
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.deepEqual(data.ac.map((ac) => ac.hex), ['a1b2c3']);
    assert.ok(data.age < 1);
  }
});

test('a feed request given up on before its answer leaves nothing in the session log', async (t) => {
  // A receiver that takes 1.5 s to answer holds every feed answer back that long.
  const slow = http.createServer((req, res) => setTimeout(() => res.end(JSON.stringify({ now: Date.now() / 1000, aircraft: [] })), 1500));
  await new Promise((done) => slow.listen(0, '127.0.0.1', done));
  t.after(() => slow.close());
  const dir = temp();
  const url = await serve(t, { REPLAY: 'test/fixtures/lax.jsonl', LOG_DIR: dir, RECEIVER: `http://127.0.0.1:${slow.address().port}/aircraft.json` });
  const { id, token } = await (await fetch(`${url}/api/sharing`, { method: 'POST' })).json();
  const headers = { 'x-hfs-share': token };
  const posted = await fetch(`${url}/api/log`, { method: 'POST', headers, body: JSON.stringify({ id, n: 0, sent: Date.now(), events: [{ k: 'mark', at: Date.now(), heard: true }] }) });
  assert.deepEqual(await posted.json(), { ok: true });
  const feed = () => readdirSync(dir).filter((f) => f.endsWith('.feed.jsonl.gz'));

  // The page cancels this one request 100 ms after asking.
  const off = new AbortController();
  setTimeout(() => off.abort(), 100);
  await assert.rejects(fetch(`${url}/api/aircraft?lat=33.938&lon=-118.440&log=${id}`, { signal: off.signal, headers }), { name: 'AbortError' });
  await wait(2500);
  assert.deepEqual(feed(), [], 'nothing was written after the page gave up');

  // One that waits for its answer is kept, and is told how long the server had it.
  const waited = await fetch(`${url}/api/aircraft?lat=33.938&lon=-118.440&log=${id}`, { headers });
  assert.equal(waited.status, 200);
  const { took } = await waited.json();
  assert.ok(took >= 1.4 && took < 3, `${took} s`);
  assert.equal(feed().length, 1);
});

// Flight providers stood in for by `answer(host)`, on a clock moved by `at(ms)`; `calls()` lists the hosts asked.
function providers(answer) {
  const dir = temp();
  const [clock, calls, mock] = ['clock', 'calls', 'fetch.mjs'].map((name) => join(dir, name));
  writeFileSync(clock, '0');
  writeFileSync(calls, '');
  writeFileSync(mock, `import { readFileSync, appendFileSync } from 'node:fs';
    const realNow = Date.now; Date.now = () => realNow() + Number(readFileSync(${JSON.stringify(clock)}, 'utf8'));
    globalThis.fetch = async (url) => { if (String(url).includes('/v1/forecast')) return Response.json({}); const host = new URL(url).hostname; appendFileSync(${JSON.stringify(calls)}, host + '\\n'); return (${answer})(host); };`);
  return {
    env: { NODE_OPTIONS: `--import=${mock}` },
    at: (ms) => writeFileSync(clock, String(ms)),
    calls: () => readFileSync(calls, 'utf8').trim().split('\n').filter(Boolean),
  };
}

test('without PUBLIC_HOST too, a provider that said to wait is not asked again until then', async (t) => {
  // Both providers say 6 hours. The page asks again within a minute (feed.js): the server answers
  // from the pause, and asks neither.
  const up = providers(() => new Response('rate limit exceeded', { status: 429, headers: { 'retry-after': '21600' } }));
  const url = await serve(t, up.env);
  const first = await fetch(`${url}/api/aircraft?lat=34&lon=-118`);
  assert.equal(first.status, 429);
  assert.ok(Number(first.headers.get('retry-after')) >= 21_590);
  assert.deepEqual(up.calls(), ['api.adsb.lol', 'opendata.adsb.fi']);
  up.at(61_000);
  const again = await fetch(`${url}/api/aircraft?lat=34&lon=-118`);
  assert.equal(again.status, 429);
  assert.ok(Math.abs(Number(again.headers.get('retry-after')) - 21_539) <= 2, again.headers.get('retry-after'));
  assert.equal(up.calls().length, 2, 'neither provider was asked again');
});

test('without PUBLIC_HOST, a pause from adsb.lol leaves adsb.fi in use, and asks adsb.lol no more meanwhile', async (t) => {
  const up = providers((host) => (host === 'api.adsb.lol' ? new Response('', { status: 429, headers: { 'retry-after': '21600' } }) : Response.json({ ac: [], now: Date.now() })));
  const url = await serve(t, up.env);
  for (const ms of [0, 61_000, 3600_000]) {
    up.at(ms);
    const res = await fetch(`${url}/api/aircraft?lat=34&lon=-118`);
    assert.equal(res.status, 200);
    const answer = await res.json();
    assert.equal(answer.source, 'opendata.adsb.fi');
    assert.equal(answer.left, undefined, 'the page asks at every poll');
  }
  assert.deepEqual(up.calls(), ['api.adsb.lol', 'opendata.adsb.fi', 'opendata.adsb.fi', 'opendata.adsb.fi']);
  up.at(21_601_000);
  await fetch(`${url}/api/aircraft?lat=34&lon=-118`);
  assert.equal(up.calls().at(-2), 'api.adsb.lol', 'and asks it again once its pause is over');
});

test('without PUBLIC_HOST, a provider that keeps failing is paused by itself, and the answer is about the first to come back', async (t) => {
  const LOL = 'api.adsb.lol';
  const FI = 'opendata.adsb.fi';
  // One says to wait 6 hours and the other fails, either way round: 502 while it is asked, then its own short pause.
  await Promise.all([LOL, FI].map(async (failing) => {
    const up = providers(`(host) => new Response('', host === '${failing}' ? { status: 502 } : { status: 429, headers: { 'retry-after': '21600' } })`);
    const url = await serve(t, up.env);
    const ask = (ms) => { up.at(ms); return fetch(`${url}/api/aircraft?lat=34&lon=-118`); };
    for (const ms of [0, 11_000, 22_000]) assert.equal((await ask(ms)).status, 502);
    const paused = await ask(30_000);
    assert.equal(paused.status, 503, 'unavailable, not busy');
    assert.ok(Number(paused.headers.get('retry-after')) <= 20, paused.headers.get('retry-after'));
    assert.deepEqual(up.calls(), [LOL, FI, failing, failing]);
    assert.equal((await ask(50_000)).status, 502);
    assert.deepEqual(up.calls(), [LOL, FI, failing, failing, failing], 'asked again after 20 s, while the other waits');
  }));
  const up = providers((host) => (host === 'api.adsb.lol' ? new Response('', { status: 502 }) : Response.json({ ac: [], now: Date.now() })));
  const url = await serve(t, up.env);
  for (const ms of [0, 11_000, 22_000, 30_000]) {
    up.at(ms);
    assert.equal((await fetch(`${url}/api/aircraft?lat=34&lon=-118`)).status, 200);
  }
  assert.deepEqual(up.calls(), [LOL, FI, LOL, FI, LOL, FI, FI], 'adsb.fi answers alone while adsb.lol is paused');
});

test('a feed row reaches the page with every field it reads, and no others', async (t) => {
  // The recording's rows, with the rest of what a live feed sends.
  const more = { type: 'adsb_icao', r: 'N123UA', desc: 'BOEING 737-800', ownOp: 'UNITED AIRLINES INC', year: '2004', squawk: '4521', ias: 212, tas: 231, mach: 0.352, wd: 261, ws: 14, oat: 9, tat: 16, track_rate: 0.03, roll: -0.18, mag_heading: 241.52, emergency: 'none', nav_qnh: 1015.2, nav_altitude_fms: 5008, nav_heading: 239.06, nav_modes: ['autopilot'], nic: 8, rc: 186, version: 2, nic_baro: 1, nac_p: 10, nac_v: 2, sil: 3, sil_type: 'perhour', gva: 2, sda: 2, alert: 0, spi: 0, mlat: [], tisb: [], messages: 9000, seen: 0.1, rssi: -21.3, dst: 3.2, dir: 120.4 };
  const all = { hex: 'a00001', flight: 'UAL1    ', t: 'B738', category: 'A3', alt_baro: 2000, alt_geom: 2100, gs: 160, track: 263, true_heading: 262, baro_rate: -700, geom_rate: -690, nav_altitude_mcp: 1000, seen_pos: 0.4, lat: 33.94, lon: -118.3, ...more };
  const full = [all, { ...all, hex: 'a00002', gs: null, squawk: null, year: null }, ...read(new URL('fixtures/lax.jsonl', import.meta.url))[0].ac.map((ac) => ({ ...more, ...ac }))];
  const url = await serve(t, providers(`() => Response.json({ now: Date.now(), ac: ${JSON.stringify(full)} })`).env);
  const { ac } = await (await fetch(`${url}/api/aircraft?lat=33.938&lon=-118.440`)).json();
  assert.deepEqual(Object.keys(ac[0]).sort(), [...PAGE_FIELDS].sort());
  assert.deepEqual([ac[1].gs, ac[1].year], [null, null], 'a null is passed on as it came');

  // The page says the same from these rows as from the full ones.
  const now = Date.now();
  const site = { lat: 33.938, lon: -118.44, elevM: 30 };
  const runways = [{ airport: 'KLAX', ends: [{ id: '07L', lat: 33.9358, lon: -118.4193 }, { id: '25R', lat: 33.9399, lon: -118.3798 }] }];
  const said = (rows) => {
    const { tracks, windows } = follow(new Map(), rows, now, site, () => ({ ...ENVIRONMENTS.outdoors, runways }));
    return { tracks, windows, opened: windows.map((w) => details({ ...w, start: now + w.startS * 1000, end: now + w.endS * 1000 }, rows.find((ac) => ac.hex === w.hex), now)) };
  };
  assert.ok(said(ac).windows.length > 1);
  assert.deepEqual(said(ac), said(full));

  // And no script in public/ reads a field that is not sent. Rows are called `ac` there; `data.ac` is the list.
  const scripts = readdirSync(join(ROOT, 'public')).filter((f) => f.endsWith('.js'));
  const reads = new Set(scripts.flatMap((f) => [...readFileSync(join(ROOT, 'public', f), 'utf8').matchAll(/(?<!data\.)\bac\??\.(\w+)/g)].map((m) => m[1])));
  assert.deepEqual([...reads].filter((field) => !PAGE_FIELDS.includes(field)), [], 'add it to PAGE_FIELDS in log.js');
  assert.deepEqual(PAGE_FIELDS.filter((field) => !reads.has(field)), [], 'sent, and read by nothing');
});

test('the page asks for its scripts and styles under its release, so no browser runs a copy from an earlier one', async (t) => {
  const url = await serve(t, {});
  const page = await (await fetch(url)).text();
  assert.doesNotMatch(page, /r\/RELEASE\//, 'every placeholder is filled in');
  const links = [...page.matchAll(/(?:src|href)="(r\/([0-9a-f]{12})\/[^"]+)"/g)];
  assert.ok(links.some((m) => m[1].endsWith('/app.js')) && links.some((m) => m[1].endsWith('/boot.js')) && links.some((m) => m[1].endsWith('/page.css')));
  assert.equal(new Set(links.map((m) => m[2])).size, 1, 'one release for the whole page');
  assert.doesNotMatch(page, /(?:src|href)="(?!r\/|https:|about\.html|icon\.svg)[^"]+\.(?:js|css)/, 'no script or style outside it');
  // A file under any release is the file itself, and what it imports resolves under the same release.
  const app = links.find((m) => m[1].endsWith('/app.js'))[1];
  const res = await fetch(`${url}/${app}`);
  assert.equal(res.status, 200);
  assert.equal(await res.text(), readFileSync(join(ROOT, 'public/app.js'), 'utf8'));
  assert.equal((await fetch(`${url}/r/${links[0][2]}/status.js`)).status, 200);
  assert.equal((await fetch(`${url}/r/${links[0][2]}/fonts/barlow-semi-condensed-800.woff2`)).status, 200);
  assert.equal((await fetch(`${url}/r/../server.js`)).status, 404);
});
