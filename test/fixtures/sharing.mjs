// A browser's tabs share local storage and one exclusive lock. Grant immediately,
// but hold the lock until the promise returned by the callback settles.
export function sharingBrowser(initial = []) {
  let saved = JSON.stringify(initial);
  let holder;
  const faults = [];
  return {
    faults,
    get times() { return JSON.parse(saved); },
    tab() {
      const tab = {};
      function check(key) {
        if (holder !== tab || key !== 'hfs:noise-hour') faults.push('storage outside the lock');
      }
      const storage = {
        getItem(key) { check(key); return saved; },
        setItem(key, value) {
          check(key);
          if (JSON.parse(value).length > 7200) faults.push('too many reservations');
          saved = value;
        },
      };
      const locks = {
        async request(name, options, callback) {
          if (name !== 'hfs:noise-hour' || !options.ifAvailable || (options.mode ?? 'exclusive') !== 'exclusive') faults.push('lock options');
          if (holder) return callback(null);
          holder = tab;
          try { await callback({ name }); }
          finally { holder = null; }
        },
      };
      return { storage, locks };
    },
  };
}
