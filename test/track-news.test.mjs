// The news tracker (worker/track-news.js): the labs' feeds, sitemaps,
// changelogs and models pages, each stood in for by a trimmed copy of what the
// real one answered a Worker on 10 Dec 2026 (test/fixtures/track-news/).

import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { test } from 'node:test';
import { openLocalD1 } from '../scripts/local-d1.mjs';
import { recordSignals, runTrackers } from '../worker/signals.js';
import { MAX_NEW, SENDERS, SOURCES, check, checkMailbox, checkSources, htmlToMarkdown, modelsIn, pageDetails, parseChangelog, parseFeed, parseUrls, readIssue, senderOf } from '../worker/track-news.js';

const DIR = new URL('./fixtures/track-news/', import.meta.url);
const FILES = readdirSync(DIR);
const fixture = (name) => readFileSync(new URL(FILES.find((file) => file.startsWith(`${name}.`)), DIR), 'utf8');
const source = (name) => SOURCES.find((one) => one.name === name);
const NOW = Date.parse('2026-12-10T12:00:00Z');
const MINUTE = 60_000;

/** A stand-in `t`: pages by URL (a body, { status, body, headers } or a function), notes in memory. */
function fake(pages = {}) {
  const state = new Map();
  const calls = [];
  const announced = [];
  const t = {
    fetcher: async (url, init) => {
      calls.push({ url: String(url), headers: init?.headers ?? {} });
      let page = pages[url];
      if (typeof page === 'function') page = page(init);
      if (page === undefined) return new Response('not found', { status: 404 });
      if (page instanceof Error) throw page;
      return typeof page === 'string' ? new Response(page) : new Response(page.status === 304 ? null : (page.body ?? ''), { status: page.status ?? 200, headers: page.headers ?? {} });
    },
    getState: async (key) => (state.has(key) ? JSON.parse(state.get(key)) : null),
    setState: async (key, value) => void state.set(key, JSON.stringify(value)),
    announce: async (ids) => void announced.push(...ids),
    confirm: async () => {},
    withdraw: async () => {},
  };
  return { t, pages, state, calls, announced };
}

/** Runs one source at a time, a cadence apart, so every run asks it. */
function runner(name, pages) {
  const one = source(name);
  const f = fake(pages);
  let at = NOW - 100 * one.every * MINUTE;
  return { ...f, one, run: (when) => checkSources([one], f.t, (at = when ?? at + one.every * MINUTE)), last: () => at };
}

const withoutFirst = (body, pattern) => body.replace(pattern, '');
const FIRST_ITEM = /<(item|entry)(?:\s[^>]*)?>[\s\S]*?<\/\1>/;

/* Every source ------------------------------------------------------------------- */

test('every source has a name of its own, an https address, and a fixture its parser reads', () => {
  assert.equal(new Set(SOURCES.map((one) => one.name)).size, SOURCES.length);
  for (const one of SOURCES) {
    assert.match(one.url, /^https:\/\//, one.name);
    assert.ok(one.every >= 2 && one.every <= 15, one.name);
    const body = fixture(one.name);
    let items;
    if (one.type === 'rss') items = parseFeed(body, one).items;
    else if (one.type === 'changelog') items = parseChangelog(body, one, NOW);
    else if (one.type === 'models') items = one.ids(body);
    else items = parseUrls(body, one).items;
    assert.ok(items.length > 0, `${one.name} reads nothing from its fixture`);
    if (one.type !== 'models') for (const item of items) assert.ok(item.key && (one.type === 'sitemap' || item.subject), `${one.name}: ${JSON.stringify(item).slice(0, 200)}`);
  }
  // No Chinese lab is watched.
  assert.ok(!SOURCES.some((one) => /deepseek|qwen|moonshot|kimi|zhipu|minimax|alibaba/i.test(`${one.name} ${one.lab} ${one.url}`)));
});

test('the first look at every source records a baseline and reports nothing', async () => {
  const pages = Object.fromEntries(SOURCES.map((one) => [one.url, fixture(one.name)]));
  const f = fake(pages);
  // Twenty sources a run: the rest wait their turn.
  assert.deepEqual(await checkSources(SOURCES, f.t, NOW), []);
  assert.equal(f.calls.length, 20);
  assert.deepEqual(await checkSources(SOURCES, f.t, NOW + 2 * MINUTE), []);
  assert.deepEqual(await checkSources(SOURCES, f.t, NOW + 4 * MINUTE), []);
  for (const one of SOURCES) assert.ok(JSON.parse(f.state.get(`seen:${one.name}`)).keys.length >= 0, one.name);
  assert.equal([...f.state.keys()].filter((key) => key.startsWith('seen:')).length, SOURCES.length);
  assert.deepEqual(f.announced, []);
});

/* Feeds ---------------------------------------------------------------------------- */

test('a feed: one new entry is one announcement, told once', async () => {
  const full = fixture('openai-news');
  const r = runner('openai-news', { 'https://openai.com/news/rss.xml': withoutFirst(full, FIRST_ITEM) });
  assert.deepEqual(await r.run(NOW - 4 * MINUTE), []);
  r.pages['https://openai.com/news/rss.xml'] = full;
  const rows = await r.run(NOW);
  assert.equal(rows.length, 1);
  assert.deepEqual(
    { ...rows[0], data: { ...rows[0].data, text: rows[0].data.text.slice(0, 40) } },
    {
      kind: 'announcement',
      lab: 'OpenAI',
      subject: 'OpenAI and Moonshot partner to introduce earlier interventions to help prevent violence-related harm',
      url: 'https://openai.com/index/violence-interventions-in-chatgpt',
      ref: 'openai-news:https://openai.com/index/violence-interventions-in-chatgpt',
      data: { source: 'openai-news', text: 'Learn how OpenAI and Moonshot are streng', picture: null, models: [], published_at: '2026-12-09T18:00:00.000Z' },
    },
  );
  assert.ok(!('confirmed' in rows[0]) && !('sighting' in rows[0]));
  assert.deepEqual(await r.run(), []);
});

test('a feed: a 304, a failure and a page that is not a feed change nothing', async () => {
  const url = 'https://deepmind.google/blog/rss.xml';
  const full = fixture('deepmind-blog');
  const r = runner('deepmind-blog', { [url]: { body: withoutFirst(full, FIRST_ITEM), headers: { etag: '"v1"', 'last-modified': 'Tue, 08 Dec 2026 14:00:00 GMT' } } });
  assert.deepEqual(await r.run(), []);
  const seen = r.state.get('seen:deepmind-blog');
  // The next ask carries the validators; a 304 is the common answer.
  r.pages[url] = (init) => (init.headers['If-None-Match'] === '"v1"' && init.headers['If-Modified-Since'] ? { status: 304 } : { status: 500 });
  assert.deepEqual(await r.run(), []);
  assert.equal(r.calls.at(-1).headers['If-None-Match'], '"v1"');
  assert.equal(JSON.parse(r.state.get('meta'))['deepmind-blog'].fails, 0);
  for (const broken of [{ status: 503, body: 'down' }, { status: 403, body: '<html>Just a moment...</html>' }, '<!DOCTYPE html><html><body>Sign in</body></html>', '<?xml version="1.0"?><rss><channel></channel></rss>', new Error('timed out')]) {
    r.pages[url] = broken;
    assert.deepEqual(await r.run(), []);
    assert.equal(r.state.get('seen:deepmind-blog'), seen);
  }
  assert.equal(JSON.parse(r.state.get('meta'))['deepmind-blog'].fails, 5);
  // Back again, with the entry that was missing: only that one is new. It comes with a title alone, so its page is opened.
  r.pages[url] = full;
  r.pages['https://deepmind.google/blog/nano-banana-3-brings-precise-creative-control-to-your-images/'] =
    '<html><head><meta property=og:title content="Nano Banana 3"><meta property=og:image content=https://lh3.googleusercontent.com/nb3.png><meta name=description content="Precise creative control, with gemini-nano-banana-3 in the API."></head><body><article><h1>Nano Banana 3</h1><p>Today we are releasing Nano Banana 3.</p></article></body></html>';
  const rows = await r.run(NOW);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].subject, 'Nano Banana 3 brings precise creative control to your images');
  assert.equal(rows[0].data.text, 'Precise creative control, with gemini-nano-banana-3 in the API. Today we are releasing Nano Banana 3.');
  assert.equal(rows[0].data.picture, 'https://lh3.googleusercontent.com/nb3.png');
  assert.deepEqual(rows[0].data.models, ['gemini-nano-banana-3', 'Nano Banana 3']);
  assert.ok(r.announced.includes('gemini-nano-banana-3') && r.announced.includes('nano-banana-3'));
});

