// Fetches a share link's page, then every picture and video its preview tags
// name, from beside Discord's servers (wrangler.jsonc). Each answer is read to
// the end so the caches on the way finish keeping it. Answers with what it
// found, for the site's Worker to log: where it ran, and what was already warm.

const SITE = 'https://vectorbench.ai';
const CODE = /^\d{10}$/;
const UA = 'Mozilla/5.0 (compatible; VectorBench-warm/1.0; +https://vectorbench.ai)';
// The preview tags whose addresses a link preview fetches next.
const MEDIA_TAG = /<meta\s+(?:property|name)="(?:og:image|og:video|twitter:image)"\s+content="([^"]+)"/g;

const unescape = (text) => text.replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>');

/** One fetch, read to the end: its path, status, cache status and the Cloudflare location that answered. */
async function get(fetcher, address) {
  const response = await fetcher(address, { headers: { 'User-Agent': UA }, redirect: 'manual' });
  const body = await response.arrayBuffer();
  return {
    path: new URL(address).pathname,
    status: response.status,
    cache: response.headers.get('cf-cache-status'),
    colo: response.headers.get('cf-ray')?.split('-')[1] ?? null,
    bytes: body.byteLength,
    text: response.headers.get('Content-Type')?.startsWith('text/html') ? new TextDecoder().decode(body) : null,
  };
}

/** The share page for `code`, then its pictures and video, all at once. */
export async function warm(code, fetcher = fetch) {
  if (!CODE.test(code)) return { error: 'not a share code' };
  const { text, ...page } = await get(fetcher, `${SITE}/s/${code}`);
  const media = [];
  if (page.status === 200 && text) {
    const addresses = new Set([...text.matchAll(MEDIA_TAG)].map((match) => unescape(match[1])).filter((address) => address.startsWith(`${SITE}/api/share/`)));
    for (const result of await Promise.allSettled([...addresses].map((address) => get(fetcher, address)))) {
      media.push(result.status === 'fulfilled' ? (({ text: _, ...rest }) => rest)(result.value) : { error: String(result.reason) });
    }
  }
  return { code, page, media };
}

export default {
  async fetch(request) {
    const code = new URL(request.url).pathname.slice(1);
    if (request.method !== 'POST' || !CODE.test(code)) return new Response(null, { status: 404 });
    return Response.json(await warm(code));
  },
};
