// The drawings (/api/entries/<id>.svg) and share pictures (/api/share/…png),
// answered from this location's cache; a miss is passed on to the site's
// Worker (fetch(request) reaches it through its custom domain) and kept here
// for as long as its Cache-Control allows. Both are the same for everyone
// and change only with their path, so origin + path is the key. The query
// string is left out of it on purpose: neither route reads one (worker/index.js
// route()), so a cache-buster like ?r=N must not turn every request into a miss.

export default {
  async fetch(request, env, ctx) {
    if (request.method !== 'GET') return fetch(request);
    const cache = caches.default;
    const url = new URL(request.url);
    const key = new Request(url.origin + url.pathname, { method: 'GET' });
    // The cache cuts a byte range (Discord asks for one) from its whole copy.
    const range = request.headers.get('Range');
    const ask = range ? new Request(key, { headers: { Range: range } }) : key;
    const hit = await cache.match(ask);
    if (hit) return hit;
    // A video asked for by byte range (Discord does) is fetched whole on a
    // miss and kept, so the next range is cut from this location's copy.
    const whole = url.pathname.endsWith('.mp4') && request.headers.has('Range');
    const response = await fetch(whole ? new Request(request, { headers: stripRange(request.headers) }) : request);
    if (response.status === 200 && /\bpublic\b/.test(response.headers.get('Cache-Control') ?? '')) {
      const put = cache.put(key, response.clone()).catch(() => {});
      if (!whole) ctx.waitUntil(put);
      else {
        // Kept before the range is cut from it.
        await put;
        const kept = await cache.match(ask);
        if (kept) return kept;
      }
    }
    return whole && response.status === 200 ? fetch(request) : response;
  },
};

function stripRange(headers) {
  const copy = new Headers(headers);
  copy.delete('Range');
  return copy;
}