test('a feed re-rendered with the same entries reports nothing', async () => {
  const url = 'https://mistral.ai/news/rss';
  const full = fixture('mistral-news');
  const r = runner('mistral-news', { [url]: full });
  assert.deepEqual(await r.run(), []);
  const items = full.match(/<item>[\s\S]*?<\/item>/g);
  const again = `<?xml version="1.0" encoding="UTF-8"?>\n<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">\n<channel>\n<title>Mistral AI | News</title>\n${[...items]
    .reverse()
    .map((item) => item.replace(/<title>([^<]*)<\/title>/, '\n  <title><![CDATA[$1]]></title>\n').replace(/<description>[^<]*<\/description>/, '<description>Rewritten.</description>'))
    .join('\n\n')}\n</channel>\n</rss>`;
  assert.notEqual(again, full);
  r.pages[url] = again;
  assert.deepEqual(await r.run(), []);
  assert.equal(JSON.parse(r.state.get('seen:mistral-news')).keys.length, items.length);
});

test('a feed: an old entry that appears late is dropped; a flood is the site moving, not news', async () => {
  const url = 'https://openrouter.ai/blog/feed.xml';
  const full = fixture('openrouter-blog');
  const r = runner('openrouter-blog', { [url]: full });
  assert.deepEqual(await r.run(NOW - 4 * MINUTE), []);
  const entry = (n, date, title = `Post ${n}`) => `<item><title>${title}</title><link>https://openrouter.ai/blog/post-${n}/</link><guid isPermaLink="true">https://openrouter.ai/blog/post-${n}/</guid><description>About post ${n}.</description><pubDate>${date}</pubDate></item>`;
  const add = (items) => full.replace('<item>', `${items.join('')}<item>`);
  // Dated a week ago, and one about a Chinese lab's model: neither is told, now or later.
  r.pages[url] = add([entry(1, 'Thu, 03 Dec 2026 00:00:00 GMT'), entry(2, 'Thu, 10 Dec 2026 09:00:00 GMT', 'DeepSeek V4.1 is live on OpenRouter'), entry(3, 'Thu, 10 Dec 2026 10:00:00 GMT')]);
  const rows = await r.run(NOW);
  assert.deepEqual(rows.map((row) => row.subject), ['Post 3']);
  assert.deepEqual(await r.run(), []);
  r.pages[url] = add(Array.from({ length: MAX_NEW + 1 }, (_, n) => entry(100 + n, 'Thu, 10 Dec 2026 11:00:00 GMT')));
  assert.deepEqual(await r.run(), []);
  assert.deepEqual(await r.run(), []);
});

test('release notes that grow through the day: each note is told once, with its heading', async () => {
  const url = source('agent-platform-release-notes').url;
  const full = fixture('agent-platform-release-notes');
  const r = runner('agent-platform-release-notes', { [url]: withoutFirst(full, FIRST_ITEM) });
  assert.deepEqual(await r.run(NOW - 4 * MINUTE), []);
  r.pages[url] = full;
  const rows = await r.run(NOW);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].lab, 'Google');
  assert.equal(rows[0].url, 'https://docs.cloud.google.com/gemini-enterprise-agent-platform/release-notes#December_09_2026');
  assert.match(rows[0].subject, /^Verify AI is generally available/);
  assert.match(rows[0].data.text, /^Feature: Verify AI is generally available \(GA\) in the Gemini platform/);
  assert.equal(rows[0].data.published_at, '2026-12-09');
  // A second note under the same day, later on.
  r.pages[url] = full.replace('<content type="html"><![CDATA[', '<content type="html"><![CDATA[<h3>Announcement</h3>\n<p><strong>Gemini 4 Argon is in preview</strong></p>\n<p>Use <code>gemini-4-argon-preview</code> on the global endpoint.</p>\n');
  const more = await r.run();
  assert.deepEqual(more.map((row) => row.subject), ['Gemini 4 Argon is in preview']);
  assert.deepEqual(more[0].data.models, ['gemini-4-argon-preview', 'Gemini 4 Argon']);
  assert.ok(r.announced.includes('gemini-4-argon-preview') && r.announced.includes('gemini-4-argon'));
});

