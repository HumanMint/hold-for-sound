import test from 'node:test';
import assert from 'node:assert/strict';

test('a page that did not start, or had a script error, fetches its own files again past the browser\'s copy', async () => {
  const on = {};
  const words = { status: { dataset: {} }, word: {}, then: {} };
  const fetched = [];
  const dataset = {};
  Object.assign(globalThis, {
    addEventListener: (name, run) => (on[name] = run),
    document: { documentElement: { dataset }, getElementById: (id) => words[id] },
    fetch: async (url, { cache }) => { fetched.push([url, cache]); throw new Error('offline'); },
  });
  performance.getEntriesByType = () => [{ name: 'https://example.test/r/0123456789ab/app.js' }, { name: 'https://example.test/api/log' }];
  const wait = globalThis.setTimeout;
  globalThis.setTimeout = (run) => run(); // the 6 s
  try {
    await import('../public/boot.js');
    dataset.started = '';
    on.error({ target: { tagName: 'IMG', src: 'https://tiles.example/1/2/3.png' } });
    on.load();
    assert.deepEqual(fetched, [], 'a page that started cleanly downloads nothing twice');
    const again = ['https://example.test/r/0123456789ab/app.js', 'reload'];
    on.error({ message: 'Unexpected end of input' });
    on.load();
    assert.deepEqual(fetched, [again]);
    assert.deepEqual(words.word, {}, 'the banner is left to a page that started');
    assert.equal('stale' in words.status.dataset, false);
    delete dataset.started;
    on.load();
    assert.deepEqual(fetched, [again, again]);
    assert.equal(words.word.textContent, "Didn't load");
    assert.equal('stale' in words.status.dataset, true, 'show the reload instruction in the no-data banner');
    assert.equal(words.then.textContent, 'Reload the page. Unexpected end of input');
  } finally { globalThis.setTimeout = wait; }
});
