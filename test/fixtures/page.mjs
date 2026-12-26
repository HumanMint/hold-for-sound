// app.js run under `node --test`, on a page with nothing real in it: every id is an element that keeps
// what it is given, the clocks move only by tick(), and api/ is answered by the test. Enough to see what
// the banner says and what is asked for; layout, the map and the timeline are not here.
import { mock } from 'node:test';

class Element extends EventTarget {
  textContent = '';
  className = '';
  value = '';
  hidden = false;
  open = false;
  dataset = {};
  style = { setProperty() {} };
  classList = { toggle() {} };
  children = [];
  attributes = new Map();
  parts = new Map();
  querySelector(name) {
    if (!this.parts.has(name)) this.parts.set(name, new Element());
    return this.parts.get(name);
  }
  querySelectorAll() { return []; }
  closest() { return null; }
  get firstChild() { return this.children[0] ?? this.querySelector(':first'); }
  get firstElementChild() { return this.querySelector(':first'); }
  get lastChild() { return this.children.at(-1) ?? this.querySelector(':last'); }
  cloneNode() { return new Element(); }
  setAttribute(name, value) { this.attributes.set(name, String(value)); }
  getAttribute(name) { return this.attributes.get(name) ?? null; }
  toggleAttribute(name, on) { on ? this.attributes.set(name, '') : this.attributes.delete(name); }
  replaceChildren(...nodes) { this.children = nodes; }
  append(...nodes) { this.children.push(...nodes); }
  prepend(...nodes) { this.children.unshift(...nodes); }
  insertBefore(node, at) {
    node.remove();
    node.parent = this;
    this.children.splice(at ? this.children.indexOf(at) : this.children.length, 0, node);
  }
  remove() {
    if (this.parent) this.parent.children.splice(this.parent.children.indexOf(this), 1);
    this.parent = null;
  }
  animate() {}
  focus() {}
  select() {}
  showModal() { this.open = true; }
  close() { this.open = false; }
  requestSubmit() { this.dispatchEvent(new Event('submit', { cancelable: true })); }
  getBoundingClientRect() { return { top: 0, height: 0 }; }
}

const START = Date.parse('2026-12-25T12:00:00Z');
let opened = 0;

// Opens the page on `saved` (what localStorage has under `hfs`). `answer(url)` gives each api/ request's
// response, or a promise of one. Returns what a test needs to look at and to move.
export async function open(t, { saved, answer }) {
  mock.timers.enable({ apis: ['Date'], now: START });
  let ran = 0; // performance.now(), which no setting of the clock moves, and what the intervals go by
  const timers = new Set();
  function schedule(fn, ms, repeat) {
    const timer = { fn, at: ran + ms, repeat };
    timers.add(timer);
    return timer;
  }
  t.mock.method(performance, 'now', () => ran);
  const elements = new Map();
  const $ = (id) => {
    if (!elements.has(id)) elements.set(id, new Element());
    return elements.get(id);
  };
  const form = $('setup');
  for (const name of ['q', 'env', 'floor']) form[name] = new Element();
  Object.assign(form.floor, { name: 'floor', min: '15', max: '65', value: '45' });
  Object.assign(form.env, { name: 'env', value: 'outdoors' });
  $('row').content = new Element();
  const doc = Object.assign(new EventTarget(), {
    getElementById: $, querySelector: (name) => $(name), createElement: () => new Element(),
    scrollingElement: new Element(), documentElement: new Element(), activeElement: new Element(), title: '', hidden: false, visibilityState: 'visible',
  });
  const store = new Map(saved ? [['hfs', JSON.stringify(saved)]] : []);
  const win = new EventTarget();
  const asked = []; // the api/ paths asked for
  const globals = {
    document: doc,
    localStorage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)) },
    location: { hash: '', pathname: '/', search: '', href: 'http://example.test/', reload() {} },
    history: { state: null, replaceState() {} },
    matchMedia: () => ({ matches: true }),
    addEventListener: win.addEventListener.bind(win),
    navigator: {},
    isSecureContext: true,
    setInterval: (fn, ms) => schedule(fn, ms, ms),
    setTimeout: (fn, ms) => schedule(fn, Math.max(1, Math.trunc(ms))),
    clearTimeout: (timer) => timers.delete(timer),
    fetch: async (url) => {
      asked.push(url);
      return answer(url);
    },
  };
  const before = Object.fromEntries(Object.keys(globals).map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]));
  for (const [k, value] of Object.entries(globals)) Object.defineProperty(globalThis, k, { value, configurable: true, writable: true });
  t.after(() => {
    mock.timers.reset();
    for (const [k, was] of Object.entries(before)) was ? Object.defineProperty(globalThis, k, was) : delete globalThis[k];
  });
  const events = []; // every hfs: event the page sends
  for (const name of ['update', 'status']) doc.addEventListener(`hfs:${name}`, (e) => events.push([name, e.detail]));
  const settle = () => new Promise((done) => setImmediate(() => setImmediate(done)));
  await import(`../../public/app.js?page=${++opened}`);
  await settle();
  const page = {
    $, doc, win, form, asked, events, store, settle,
    now: () => Date.now(),
    tick: (seconds) => page.advance(seconds * 1000),
    // Run each alarm on its own millisecond, including any set by an earlier one.
    async advance(ms) {
      const end = ran + ms;
      while (ran < end) {
        const next = Math.min(end, ...[...timers].map((timer) => timer.at));
        mock.timers.setTime(Date.now() + next - ran);
        ran = next;
        for (const timer of timers) {
          if (timer.at !== ran) continue;
          if (timer.repeat) timer.at += timer.repeat;
          else timers.delete(timer);
          timer.fn();
        }
        await settle();
      }
    },
    // The device's clock is set `ms` on, or back, with no time going by. A sleeping device's goes on like that.
    setClock(ms) { mock.timers.setTime(Date.now() + ms); },
    async change(name, value) {
      form[name].value = value;
      for (const type of ['input', 'change']) {
        const e = new Event(type);
        Object.defineProperty(e, 'target', { value: form[name] });
        form.dispatchEvent(e);
      }
      await settle();
    },
    async show(visible) {
      doc.hidden = !visible;
      doc.visibilityState = visible ? 'visible' : 'hidden';
      doc.dispatchEvent(new Event('visibilitychange'));
      await settle();
    },
    send: async (name, detail) => {
      doc.dispatchEvent(new CustomEvent(name, { detail }));
      await settle();
    },
    // The banner: its state, word, count and lines, and the slim bar's count and note and the title.
    said: () => ({ state: $('status').className, word: $('status').querySelector('.word').textContent, count: $('status').querySelector('.count').textContent, what: $('what').textContent, then: $('then').textContent, bar: $('bar').querySelector('.count').textContent, note: $('bar').querySelector('.note').textContent, title: doc.title }),
  };
  return page;
}

// A set with no runway near it, and a row for a jet `km` south of it flying north at 250 kt.
export const SITE = { name: 'Set', lat: 34, lon: -118, elevM: 0, runways: [] };
export const saved = (more = {}) => ({ v: 2, q: '34, -118', env: 'outdoors', floor: '45', site: { ...SITE, ...more } });
export const jet = (km, more = {}) => ({ hex: 'aaa111', flight: 'TST1', t: 'B738', category: 'A3', lat: 34 - km / 111.195, lon: -118, alt_baro: 3000, gs: 250, track: 0, seen_pos: 0, ...more });
export const sky = (ac = [], more = {}) => Response.json({ source: 'api.adsb.lol', ac, age: 0, every: 10, weather: null, ...more });