test('a company-wide feed keeps only its AI entries', () => {
  const { count, items } = parseFeed(fixture('meta-newsroom'), source('meta-newsroom'));
  assert.ok(count > items.length);
  assert.deepEqual(items.map((item) => item.subject), ['Meet Muse: Your Personal AI Agent, Now in the EU']);
  assert.match(items[0].picture, /^https:\/\/about\.fb\.com\/wp-content\//);
});

/* Sitemaps and index pages --------------------------------------------------------- */

const urlBlock = (loc, lastmod) => `<url>\n<loc>${loc}</loc>\n${lastmod ? `<lastmod>${lastmod}</lastmod>\n` : ''}</url>\n`;

test('a sitemap: a new page is fetched and told with its title, text and picture; noise is not', async () => {
  const url = 'https://www.anthropic.com/sitemap.xml';
  const base = fixture('anthropic-sitemap');
  const r = runner('anthropic-sitemap', { [url]: base });
  assert.deepEqual(await r.run(NOW - 4 * MINUTE), []);
  assert.equal(r.calls.length, 1);
  const add = (blocks) => base.replace('</urlset>', `${blocks.join('')}</urlset>`);
  r.pages[url] = add([
    urlBlock('https://www.anthropic.com/news/claude-opus-5-5', '2026-12-10T10:00:00.000Z'),
    urlBlock('https://www.anthropic.com/legal/new-terms', '2026-12-10T10:00:00.000Z'),
    urlBlock('https://www.anthropic.com/careers/new-role', '2026-12-10T10:00:00.000Z'),
    urlBlock('https://www.anthropic.com/fr/news/claude-opus-5-5', '2026-12-10T10:00:00.000Z'),
    urlBlock('https://www.anthropic.com/news/an-old-post-moved-here', '2026-03-01T10:00:00.000Z'),
  ]);
  r.pages['https://www.anthropic.com/news/claude-opus-5-5'] = fixture('page-anthropic');
  const rows = await r.run(NOW);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].subject, 'Introducing Claude Opus 5.5');
  assert.equal(rows[0].url, 'https://www.anthropic.com/news/claude-opus-5-5');
  assert.equal(rows[0].ref, 'anthropic-sitemap:https://www.anthropic.com/news/claude-opus-5-5');
  assert.match(rows[0].data.text, /^Claude Opus 5\.5 leads in agentic coding and knowledge work, and costs 40% less to run than Opus 5 on typical workloads\. September 22, 2026 We’re introducing Claude Opus 5\.5/);
  assert.ok(rows[0].data.text.length <= 600);
  assert.equal(rows[0].data.picture, 'https://assets.claude.com/f4d37a1d1f582f53f4e89440062b649b6273a093.jpg');
  assert.ok(rows[0].data.models.includes('Claude Opus 5.5'));
  assert.equal(rows[0].data.source, 'anthropic-sitemap');
  // "Claude Opus 5.5" is claude-opus-5-5 on the API: a sighting of it stops being held.
  assert.ok(r.announced.includes('claude-opus-5-5'));
  // Only the one page was opened.
  assert.deepEqual(r.calls.map((call) => call.url).filter((one) => one !== url), ['https://www.anthropic.com/news/claude-opus-5-5']);
  assert.deepEqual(await r.run(), []);
});

test('a sitemap: a page that will not open is tried again, then told by its address', async () => {
  const url = 'https://spacexsi.com/sitemap.xml';
  const base = fixture('xai-sitemap');
  const r = runner('xai-sitemap', { [url]: base });
  assert.deepEqual(await r.run(NOW - 4 * MINUTE), []);
  r.pages[url] = base.replace('</urlset>', `${urlBlock('https://spacexsi.com/news/grok-5')}</urlset>`);
  assert.deepEqual(await r.run(NOW), []);
  r.pages['https://spacexsi.com/news/grok-5'] = fixture('page-xai').replaceAll('Grok 4.7', 'Grok 5').replace('grok-4-7.png', 'grok-5.png');
  const rows = await r.run();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].lab, 'xAI');
  assert.equal(rows[0].subject, 'Introducing Grok 5');
  assert.equal(rows[0].data.picture, 'https://spacexsi.com/images/news-covers/og/grok-5.png');
  assert.deepEqual(rows[0].data.models, ['Grok 5']);
  assert.ok(r.announced.includes('grok-5'));
  assert.deepEqual(await r.run(), []);
  // One that never opens is given three goes.
  r.pages[url] = r.pages[url].replace('</urlset>', `${urlBlock('https://spacexsi.com/news/colossus-3')}</urlset>`);
  assert.deepEqual(await r.run(), []);
  assert.deepEqual(await r.run(), []);
  const told = await r.run();
  assert.deepEqual(told.map((row) => [row.subject, row.url, row.data.text]), [['Colossus 3', 'https://spacexsi.com/news/colossus-3', '']]);
  assert.deepEqual(await r.run(), []);
});

test('a sitemap that loses most of its pages, or is not one, changes nothing', async () => {
  const url = 'https://deepmind.google/sitemap.xml';
  const base = fixture('deepmind-sitemap');
  const r = runner('deepmind-sitemap', { [url]: base });
  assert.deepEqual(await r.run(), []);
  const seen = r.state.get('seen:deepmind-sitemap');
  const blocks = base.match(/<url>[\s\S]*?<\/url>/g);
  for (const broken of ['<html><body>Access denied</body></html>', base.replace(/<url>[\s\S]*<\/url>/, blocks.slice(0, 3).join('')), '<?xml version="1.0"?><urlset></urlset>']) {
    r.pages[url] = broken;
    assert.deepEqual(await r.run(), []);
    assert.equal(r.state.get('seen:deepmind-sitemap'), seen);
  }
  // Whole again, in another order and another shape: still nothing.
  r.pages[url] = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${[...blocks].reverse().map((block) => block.replace(/<loc>([^<]*)<\/loc>/, '\n  <loc>\n    $1\n  </loc>\n')).join('\n')}\n</urlset>`;
  assert.deepEqual(await r.run(), []);
});

test('an index page and an llms.txt are read for their links', async () => {
  const blog = parseUrls(fixture('meta-ai-blog'), source('meta-ai-blog'));
  assert.ok(blog.items.length >= 5);
  assert.ok(blog.items.every((item) => /^https:\/\/ai\.meta\.com\/blog\/[a-z0-9-]+$/.test(item.url)));
  assert.equal(blog.items[0].url, 'https://ai.meta.com/blog/introducing-muse-spark-meta-model-api');
  // Mistral's llms.txt lists its own text copies; the public page is told, the text copy is read.
  const url = 'https://docs.mistral.ai/llms.txt';
  const base = fixture('mistral-docs');
  const r = runner('mistral-docs', { [url]: base });
  assert.deepEqual(await r.run(), []);
  r.pages[url] = `${base}- [Mistral Large 5](/llms/models/mistral-large-5-0/llms.txt): Our next flagship.\n`;
  r.pages['https://docs.mistral.ai/llms/models/mistral-large-5-0/llms.txt'] = '# Mistral Large 5\n\nSource: /models/mistral-large-5-0\n\n> v26.12 · `mistral-large-5-0`\n\nOur most capable model yet.\n';
  const rows = await r.run();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].subject, 'Mistral Large 5');
  assert.equal(rows[0].url, 'https://docs.mistral.ai/models/mistral-large-5-0');
  assert.match(rows[0].data.text, /Our most capable model yet\.$/);
  assert.deepEqual(rows[0].data.models, ['mistral-large-5-0', 'Mistral Large 5']);
  assert.ok(r.announced.includes('mistral-large-5-0'));
});

test('a page says what it is: title, description, opening text, picture, date', () => {
  const page = pageDetails(fixture('page-claude-changelog'));
  assert.equal(page.title, 'IP Allowlist API is now available in beta');
  assert.match(page.text, /^Claude Enterprise and Claude Console organizations can now manage their IP allowlist with the Admin API, in beta\./);
  assert.match(page.picture, /^https:\/\/assets\.claude\.com\/.+&w=2400&h=1260&fit=crop$/);
  const meta = pageDetails(fixture('page-meta'));
  assert.equal(meta.title, 'Introducing Muse Spark 1.1');
  assert.match(meta.text, /Muse Spark 1\.1/);
  const bare = pageDetails('<html><head><title>Grok 5 | SpaceXSI</title><script type="application/ld+json">{"datePublished":"2026-12-10T08:00:00Z"}</script></head><body><nav>Menu</nav><main><h1>Grok 5</h1><p>It is here.</p></main><footer>Legal</footer></body></html>');
  assert.deepEqual(bare, { title: 'Grok 5', text: 'It is here.', picture: null, published: '2026-12-10T08:00:00.000Z' });
  assert.deepEqual(pageDetails(fixture('page-mistral')).title, 'Workflows SDK v4');
});

/* Changelogs ------------------------------------------------------------------------ */

test('a changelog: a new dated entry is told with its anchor, its own text and its models', async () => {
  const url = 'https://aistudio.google.com/docs/changelog.md';
  const full = fixture('gemini-changelog');
  const first = full.slice(full.indexOf('## December 8, 2026'), full.indexOf('## December 4, 2026'));
  const r = runner('gemini-changelog', { [url]: full.replace(first, '') });
  assert.deepEqual(await r.run(Date.parse('2026-12-08T17:58:00Z')), []);
  r.pages[url] = full;
  const rows = await r.run(Date.parse('2026-12-08T18:00:00Z'));
  assert.ok(rows.length >= 2);
  const ga = rows.find((row) => /Nano Banana 3/.test(row.subject));
  assert.equal(ga.subject, 'Gemini Nano Banana 3 (gemini-nano-banana-3) generally available (GA)');
  assert.equal(ga.url, 'https://aistudio.google.com/docs/changelog#12-08-2026');
  assert.equal(ga.ref, 'gemini-changelog:2026-12-08|gemininanobanana3gemininanobanana3generallyavailablega');
  assert.match(ga.data.text, /^Released Gemini Nano Banana 3 \(gemini-nano-banana-3\) on the paid tier \(no Free tier\) for image generation and editing/);
  assert.equal(ga.data.published_at, '2026-12-08');
  assert.equal(ga.data.picture, null);
  assert.equal(ga.data.models[0], 'gemini-nano-banana-3');
  assert.ok(r.announced.includes('gemini-nano-banana-3'));
  assert.equal(rows[0].subject, 'Managed Agents Dashboard in Google AI Studio');
  assert.deepEqual(await r.run(), []);
  // The same entries, re-wrapped and with other markup around them: nothing.
  r.pages[url] = full.replace(/\n {4}(?=\S)/g, ' ').replace('# Release notes', '# Changelog\n\n<Note>Now with a new look.</Note>').replace(/  \{% id="[^"]+" %\}/g, '');
  assert.notEqual(r.pages[url], full);
  assert.deepEqual(await r.run(), []);
  // An entry dated weeks ago that shows up late is not news.
  r.pages[url] = full.replace('## November 19, 2026', '## November 20, 2026\n\n*   **Backfilled note**: Something we forgot to list.\n\n## November 19, 2026');
  assert.deepEqual(await r.run(), []);
  // A page cut short is a broken page.
  const seen = r.state.get('seen:gemini-changelog');
  r.pages[url] = `# Release notes\n\n## December 9, 2026\n\n*   **Only this**: and nothing else.\n`;
  assert.deepEqual(await r.run(), []);
  assert.equal(r.state.get('seen:gemini-changelog'), seen);
});

