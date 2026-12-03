// www.vectorbench.ai is not a second copy of the site: every request is sent
// to the same path and query string on vectorbench.ai.

const APEX = 'https://vectorbench.ai';

export default {
  fetch(request) {
    const { pathname, search } = new URL(request.url);
    // A 301 lets browsers turn a POST into a GET, which would drop the body
    // without anyone noticing. A 308 makes them repeat the request as it was.
    const status = request.method === 'GET' || request.method === 'HEAD' ? 301 : 308;
    return new Response(null, {
      status,
      headers: {
        Location: APEX + pathname + search,
        // An hour, not forever: browsers hold a permanent redirect for as
        // long as they are allowed to, and this keeps a mistake fixable.
        'Cache-Control': 'public, max-age=3600',
        // The same policy the site sends, so a browser that only ever
        // visits www still learns to use HTTPS for every subdomain.
        'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
      },
    });
  },
};
