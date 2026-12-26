// The page's first script. It imports nothing, so it runs even when another script fails to load (a
// network error, or a browser holding an old copy). If the page has not started a few seconds after
// loading, the banner says so, with the browser's own error, instead of keeping its placeholder.
let error = '';
// Capturing: a script that fails to load fires its error on its own element, and it does not bubble.
// So does a map tile, which says nothing about the page's own files.
addEventListener('error', (e) => (error ||= e.message || (e.target?.tagName === 'SCRIPT' ? `${e.target.src.split('/').pop()} did not load.` : '')), true);
addEventListener('load', () => setTimeout(() => {
  const started = 'started' in document.documentElement.dataset;
  // A file that arrived cut short but looked whole is kept by the browser as long as the release lasts,
  // so a reload would run it again: fetch every file again, past the browser's copy, for that reload.
  if (error || !started) for (const { name } of performance.getEntriesByType('resource')) if (name.includes('/r/')) fetch(name, { cache: 'reload' }).catch(() => {});
  if (started) return;
  document.getElementById('status').dataset.stale = '';
  document.getElementById('word').textContent = "Didn't load";
  document.getElementById('then').textContent = `Reload the page.${error ? ` ${error}` : ''}`;
}, 6000));

// Some browsers scale container units twice at page zoom. Size even the failure message from the
// banner's width in CSS pixels, before zoom. Write on the next frame as the type can change its height.
new ResizeObserver(([{ target, contentRect }]) => {
  requestAnimationFrame(() => target.style.setProperty('--banner-unit', `${contentRect.width / 100}px`));
}).observe(document.getElementById('status'));