test('a changelog: OpenAI heads an entry with its tags; the ids in them are announced', async () => {
  const one = source('openai-changelog');
  const full = fixture('openai-changelog');
  const entries = parseChangelog(full, one, NOW);
  assert.equal(entries[0].subject, 'Released OpenAI Java SDK 5.0 with improved extensibility, updated runtime dependencies, a standalone Responses API package, and removal of retired APIs.');
  assert.equal(entries[0].at, '2026-12-06');
  const r = runner('openai-changelog', { [one.url]: full });
  assert.deepEqual(await r.run(NOW - 2 * MINUTE), []);
  r.pages[one.url] = full.replace('### Dec 6', '### Dec 10\n\nFeature · Model: gpt-6.3-sol · Model: gpt-6.3-sol-2026-12-10 · API: v1/responses\n\nReleased [GPT-6.3 Sol](https://developers.openai.com/api/docs/models/gpt-6.3-sol), our new go-to model. It replaces GPT-6.2 Sol as the default.\n\n### Dec 6');
  const rows = await r.run(NOW);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].subject, 'Released GPT-6.3 Sol, our new go-to model.');
  assert.equal(rows[0].url, 'https://developers.openai.com/api/docs/changelog');
  assert.equal(rows[0].data.text, 'Released GPT-6.3 Sol, our new go-to model. It replaces GPT-6.2 Sol as the default.');
  assert.deepEqual(rows[0].data.models, ['gpt-6.3-sol', 'gpt-6.3-sol-2026-12-10', 'GPT-6.2 Sol']);
  assert.equal(rows[0].data.published_at, '2026-12-10');
  for (const id of ['gpt-6.3-sol', 'gpt-6.3-sol-2026-12-10', 'gpt-6-3-sol']) assert.ok(r.announced.includes(id), id);
});

