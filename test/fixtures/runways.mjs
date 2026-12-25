// Loaded after a test's own fetch stand-in: the runway table (server.js) never comes from the network
// in a test, and is never counted as one of its calls. TEST_RUNWAYS is the CSV to answer with (one with
// no runways if not given), or 'own' to leave it to the test's stand-in.
// Weather is absent unless a test explicitly supplies its own forecast stand-in.
const NONE = 'id,airport_ref,airport_ident,length_ft,width_ft,surface,lighted,closed,le_ident,le_latitude_deg,le_longitude_deg,le_elevation_ft,le_heading_degT,le_displaced_threshold_ft,he_ident,he_latitude_deg,he_longitude_deg,he_elevation_ft\n';
const fetch = globalThis.fetch;
globalThis.fetch = (url, options) => String(url).includes('/v1/forecast') && process.env.TEST_WEATHER !== '1' ? Promise.resolve(Response.json({})) : (String(url).includes('ourairports') && process.env.TEST_RUNWAYS !== 'own' ? Promise.resolve(new Response(process.env.TEST_RUNWAYS ?? NONE)) : fetch(url, options));