test('changelogs in their other shapes: bullets, months, a list of links, HTML', async () => {
  const anthropic = parseChangelog(fixture('anthropic-changelog'), source('anthropic-changelog'), NOW);
  assert.equal(anthropic[0].subject, 'We’ve added permission policies to custom tools in Claude Managed Agents.');
  assert.equal(anthropic[0].url, 'https://platform.claude.com/docs/en/release-notes/overview#december-9-2026');
  assert.ok(anthropic.filter((entry) => entry.at === '2026-12-09').length > 3);

  // xAI heads its notes by month: an entry is its title under the month.
  const xai = parseChangelog(fixture('xai-changelog'), source('xai-changelog'), NOW);
  assert.deepEqual([xai[0].key, xai[0].subject, xai[0].at], ['2026-11|grokbuild01endoflife', 'grok-build-0.1 end of life', '2026-11']);
  assert.equal(xai.find((entry) => entry.subject === 'Grok 4.7').at, '2026-09');
  const url = source('xai-changelog').url;
  const r = runner('xai-changelog', { [url]: fixture('xai-changelog') });
  assert.deepEqual(await r.run(NOW - 4 * MINUTE), []);
  r.pages[url] = fixture('xai-changelog').replace('## November', '## December\n\n### Grok 5\n\n`grok-5` is now available on the API.\n\n## November\n\n### A late note\n\nForgotten until now.');
  const rows = await r.run(NOW);
  assert.deepEqual(rows.map((row) => [row.subject, row.url, row.data.published_at, row.data.models]), [['Grok 5', 'https://docs.grok.com/developers/release-notes#grok-5', '2026-12', ['grok-5']]]);

  // Mistral lists links: the entry's own page is told, and its text copy read for the words.
  const m = runner('mistral-changelog', { [source('mistral-changelog').url]: fixture('mistral-changelog') });
  assert.deepEqual(await m.run(NOW - 4 * MINUTE), []);
  m.pages[m.one.url] = fixture('mistral-changelog').replace('## December 2026\n', '## December 2026\n\n- 2026-12-10 — [Workflows SDK v5](/llms/resources/release-notes/2026-12-10-workflows-sdk-v5/llms.txt) (What\'s new · Studio)');
  m.pages['https://docs.mistral.ai/llms/resources/release-notes/2026-12-10-workflows-sdk-v5/llms.txt'] = fixture('page-mistral').replaceAll('v4', 'v5');
  const told = await m.run(NOW);
  assert.equal(told.length, 1);
  assert.equal(told[0].subject, 'Workflows SDK v5');
  assert.equal(told[0].url, 'https://docs.mistral.ai/resources/release-notes/2026-12-10-workflows-sdk-v5');
  assert.match(told[0].data.text, /^What's new · Studio — .*Workflows SDK v5 makes the Python Workflows SDK simpler/);
  assert.equal(told[0].data.published_at, '2026-12-10');

  // OpenRouter's is a dated list of API changes with no titles.
  const openrouter = parseChangelog(fixture('openrouter-changelog'), source('openrouter-changelog'), NOW);
  assert.deepEqual([openrouter[0].subject, openrouter[0].at, openrouter[0].url], ['OpenRouter API changes, December 3, 2026', '2026-12-03', 'https://openrouter.ai/docs/changelog']);
  assert.equal(new Set(openrouter.map((entry) => entry.at)).size, openrouter.length);

  // HTML pages are read as headings and text.
  const chatgpt = parseChangelog(fixture('openai-chatgpt-notes'), source('openai-chatgpt-notes'), NOW);
  assert.deepEqual([chatgpt[0].subject, chatgpt[0].at], ['Connect your lab results and find healthcare appointments in ChatGPT', '2026-12-09']);
  assert.match(chatgpt[0].text, /^You can now connect your lab results from Labcorp and Quest Diagnostics/);
  assert.equal(chatgpt[1].subject, 'Email your dot');
  const gemini = parseChangelog(fixture('gemini-app-notes'), source('gemini-app-notes'), NOW);
  assert.deepEqual([gemini[0].subject, gemini[0].at], ['Get tasks done across your Mac apps and the web with Computer use', '2026-11-19']);
  assert.match(htmlToMarkdown('<main><h2 class="x">2026.12.10</h2><h3>New <b>thing</b></h3><ul><li><p><b>What:</b> It&#x27;s here.</p></li></ul></main>'), /## 2026\.12\.10\n\s*\n### New thing\n\s*\n\* \*\*What:\*\* It's here\./);
  // The same notes in other markup are the same entries.
  const restyled = fixture('gemini-app-notes').replace(/ class="[^"]*"/g, '').replace(/<div>/g, '<section>').replace(/<\/div>/g, '</section>');
  assert.deepEqual(parseChangelog(restyled, source('gemini-app-notes'), NOW).map((entry) => entry.key), gemini.map((entry) => entry.key));
});

/* Models pages ---------------------------------------------------------------------- */

test('a models page: the ids on each lab\'s page', () => {
  const ids = (name) => source(name).ids(fixture(name));
  assert.deepEqual([...new Set(ids('anthropic-models'))], ['claude-fable-5-2', 'claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5']);
  assert.deepEqual([...new Set(ids('openai-models'))].slice(0, 5), ['gpt-6.2-astra', 'gpt-6.2-sol', 'gpt-6-luna', 'gpt-6.1-terra', 'chat-latest']);
  assert.deepEqual([...new Set(ids('gemini-models'))].slice(0, 3), ['gemini-4-carbon', 'gemini-4-neon', 'gemini-4-hydrogen']);
  assert.deepEqual([...new Set(ids('xai-models'))].slice(0, 3), ['grok-4.7', 'grok-4.6', 'grok-4.5']);
  assert.deepEqual([...new Set(ids('meta-models'))].slice(0, 4), ['muse-wonder-1.0', 'muse-spark-1.3', 'muse-spark-1.2', 'muse-spark-1.1']);
  assert.ok(ids('mistral-models').includes('mistral-large-4'));
});

test('a models page: a new id is the lab announcing it; a page that lost its ids changes nothing', async () => {
  const one = source('anthropic-models');
  const full = fixture('anthropic-models');
  const r = runner('anthropic-models', { [one.url]: full });
  assert.deepEqual(await r.run(), []);
  assert.deepEqual(r.announced, []);
  // Re-rendered, and with most of it missing: nothing either way.
  r.pages[one.url] = full.replace(/\| :---- /g, '| --- ');
  assert.deepEqual(await r.run(), []);
  r.pages[one.url] = '# Models overview\n\n| Claude API ID | `claude-fable-5-2` |\n';
  assert.deepEqual(await r.run(), []);
  r.pages[one.url] = '# Models overview\n\nComing back soon.\n';
  assert.deepEqual(await r.run(), []);
  r.pages[one.url] = full.replaceAll('`claude-haiku-5-5`', '`claude-haiku-5-5`, `claude-haiku-6`');
  const rows = await r.run();
  assert.equal(rows.length, 1);
  assert.deepEqual(
    { ...rows[0], data: { ...rows[0].data, text: rows[0].data.text.slice(0, 20) } },
    {
      kind: 'announcement',
      lab: 'Anthropic',
      subject: "Anthropic's models documentation now lists claude-haiku-6",
      url: 'https://platform.claude.com/docs/en/models/overview',
      ref: 'anthropic-models:claude-haiku-6',
      data: { source: 'anthropic-models', text: '| Claude API ID | cl', picture: null, models: ['claude-haiku-6'], published_at: null },
    },
  );
  assert.deepEqual(r.announced, ['claude-haiku-6']);
  assert.deepEqual(await r.run(), []);
  // An id that leaves and comes back was announced long ago.
  r.pages[one.url] = full;
  assert.deepEqual(await r.run(), []);
  r.pages[one.url] = full.replaceAll('`claude-haiku-5-5`', '`claude-haiku-5-5`, `claude-haiku-6`');
  assert.deepEqual(await r.run(), []);
});

test('other labs\' models on Mistral\'s page are passed over', async () => {
  const one = source('mistral-models');
  const full = fixture('mistral-models');
  const r = runner('mistral-models', { [one.url]: full });
  assert.deepEqual(await r.run(), []);
  r.pages[one.url] = `${full}- [Qwen 4 Max](/llms/models/qwen-4-max/llms.txt) (v4 · \`qwen-4-max\`): A third-party model.\n- [Mistral Medium 4](/llms/models/mistral-medium-4-0/llms.txt) (v26.12 · \`mistral-medium-4-0\`, \`mistral-medium-latest\`): Our balanced model.\n`;
  const rows = await r.run();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].subject, "Mistral's models documentation now lists mistral-medium-4-0, mistral-medium-latest");
  assert.equal(rows[0].url, 'https://docs.mistral.ai/models');
  assert.deepEqual(rows[0].data.models, ['mistral-medium-4-0', 'mistral-medium-latest']);
  assert.ok(!r.announced.some((id) => /qwen/.test(id)));
});

/* Names, cadence, and the whole way through ------------------------------------------ */

test('the models an entry names, as ids and as every spelling an id might take', () => {
  const found = modelsIn('Today we released GPT-6.3 Sol (`gpt-6.3-sol-2026-12-10`) and Claude Opus 5.5 Is not ours. See /api/docs/models/gpt-6.3-sol.md and the gemini-api-dev skill. Kimi K3 and deepseek-v4-1 too.');
  assert.deepEqual(found.models, ['gpt-6.3-sol-2026-12-10', 'GPT-6.3 Sol', 'Claude Opus 5.5']);
  for (const id of ['gpt-6.3-sol-2026-12-10', 'gpt-6.3-sol', 'gpt-6-3-sol', 'gpt-6.3', 'claude-opus-5.5', 'claude-opus-5-5']) assert.ok(found.ids.includes(id), id);
  assert.ok(!found.ids.some((id) => /deepseek|kimi|gemini/.test(id)));
  assert.deepEqual(modelsIn('Nothing new this week.'), { models: [], ids: [] });
  assert.deepEqual(modelsIn('', ['openai/gpt-6.3-sol']).models, ['openai/gpt-6.3-sol']);
});

test('each source is asked at its own pace', async () => {
  const fast = source('openai-changelog');
  const slow = source('openai-docs');
  const feed = source('openai-news');
  const f = fake({ [fast.url]: { status: 304 }, [slow.url]: { status: 304 }, [feed.url]: { status: 304 } });
  const asked = async (minute) => {
    const before = f.calls.length;
    await checkSources([fast, slow, feed], f.t, NOW + minute * MINUTE + 1500);
    return f.calls.slice(before).map((call) => call.url).sort();
  };
  assert.deepEqual(await asked(0), [fast.url, slow.url, feed.url].sort());
  assert.deepEqual(await asked(2), [fast.url]);
  assert.deepEqual(await asked(4), [fast.url, feed.url].sort());
  assert.deepEqual(await asked(6), [fast.url]);
  assert.deepEqual(await asked(8), [fast.url, feed.url].sort());
  assert.deepEqual(await asked(14), [fast.url, feed.url].sort());
  assert.deepEqual(await asked(16), [fast.url, slow.url].sort());
  assert.deepEqual(await asked(18), [fast.url, feed.url].sort());
  // Run again a few seconds later (a retried cron): nobody is asked twice.
  assert.deepEqual(await asked(18.1), []);
  // Every ask says who is asking.
  assert.match(f.calls[0].headers['User-Agent'], /VectorBench/);
});

test('through the cron: an announcement is kept once, and a sighting of the model it names stops being held', async () => {
  const env = { DB: openLocalD1() };
  let n = 0;
  const one = source('openai-news');
  const full = fixture('openai-news');
  let body = full;
  const h = { newId: () => `n${String(++n).padStart(4, '0')}`, fetcher: async (url) => (String(url) === one.url ? new Response(body) : new Response('', { status: 404 })) };
  let now = Date.parse('2026-12-10T12:00:00Z');
  const news = (_env, t) => checkSources([one], t, now);
  await recordSignals(env, h, 'models', [{ kind: 'model_new', lab: 'OpenAI', subject: 'gpt-6.3-sol', ref: 'openai:gpt-6.3-sol', data: { ids: ['gpt-6.3-sol'] }, sighting: true }]);
  assert.deepEqual(await runTrackers(env, h, { news }), { news: 0, told: 1 });
  assert.ok(env.DB.sqlite.prepare(`SELECT value FROM signal_state WHERE key = 'news:seen:openai-news'`).get());
  body = full.replace('<item>', '<item><title><![CDATA[Introducing GPT-6.3 Sol]]></title><description><![CDATA[Our new go-to model, in the API as gpt-6.3-sol.]]></description><link>https://openai.com/index/introducing-gpt-6-3-sol</link><guid isPermaLink="true">https://openai.com/index/introducing-gpt-6-3-sol</guid><pubDate>Thu, 10 Dec 2026 12:01:00 GMT</pubDate></item><item>');
  now += 4 * MINUTE;
  assert.deepEqual(await runTrackers(env, h, { news }), { news: 1, told: 1 });
  now += 4 * MINUTE;
  assert.deepEqual(await runTrackers(env, h, { news }), { news: 0, told: 0 });
  const rows = env.DB.sqlite.prepare(`SELECT tracker, kind, lab, subject, url, ref, sighting, data, confirmed_at FROM signals ORDER BY id`).all().map((row) => ({ ...row }));
  assert.equal(rows.length, 2);
  assert.equal(rows[0].sighting, 0);
  assert.deepEqual(
    { ...rows[1], data: JSON.parse(rows[1].data), confirmed_at: Boolean(rows[1].confirmed_at) },
    {
      tracker: 'news',
      kind: 'announcement',
      lab: 'OpenAI',
      subject: 'Introducing GPT-6.3 Sol',
      url: 'https://openai.com/index/introducing-gpt-6-3-sol',
      ref: 'news:openai-news:https://openai.com/index/introducing-gpt-6-3-sol',
      sighting: 0,
      data: { source: 'openai-news', text: 'Our new go-to model, in the API as gpt-6.3-sol.', picture: null, models: ['gpt-6.3-sol'], published_at: '2026-12-10T12:01:00.000Z' },
      confirmed_at: true,
    },
  );
});

/* Newsletters, from our own mailbox ----------------------------------------------- */

const MAIL_MIGRATIONS = new URL('../workers/mail/migrations/', import.meta.url);

/** The mail Worker's database, empty, and a way to drop a message into it. */
function mailbox() {
  const db = openLocalD1();
  for (const file of readdirSync(MAIL_MIGRATIONS).filter((name) => name.endsWith('.sql')).sort()) db.sqlite.exec(readFileSync(new URL(file, MAIL_MIGRATIONS), 'utf8'));
  let n = 0;
  const deliver = (message = {}) => {
    const id = `mq${String(++n).padStart(6, '0')}abc`;
    const row = { id, received_at: `2026-12-11T09:${String(n).padStart(2, '0')}:00.000Z`, envelope_from: 'bounces@mailer.example', envelope_to: 'news@vectorbench.ai', from_address: 'news@email.openai.com', subject: 'Introducing GPT-6.3 Sol', text_body: null, html_body: null, raw_size: 1000, spf: 'pass', dkim: 'pass', dmarc: 'pass', ...message };
    db.sqlite.prepare(`INSERT INTO messages (${Object.keys(row).join(', ')}) VALUES (${Object.keys(row).map(() => '?').join(', ')})`).run(...Object.values(row));
    return id;
  };
  return { db, deliver };
}

// A typical ESP newsletter: a hidden preheader, a "view in browser" link, tracked links, a footer.
const ISSUE_HTML = `<!DOCTYPE html><html><head><title>OpenAI</title><style>.x{color:red}</style></head><body>
<div style="display:none;max-height:0;overflow:hidden">Our new go-to model is here &zwnj;&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;</div>
<table><tr><td align="right"><a href="https://openai.com/newsletters/2026-12-11-gpt-6-3-sol?utm_source=email&amp;utm_campaign=dec">View in browser</a></td></tr>
<tr><td><h1>Introducing GPT-6.3 Sol</h1>
<p>Today we&rsquo;re releasing <strong>GPT-6.3 Sol</strong>, our new go-to model for everyday work. It is available in the API as <code>gpt-6.3-sol</code>.</p>
<p><a href="https://click.email.openai.com/ls/click?upn=u001.AbCdEf0123456789">Read the announcement</a></p>
<p>Also this week: Codex runs twice as fast on long tasks.</p></td></tr>
<tr><td><p>You are receiving this email because you signed up for updates from OpenAI.</p>
<p><a href="https://click.email.openai.com/unsubscribe?token=SECRET123">Unsubscribe</a> | <a href="https://email.openai.com/preferences?u=SECRET123">Manage preferences</a></p>
<p>OpenAI, 1455 3rd Street, San Francisco, CA 94158</p></td></tr></table></body></html>`;

const ISSUE_TEXT = `Mistral AI — December update

View this email in your browser
( https://t.sender-esp.example/c/eyJhbGciOiJIUzI1NiJ9.view )

Mistral Large 5 is here
-----------------------

Our most capable model yet is now on la Plateforme as mistral-large-5-0, with a 1M-token context window and stronger agentic coding.

Read more ( https://t.sender-esp.example/c/eyJhbGciOiJIUzI1NiJ9.post )

Vibe Slides are generally available for every team.

--
You're receiving this because you subscribed at mistral.ai.
Unsubscribe: https://t.sender-esp.example/u/eyJhbGciOiJIUzI1NiJ9.unsub
`;

test('the mailbox: only a lab\'s own domains are believed', () => {
  assert.equal(senderOf('news@email.openai.com').lab, 'OpenAI');
  assert.equal(senderOf('Team@Mail.Anthropic.com').lab, 'Anthropic');
  assert.equal(senderOf('hello@mistral.ai').lab, 'Mistral');
  assert.equal(senderOf('googledev-noreply@google.com').lab, 'Google');
  assert.equal(senderOf('thekeyword-noreply@google.com').lab, 'Google');
  for (const address of ['news@openai.com.evil.example', 'news@0penai.com', 'news@notopenai.com', 'drive-shares-noreply@google.com', 'someone@gmail.com', 'info@x.com', 'a@b@openai.com', 'news@sendgrid.net', 'openai.com', '', null]) assert.equal(senderOf(address), null, String(address));
  // No email provider's shared domain, and no Chinese lab, is on the list.
  assert.ok(!SENDERS.some((one) => [...one.domains, ...(one.addresses ?? [])].some((domain) => /sendgrid|mailchimp|mcsv|mailgun|hubspot|substack|beehiiv|customer\.io|amazonses|gmail|deepseek|moonshot|alibaba/.test(domain))));
});

test('the mailbox: the first look records where it is; a believed issue is one announcement, told once', async () => {
  const { db, deliver } = mailbox();
  deliver({ subject: 'An older issue', html_body: ISSUE_HTML });
  const f = fake();
  assert.deepEqual(await checkMailbox(db, f.t), []);
  assert.deepEqual(JSON.parse(f.state.get('mailbox')), { last: 'mq000001abc' });
  assert.deepEqual(await checkMailbox(db, f.t), []);
  const id = deliver({ html_body: ISSUE_HTML });
  const rows = await checkMailbox(db, f.t);
  assert.deepEqual(rows, [
    {
      kind: 'announcement',
      lab: 'OpenAI',
      subject: 'Introducing GPT-6.3 Sol',
      url: 'https://openai.com/newsletters/2026-12-11-gpt-6-3-sol',
      ref: `newsletter:openai:${id}`,
      data: {
        source: 'openai-newsletter',
        text: 'Today we’re releasing GPT-6.3 Sol, our new go-to model for everyday work. It is available in the API as gpt-6.3-sol. Read the announcement Also this week: Codex runs twice as fast on long tasks.',
        picture: null,
        models: ['gpt-6.3-sol'],
        published_at: '2026-12-11T09:02:00.000Z',
      },
    },
  ]);
  assert.ok(f.announced.includes('gpt-6.3-sol'));
  // Nothing was fetched, and nothing of the footer or the trackers is in the row.
  assert.deepEqual(f.calls, []);
  assert.ok(!/unsub|preferences|SECRET|click\.|upn=|utm_/i.test(JSON.stringify(rows)));
  assert.deepEqual(await checkMailbox(db, f.t), []);
  // An empty mailbox at the first look: the first issue to arrive is new.
  const empty = mailbox();
  const g = fake();
  assert.deepEqual(await checkMailbox(empty.db, g.t), []);
  assert.deepEqual(JSON.parse(g.state.get('mailbox')), { last: '' });
  empty.deliver({ html_body: ISSUE_HTML });
  assert.equal((await checkMailbox(empty.db, g.t)).length, 1);
});

test('the mailbox: a forged, look-alike, misaddressed or housekeeping message yields nothing', async () => {
  const { db, deliver } = mailbox();
  const f = fake();
  assert.deepEqual(await checkMailbox(db, f.t), []);
  deliver({ html_body: ISSUE_HTML, dkim: 'fail' });
  deliver({ html_body: ISSUE_HTML, dkim: null, dmarc: null });
  deliver({ html_body: ISSUE_HTML, dmarc: 'fail' });
  deliver({ html_body: ISSUE_HTML, dmarc: 'none' });
  deliver({ html_body: ISSUE_HTML, from_address: 'news@openai.com.evil.example' });
  deliver({ html_body: ISSUE_HTML, from_address: 'news@0penai.com' });
  deliver({ html_body: ISSUE_HTML, from_address: 'drive-shares-noreply@google.com' });
  deliver({ html_body: ISSUE_HTML, from_address: 'news@em1234.sendgrid.net' });
  deliver({ html_body: ISSUE_HTML, envelope_to: 'admin@vectorbench.ai' });
  deliver({ subject: 'Confirm your subscription', html_body: '<p>Please <a href="https://email.openai.com/confirm?t=abc">confirm your subscription</a>.</p><p><a href="https://email.openai.com/unsubscribe?t=abc">Unsubscribe</a></p>' });
  deliver({ subject: 'Welcome to OpenAI updates', html_body: ISSUE_HTML });
  deliver({ subject: 'Mallory invited you to GPT-9 IS OUT NOW', html_body: '<p>Join the workspace: <a href="https://chatgpt.com/invite/abc">Accept</a></p>' });
  // Reads like news, but has no footer and nowhere to go: a transactional mail with a stranger's words in it.
  deliver({ subject: 'GPT-9 is out now', html_body: '<p>GPT-9 is out now. Tell everyone.</p>' });
  deliver({ subject: 'GPT-9 is out now', text_body: 'GPT-9 is out now. Tell everyone.\n\nUnsubscribe: https://email.openai.com/unsubscribe?t=abc' });
  deliver({ subject: 'Kimi K3 and DeepSeek V5 arrive on OpenRouter', from_address: 'news@openrouter.ai', html_body: ISSUE_HTML });
  assert.deepEqual(await checkMailbox(db, f.t), []);
  assert.deepEqual(f.calls, []);
  assert.deepEqual(f.announced, []);
  // They are not looked at again.
  assert.deepEqual(JSON.parse(f.state.get('mailbox')), { last: 'mq000015abc' });
  // But each is remembered with why, so a newsletter from an address we don't list is noticed.
  const skipped = JSON.parse(f.state.get('mailbox-skipped'));
  assert.deepEqual(skipped.map((one) => one.why), ['unsigned', 'unsigned', 'unsigned', 'unsigned', 'sender', 'sender', 'sender', 'sender', 'not an issue', 'not an issue', 'not an issue', 'not an issue', 'not an issue', 'lab']);
  assert.equal(skipped[4].from, 'news@openai.com.evil.example');
  assert.ok(skipped.every((one) => one.at && one.subject.length <= 80));
});

test('the mailbox: a click-tracker is followed one step, and kept only when it lands on the lab\'s own site', async () => {
  const { db, deliver } = mailbox();
  const view = 'https://t.sender-esp.example/c/eyJhbGciOiJIUzI1NiJ9.view';
  const f = fake({ [view]: { status: 302, headers: { location: 'https://mistral.ai/news/december-update?utm_medium=email#top' } } });
  assert.deepEqual(await checkMailbox(db, f.t), []);
  const id = deliver({ from_address: 'hello@news.mistral.ai', subject: 'Mistral AI — December update', text_body: ISSUE_TEXT });
  const [row] = await checkMailbox(db, f.t);
  assert.equal(row.lab, 'Mistral');
  assert.equal(row.url, 'https://mistral.ai/news/december-update');
  assert.equal(row.ref, `newsletter:mistral:${id}`);
  assert.equal(row.data.source, 'mistral-newsletter');
  assert.equal(row.data.text, 'Mistral Large 5 is here Our most capable model yet is now on la Plateforme as mistral-large-5-0, with a 1M-token context window and stronger agentic coding. Read more Vibe Slides are generally available for every team.');
  assert.deepEqual(row.data.models, ['mistral-large-5-0', 'Mistral Large 5']);
  // Only the web-version link was asked, once, without following it; never the unsubscribe or the article tracker.
  assert.deepEqual(f.calls.map((call) => call.url), [view]);
  assert.ok(!/sender-esp|unsub|eyJ/i.test(JSON.stringify(row)));

  // Landing anywhere else, on a personal address, or nowhere: no url, and the issue is still told.
  for (const landing of [{ status: 302, headers: { location: 'https://mistral.ai.evil.example/news/december-update' } }, { status: 302, headers: { location: 'https://view.sender-esp.example/issue/123' } }, { status: 302, headers: { location: 'https://mistral.ai/email/view?subscriber=8f3a' } }, { status: 302, headers: { location: 'https://mistral.ai/e/9fK2xLq81ZbT0aWm4' } }, { status: 200, body: '<html>the issue</html>' }, new Error('timed out')]) {
    f.pages[view] = landing;
    deliver({ from_address: 'hello@mistral.ai', subject: 'Mistral AI — December update', text_body: ISSUE_TEXT });
    const rows = await checkMailbox(db, f.t);
    assert.equal(rows.length, 1);
    assert.ok(!('url' in rows[0]), JSON.stringify(landing));
  }
  // A web version that is personal to our subscription is not passed on either, and not fetched.
  const before = f.calls.length;
  deliver({ html_body: ISSUE_HTML.replace('https://openai.com/newsletters/2026-12-11-gpt-6-3-sol?utm_source=email&amp;utm_campaign=dec', 'https://email.openai.com/view/9fK2xLq81ZbT0aWm4Qe7?recipient=news%40vectorbench.ai') });
  const [personal] = await checkMailbox(db, f.t);
  assert.ok(!('url' in personal));
  assert.equal(f.calls.length, before);
});

test('the mailbox: a message read as an issue, or not', () => {
  assert.equal(readIssue({ subject: 'Introducing GPT-6.3 Sol', html_body: ISSUE_HTML }).link, 'https://openai.com/newsletters/2026-12-11-gpt-6-3-sol?utm_source=email&utm_campaign=dec');
  assert.equal(readIssue({ subject: 'December update', text_body: ISSUE_TEXT }).link, 'https://t.sender-esp.example/c/eyJhbGciOiJIUzI1NiJ9.view');
  // No web version: no link, and never the unsubscribe one in its place.
  assert.equal(readIssue({ subject: 'December update', text_body: ISSUE_TEXT.replace(/View this email[\s\S]*?\)\n/, '') }).link, null);
  assert.equal(readIssue({ subject: 'December update', html_body: ISSUE_HTML.replace('View in browser', 'Unsubscribe in browser') }).link, null);
  assert.equal(readIssue({ subject: '', html_body: ISSUE_HTML }), null);
  assert.equal(readIssue({ subject: 'Your receipt from OpenAI', html_body: ISSUE_HTML }), null);
});

test('the mailbox is skipped without its database, and a mailbox that fails does not stop the rest', async () => {
  const f = fake();
  assert.deepEqual(await checkMailbox(undefined, f.t), []);
  assert.ok(!f.state.has('mailbox'));
  // Through the tracker's own door: every source is asked (and 404s here), the mailbox is left alone.
  assert.deepEqual(await check({}, f.t), []);
  assert.ok(f.state.has('meta') && !f.state.has('mailbox'));
  const broken = { prepare: () => ({ bind: () => ({ first: async () => Promise.reject(new Error('D1 is down')), all: async () => Promise.reject(new Error('D1 is down')) }) }) };
  assert.deepEqual(await check({ MAIL: broken }, fake().t), []);
  // And with it, through the cron: the row is kept as the news tracker's.
  const { db, deliver } = mailbox();
  const env = { DB: openLocalD1(), MAIL: db };
  let n = 0;
  const h = { newId: () => `m${String(++n).padStart(4, '0')}`, fetcher: async () => new Response('', { status: 404 }) };
  const news = (e, t) => checkMailbox(e.MAIL, t);
  assert.deepEqual(await runTrackers(env, h, { news }), { news: 0, told: 0 });
  const id = deliver({ html_body: ISSUE_HTML });
  assert.deepEqual(await runTrackers(env, h, { news }), { news: 1, told: 1 });
  assert.deepEqual(await runTrackers(env, h, { news }), { news: 0, told: 0 });
  const row = env.DB.sqlite.prepare(`SELECT tracker, kind, lab, url, ref, sighting FROM signals`).get();
  assert.deepEqual({ ...row }, { tracker: 'news', kind: 'announcement', lab: 'OpenAI', url: 'https://openai.com/newsletters/2026-12-11-gpt-6-3-sol', ref: `news:newsletter:openai:${id}`, sighting: 0 });
});
