// The news tracker: the labs' changelogs, release notes, news pages and new
// subpages. Run every 2 minutes by worker/signals.js, which says what `t`
// holds and what a row looks like. It only notices: every new item is one
// `announcement` row, and Grok Bot decides what is worth a post.
//
// A row's data: { source, text, picture, models, published_at }
//   source        the short name of the source below ('openai-news', 'gemini-changelog', ...)
//   text          the first ~600 characters of the entry or page, plain text
//   picture       the page's og:image (or the feed's picture), or null
//   models        model ids and names found in the entry (exact API ids where it gives them)
//   published_at  an ISO time, a day ('2026-12-09'), a month ('2026-11'), or null when the page gives none
//
// Four kinds of source:
//   rss        new feed entries, by guid or link. `split` cuts a per-day release-notes entry into its notes
//   sitemap    new URLs in a sitemap, an llms.txt or an index page (`links`), then the page itself is
//              fetched for its title, description, opening text and og:image (as it is for a
//              feed entry that comes with a title and nothing else)
//   changelog  a page of dated entries (markdown, or HTML turned into it); an entry not seen before
//   models     the model ids on a models documentation page; a new id is the lab announcing it
//
// A fifth source is our own mailbox: news@vectorbench.ai is signed up to the
// labs' newsletters, the mail Worker (workers/mail) keeps what arrives in the
// vectorbench-mail database, and this reads it there (env.MAIL). Anyone can
// write to that address, so a message is believed only when Cloudflare says
// DKIM and DMARC both passed, its From domain is one of the lab's own (SENDERS),
// and it reads like a newsletter issue (an unsubscribe footer, links, not a
// confirmation or an invitation). The row's url is the issue's web version
// only when that is a plain address on the lab's own site; a click-tracker is
// followed one step, and anything personal to our subscription is left out.
// No unsubscribe, preferences or tracking link is ever fetched or passed on.
//
// What keeps it quiet: the first look at a source only records what is there;
// a failed, empty or shrunken response changes nothing; entries are keyed on
// their link, or their date and title, never on the page's markup; more than
// MAX_NEW new items at once is read as the site moving its pages, and is
// recorded without a word; an item dated more than 48 hours ago is dropped.
//
// Which sources answer a Worker (probed from a throwaway Worker on 10 Dec 2026;
// a fetch from a desk proves nothing about a Worker's egress). "validators" is
// whether ETag / Last-Modified come back; without them the body is hashed and
// an unchanged one is skipped. The few that refused, and what stands in:
//
//   OpenAI
//     openai.com/news/rss.xml                    200 rss, 885 KB, no validators     -> openai-news
//     developers.openai.com/rss.xml              200 rss, ETag + Last-Modified       -> openai-developers
//     developers.openai.com/api/docs/changelog.md  200 markdown, ETag + Last-Modified -> openai-changelog
//       (platform.openai.com/docs/changelog redirects to developers.openai.com; the .md is the same page, 88 KB against 595 KB)
//     developers.openai.com/api/docs/models.md   200 markdown, no validators        -> openai-models
//     help.openai.com/en/articles/6825453-chatgpt-release-notes  200 html, 908 KB, no validators -> openai-chatgpt-notes (the product digest)
//     developers.openai.com/sitemap-0.xml        200, ETag + Last-Modified           -> openai-docs
//     openai.com/sitemap.xml                     200, an index of per-topic sitemaps that only list /index/ articles
//                                                (1.5 MB and 4.3 MB each): left out, the feed carries every one of them
//   Anthropic
//     www.anthropic.com/news                     200 html, but no feed anywhere (rss.xml, feed.xml, news/rss.xml are 404)
//     www.anthropic.com/sitemap.xml              200, 80 KB, lastmod on every URL    -> anthropic-sitemap (the news source)
//     claude.com/resources/articles/rss.xml      200 rss, titles and links only (claude.com/blog redirects there) -> claude-blog
//     claude.com/changelog/rss.xml               200 rss, titles and links only        -> claude-changelog
//       (the product digest; support.claude.com's release notes redirect to claude.com/changelog)
//     platform.claude.com/docs/en/release-notes/overview.md  200 markdown, 167 KB, no validators -> anthropic-changelog
//     platform.claude.com/docs/en/models/overview.md         200 markdown             -> anthropic-models
//     platform.claude.com/llms.txt               200, ETag (the docs' sitemap.xml is 565 KB of translations) -> anthropic-docs
//   Google
//     blog.google/innovation-and-ai/technology/ai/rss/        200 rss                 -> google-blog-ai
//     blog.google/products-and-platforms/products/gemini/rss/ 200 rss                 -> google-blog-gemini
//     deepmind.google/blog/rss.xml               200 rss, ETag                        -> deepmind-blog
//     developers.googleblog.com/rss/             200 rss, no dates on entries         -> google-developers-blog
//     aistudio.google.com/docs/changelog.md      200 markdown (ai.google.dev/gemini-api/docs/changelog redirects to aistudio.google.com/docs/changelog) -> gemini-changelog
//     aistudio.google.com/docs/models.md         200 markdown                         -> gemini-models
//     aistudio.google.com/llms.txt               200 (its sitemap.xml wants a sign-in) -> gemini-docs
//     docs.cloud.google.com/feeds/gemini-enterprise-agent-platform-release-notes.xml  200 atom, Last-Modified -> agent-platform-release-notes
//       (Vertex AI's generative AI is now "Gemini Enterprise Agent Platform"; the old
//       generative-ai-on-vertex-ai-release-notes.xml feed still answers but stopped in May 2026)
//     docs.cloud.google.com/feeds/gemini-release-notes.xml                      200 atom, Last-Modified -> gemini-cloud-release-notes
//     gemini.google/release-notes/               200 html, 328 KB (the Gemini app's digest; no feed) -> gemini-app-notes
//     deepmind.google/sitemap.xml                200, ETag, lastmod                   -> deepmind-sitemap
//     blog.google/sitemap.xml                    200, an index of 30 locales at 1.8 MB each: left out, the feeds cover it
//   xAI (the company site now lives at spacexsi.com, the docs at docs.grok.com)
//     x.ai/news, x.ai/sitemap.xml, x.ai/blog     403 to a Worker (a bot wall); x.ai/news/rss.xml redirects to spacexsi.com and is a 404
//     spacexsi.com/sitemap.xml                   200, 14 KB, lastmod on news           -> xai-sitemap (the news source; there is no feed)
//     docs.grok.com/developers/release-notes.md  200 markdown (docs.x.ai redirects here); headed by month, no days -> xai-changelog
//     docs.grok.com/developers/models.md         200 markdown                         -> xai-models
//     docs.grok.com/llms.txt                     200                                  -> xai-docs
//   Meta
//     ai.meta.com/blog/                          200 html, 199 KB; no feed and no sitemap (both 404) -> meta-ai-blog (its links)
//     about.fb.com/news/feed/                    200 rss, ETag + Last-Modified; all of Meta, so only AI entries are kept -> meta-newsroom
//       (the AI category and tag feeds are 404)
//     dev.meta.ai/docs/models.md                 200 markdown, ETag + Last-Modified (llama.com and llama.developer.meta.com redirect to dev.meta.ai) -> meta-models
//     dev.meta.ai/sitemap.xml                    200                                  -> meta-docs
//     Meta has no public API changelog (dev.meta.ai/docs/changelog is a 404) and no web archive of a newsletter.
//   Mistral
//     mistral.ai/news/rss                        200 rss, ETag                        -> mistral-news
//     docs.mistral.ai/llms/resources/release-notes/llms.txt  200, 20 KB, ETag (the HTML page is 1 MB) -> mistral-changelog
//     docs.mistral.ai/llms/models/llms.txt       200, ETag                            -> mistral-models (other labs' models hosted there are skipped)
//     docs.mistral.ai/llms.txt                   200, ETag                            -> mistral-docs
//     mistral.ai/sitemap-0.xml                   200, ETag, lastmod                   -> mistral-sitemap (product and solution pages; news is the feed)
//   OpenRouter
//     openrouter.ai/blog/feed.xml                200 rss, ETag (openrouter.ai/announcements redirects to /blog/) -> openrouter-blog
//     openrouter.ai/docs/changelog.md            200 markdown, 779 KB, Last-Modified  -> openrouter-changelog
//     openrouter.ai/docs/sitemap.xml             200, Last-Modified                   -> openrouter-docs
//     Its model pages are the models tracker's (the API list); it has no models documentation page of its own.
//
// No lab is left uncovered. Not watched: newsletters sent only by email (none
// of these labs keeps a public archive of one), the coding tools' release
// feeds on GitHub (Claude Code, Codex: several a day), and nothing from a
// Chinese lab (their models on Mistral's and OpenRouter's pages are skipped).

const UA = 'VectorBench-news/1.0 (+https://vectorbench.ai)';
const TIMEOUT_MS = 12_000;
/** Sources asked in one run, and pages opened for new URLs in one run. */
const MAX_SOURCES = 20;
const MAX_PAGES = 10;
/** More new items than this from one source at once is the site moving, not news. */
export const MAX_NEW = 15;
/** An item first seen this long after its date is old news. */
const FRESH_MS = 48 * 3_600_000;
const MAX_SEEN = 9000;
const PAGE_TRIES = 3;
const TEXT = 600;

/* The sources -------------------------------------------------------------------- */

const mdPage = (url) => url.replace(/\.md$/, '');
const slug = (text) => String(text).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

// Ids listed on each lab's models page, each with the page that describes it.
const openaiIds = (body) => [...body.matchAll(/\]\(\/api\/docs\/models\/([a-z0-9][a-z0-9.-]*?)(?:\.md)?\)/g)].map((m) => m[1]).filter((id) => id !== 'all');
const backticked = (body, pattern) => [...body.matchAll(/`([^`\s]+)`/g)].map((m) => m[1]).filter((id) => pattern.test(id));
const geminiIds = (body) => [...body.matchAll(/\*Model code\*\s+\*\*([a-z0-9][a-z0-9.-]+)\*\*/g)].map((m) => m[1]);
const xaiIds = (body) => [...body.matchAll(/^\|\s*(grok-[a-z0-9.-]+)/gm), ...body.matchAll(/\((grok-[a-z0-9.-]+)\)/g), ...body.matchAll(/\/developers\/models\/(grok-[a-z0-9.-]+)\)/g)].map((m) => m[1]);
const metaIds = (body) => body.split('\n').filter((line) => line.startsWith('|')).flatMap((line) => backticked(line, /^[a-z][a-z0-9]*(?:[-.][a-z0-9]+)+$/));
const mistralIds = (body) => body.split('\n').filter((line) => line.startsWith('- [')).flatMap((line) => backticked(line, /^[a-z][a-z0-9]*(?:-[a-z0-9.]+)+$/));

export const SOURCES = [
  // OpenAI
  { name: 'openai-news', lab: 'OpenAI', type: 'rss', url: 'https://openai.com/news/rss.xml', every: 4 },
  { name: 'openai-developers', lab: 'OpenAI', type: 'rss', url: 'https://developers.openai.com/rss.xml', every: 4 },
  { name: 'openai-changelog', lab: 'OpenAI', type: 'changelog', url: 'https://developers.openai.com/api/docs/changelog.md', page: 'https://developers.openai.com/api/docs/changelog', every: 2 },
  { name: 'openai-models', lab: 'OpenAI', type: 'models', url: 'https://developers.openai.com/api/docs/models.md', page: 'https://developers.openai.com/api/docs/models', every: 10, ids: openaiIds, modelUrl: (id) => `https://developers.openai.com/api/docs/models/${id}` },
  { name: 'openai-chatgpt-notes', lab: 'OpenAI', type: 'changelog', html: true, split: 'sub', url: 'https://help.openai.com/en/articles/6825453-chatgpt-release-notes', every: 10 },
  { name: 'openai-docs', lab: 'OpenAI', type: 'sitemap', url: 'https://developers.openai.com/sitemap-0.xml', every: 15, watch: /^https:\/\/developers\.openai\.com\/(?:api\/docs\/(?:models|guides)|blog|codex|apps-sdk)\/[^/]+/ },
  // Anthropic
  { name: 'anthropic-sitemap', lab: 'Anthropic', type: 'sitemap', url: 'https://www.anthropic.com/sitemap.xml', every: 4, watch: /^https:\/\/www\.anthropic\.com\/(?:(?:news|research|engineering|claude|features)\/[^/]+|claude-[a-z0-9-]+$)/ },
  { name: 'claude-blog', lab: 'Anthropic', type: 'rss', url: 'https://claude.com/resources/articles/rss.xml', every: 4 },
  { name: 'claude-changelog', lab: 'Anthropic', type: 'rss', url: 'https://claude.com/changelog/rss.xml', every: 4 },
  { name: 'anthropic-changelog', lab: 'Anthropic', type: 'changelog', split: 'bullets', url: 'https://platform.claude.com/docs/en/release-notes/overview.md', page: 'https://platform.claude.com/docs/en/release-notes/overview', every: 2, anchor: (entry) => slug(entry.heading) },
  { name: 'anthropic-models', lab: 'Anthropic', type: 'models', url: 'https://platform.claude.com/docs/en/models/overview.md', page: 'https://platform.claude.com/docs/en/models/overview', every: 10, ids: (body) => backticked(body, /^claude-[a-z0-9-]*\d[a-z0-9-]*$/) },
  { name: 'anthropic-docs', lab: 'Anthropic', type: 'sitemap', links: true, url: 'https://platform.claude.com/llms.txt', every: 15, map: mdPage, watch: /^https:\/\/platform\.claude\.com\/docs\/en\/(?!api\/|release-notes\/)[^/]+/ },
  // Google
  { name: 'google-blog-ai', lab: 'Google', type: 'rss', url: 'https://blog.google/innovation-and-ai/technology/ai/rss/', every: 4 },
  { name: 'google-blog-gemini', lab: 'Google', type: 'rss', url: 'https://blog.google/products-and-platforms/products/gemini/rss/', every: 4 },
  { name: 'deepmind-blog', lab: 'Google', type: 'rss', url: 'https://deepmind.google/blog/rss.xml', every: 4 },
  { name: 'google-developers-blog', lab: 'Google', type: 'rss', url: 'https://developers.googleblog.com/rss/', every: 4 },
  { name: 'gemini-changelog', lab: 'Google', type: 'changelog', split: 'bullets', url: 'https://aistudio.google.com/docs/changelog.md', page: 'https://aistudio.google.com/docs/changelog', every: 2, anchor: (entry) => entry.id },
  { name: 'gemini-models', lab: 'Google', type: 'models', url: 'https://aistudio.google.com/docs/models.md', page: 'https://aistudio.google.com/docs/models', every: 10, ids: geminiIds, modelUrl: (id) => `https://aistudio.google.com/docs/models/${id}` },
  { name: 'gemini-docs', lab: 'Google', type: 'sitemap', links: true, url: 'https://aistudio.google.com/llms.txt', every: 15, map: mdPage, watch: /^https:\/\/aistudio\.google\.com\/docs\/[^/]+/ },
  { name: 'agent-platform-release-notes', lab: 'Google', type: 'rss', split: true, url: 'https://docs.cloud.google.com/feeds/gemini-enterprise-agent-platform-release-notes.xml', every: 4 },
  { name: 'gemini-cloud-release-notes', lab: 'Google', type: 'rss', split: true, url: 'https://docs.cloud.google.com/feeds/gemini-release-notes.xml', every: 4 },
  { name: 'gemini-app-notes', lab: 'Google', type: 'changelog', html: true, split: 'sub', url: 'https://gemini.google/release-notes/', every: 10 },
  { name: 'deepmind-sitemap', lab: 'Google', type: 'sitemap', url: 'https://deepmind.google/sitemap.xml', every: 15, watch: /^https:\/\/deepmind\.google\/(?:models|science)\/[^/]+/ },
  // xAI
  { name: 'xai-sitemap', lab: 'xAI', type: 'sitemap', url: 'https://spacexsi.com/sitemap.xml', every: 4, watch: /^https:\/\/spacexsi\.com\/(?:news\/[^/]+|[a-z0-9-]+$)/ },
  { name: 'xai-changelog', lab: 'xAI', type: 'changelog', split: 'sub', url: 'https://docs.grok.com/developers/release-notes.md', page: 'https://docs.grok.com/developers/release-notes', every: 4, anchor: (entry) => slug(entry.title ?? '') },
  { name: 'xai-models', lab: 'xAI', type: 'models', url: 'https://docs.grok.com/developers/models.md', page: 'https://docs.grok.com/developers/models', every: 10, ids: xaiIds, modelUrl: (id) => `https://docs.grok.com/developers/models/${id}` },
  { name: 'xai-docs', lab: 'xAI', type: 'sitemap', links: true, url: 'https://docs.grok.com/llms.txt', every: 15, map: mdPage, watch: /^https:\/\/docs\.grok\.com\/[^/]+/ },
  // Meta
  { name: 'meta-ai-blog', lab: 'Meta', type: 'sitemap', links: true, url: 'https://ai.meta.com/blog/', every: 4, watch: /^https:\/\/ai\.meta\.com\/blog\/[^/]+$/ },
  { name: 'meta-newsroom', lab: 'Meta', type: 'rss', url: 'https://about.fb.com/news/feed/', every: 4, only: /\bAI\b|\bMuse\b|\bLlama\b|superintelligence|\bMSL\b/ },
  { name: 'meta-models', lab: 'Meta', type: 'models', url: 'https://dev.meta.ai/docs/models.md', page: 'https://dev.meta.ai/docs/models', every: 10, ids: metaIds },
  { name: 'meta-docs', lab: 'Meta', type: 'sitemap', url: 'https://dev.meta.ai/sitemap.xml', every: 15, watch: /^https:\/\/dev\.meta\.ai\/(?:docs|models|products|resources)\/[^/]+/ },
  // Mistral
  { name: 'mistral-news', lab: 'Mistral', type: 'rss', url: 'https://mistral.ai/news/rss', every: 4 },
  {
    name: 'mistral-changelog',
    lab: 'Mistral',
    type: 'changelog',
    split: 'bullets',
    url: 'https://docs.mistral.ai/llms/resources/release-notes/llms.txt',
    page: 'https://docs.mistral.ai/resources/release-notes',
    every: 4,
    link: (href) => `https://docs.mistral.ai${href.replace(/^\/llms\//, '/').replace(/\/llms\.txt$/, '')}`,
    detail: (href) => `https://docs.mistral.ai${href}`,
  },
  { name: 'mistral-models', lab: 'Mistral', type: 'models', url: 'https://docs.mistral.ai/llms/models/llms.txt', page: 'https://docs.mistral.ai/models', every: 10, ids: mistralIds },
  {
    name: 'mistral-docs',
    lab: 'Mistral',
    type: 'sitemap',
    links: true,
    url: 'https://docs.mistral.ai/llms.txt',
    every: 15,
    map: (url) => url.replace(/^(https:\/\/docs\.mistral\.ai)\/llms\//, '$1/').replace(/\/llms\.txt$/, ''),
    detail: (url) => `${url.replace(/^(https:\/\/docs\.mistral\.ai)\//, '$1/llms/')}/llms.txt`,
    watch: /^https:\/\/docs\.mistral\.ai\/(?!resources\/release-notes|api\/)[^/]+/,
  },
  { name: 'mistral-sitemap', lab: 'Mistral', type: 'sitemap', url: 'https://mistral.ai/sitemap-0.xml', every: 15, watch: /^https:\/\/mistral\.ai\/(?:products|solutions|industry)\/[^/]+/ },
  // OpenRouter
  { name: 'openrouter-blog', lab: 'OpenRouter', type: 'rss', url: 'https://openrouter.ai/blog/feed.xml', every: 4 },
  { name: 'openrouter-changelog', lab: 'OpenRouter', type: 'changelog', split: 'none', url: 'https://openrouter.ai/docs/changelog.md', page: 'https://openrouter.ai/docs/changelog', every: 15, subject: (entry) => `OpenRouter API changes, ${entry.heading}` },
  { name: 'openrouter-docs', lab: 'OpenRouter', type: 'sitemap', url: 'https://openrouter.ai/docs/sitemap.xml', every: 15, watch: /^https:\/\/openrouter\.ai\/docs\/(?!api\/|api-reference\/)[^/]+/ },
];

/* Text ---------------------------------------------------------------------------- */

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—', hellip: '…', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', middot: '·', copy: '©', reg: '®', trade: '™' };
const point = (code) => (code > 0 && code < 0x110000 ? String.fromCodePoint(code) : ' ');

/** HTML entities as the characters they stand for. */
export function decode(text) {
  return String(text ?? '')
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => point(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, n) => point(Number(n)))
    .replace(/&([a-z]+);/gi, (all, name) => ENTITIES[name.toLowerCase()] ?? all);
}

const squash = (text) => String(text ?? '').replace(/\s+/g, ' ').trim();
const clip = (text, max) => (text.length <= max ? text : `${text.slice(0, max - 1).replace(/\s+\S*$/, '')}…`);
const stripTags = (html) => squash(decode(String(html ?? '').replace(/<(script|style|noscript|svg|template)\b[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, ' ')));

/** Markdown as plain text: links by their words, no emphasis marks, no template tags. */
export function plain(markdown) {
  return squash(
    String(markdown ?? '')
      .replace(/\{%[\s\S]*?%\}/g, ' ')
      .replace(/<[^>\n]+>/g, ' ')
      .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
      .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/^\s{0,3}(?:#{1,6}|>)\s*/gm, '')
      .replace(/^\s*[*+-]\s+/gm, '')
      .replace(/\*\*|__|`/g, '')
      .replace(/\\([_*`[\]()#.>-])/g, '$1'),
  );
}

const firstSentence = (text) => {
  const end = text.search(/[.!?](?:\s|$)/);
  return clip(end > 20 && end < 200 ? text.slice(0, end + 1) : text, 200);
};

/** A short, stable stand-in for a key (kept instead of the key itself). */
export function hash(text) {
  let a = 0x811c9dc5;
  let b = 0x1b873593;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193);
    b = Math.imul(b ^ c, 0x5bd1e995) ^ (b >>> 13);
  }
  return (a >>> 0).toString(36) + (b >>> 0).toString(36);
}

const letters = (text) => String(text ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '');

/* Models named in an entry --------------------------------------------------------- */

// Nothing from a Chinese lab is tracked, drawn or posted about.
const CHINESE = /deepseek|qwen|\bkimi\b|moonshot ai|zhipu|\bz\.ai\b|\bzai-|\bglm[- ]?\d|minimax|\bernie\b|baidu|doubao|bytedance|hunyuan|tencent|alibaba|tongyi|\byi-lightning|\b01\.ai\b|baichuan|sensetime|stepfun|iflytek|\bkling\b|seedance|seedream/i;

const FAMILY = 'gpt|chatgpt|o[1-9]|sora|codex|claude|gemini|gemma|veo|imagen|lyria|grok|muse|llama|mistral|magistral|codestral|devstral|ministral|pixtral|voxtral';
const ID = new RegExp(`(?<![a-z0-9/.-])(?:[a-z0-9-]+/)?(?:${FAMILY})-[a-z0-9]+(?:[-.][a-z0-9]+)*`, 'g');
const NAME = /(?<![A-Za-z0-9-])(?:GPT|ChatGPT|Claude|Gemini|Gemma|Grok|Llama|Muse|Mistral|Veo|Imagen|Sora|Codestral|Devstral|Magistral|Ministral|Pixtral|Voxtral|Nano Banana)(?:[- ][A-Z][A-Za-z]+){0,2}[- ]\d{1,2}(?:\.\d+)*(?![\d-])(?: (?!(?:Is|Are|The|And|In|On|For|With|Now|Has|Was|Will|Can|Our|To|At|By|From|As|It|We|This|That|Or|API|Model|Models)\b)[A-Z][a-z]+)?/g;

/**
 * The models an entry names: API ids written out ("gpt-6.3-sol") and names
 * ("GPT-6.3 Sol"). `given` are ids the entry lists outright (a changelog's
 * "Model:" tags). Returns { models, ids }: what to tell the bot, and every
 * spelling an id might take, for t.announce.
 */
export function modelsIn(text, given = []) {
  const source = String(text ?? '');
  const found = [...given];
  for (const [id] of source.matchAll(ID)) if (/\d/.test(id) && !/\.(?:md|txt|html|json|xml)$/.test(id)) found.push(id.replace(/\.$/, ''));
  const names = (source.match(NAME) ?? []).map(squash);
  const models = [];
  const ids = new Set();
  const taken = new Set();
  for (const id of found) {
    if (CHINESE.test(id) || taken.has(letters(id))) continue;
    taken.add(letters(id));
    models.push(id);
    ids.add(id);
  }
  for (const name of names) {
    if (CHINESE.test(name)) continue;
    const words = name.toLowerCase().split(/[\s-]+/);
    // "GPT-6.3 Sol" may be gpt-6.3-sol or gpt-6-3-sol; "Claude Opus 5.5" is claude-opus-5-5.
    for (const end of /^[a-z]/.test(words.at(-1)) && words.length > 2 ? [words.length, words.length - 1] : [words.length]) {
      const dotted = words.slice(0, end).join('-');
      ids.add(dotted);
      ids.add(dotted.replace(/\./g, '-'));
    }
    if (taken.has(letters(name))) continue;
    taken.add(letters(name));
    models.push(name);
  }
  return { models: models.slice(0, 20), ids: [...ids].slice(0, 60) };
}

/* Dates ----------------------------------------------------------------------------- */

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const monthOf = (word) => {
  const w = String(word).toLowerCase();
  const m = MONTHS.indexOf(w.slice(0, 3));
  return m >= 0 && 'january february march april may june july august september october november december'.split(' ')[m].startsWith(w) ? m : -1;
};
const two = (n) => String(n).padStart(2, '0');
// A day's entries may be written late in a US evening: the day is given until noon UTC of the next.
const day = (y, m, d) => (d >= 1 && d <= 31 && y > 2000 && y < 2100 ? { at: `${y}-${two(m + 1)}-${two(d)}`, until: Date.UTC(y, m, d + 1, 12) } : null);
const month = (y, m) => ({ at: `${y}-${two(m + 1)}`, until: Date.UTC(y, m + 1, 1, 12), context: true });

/**
 * A changelog heading as a date, or null when it isn't one. `ctx` carries the
 * year from a "December, 2026" heading down to the "Dec 6" ones under it.
 */
function headingDate(text, ctx, now) {
  let m;
  if ((m = text.match(/^(?:[A-Za-z]+,\s*)?([A-Za-z]{3,9})\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})$/)) && monthOf(m[1]) >= 0) return day(Number(m[3]), monthOf(m[1]), Number(m[2]));
  if ((m = text.match(/^(\d{4})[.\-/](\d{1,2})[.\-/](\d{1,2})$/))) return day(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  if ((m = text.match(/^([A-Za-z]{3,9}),?\s+(\d{4})$/)) && monthOf(m[1]) >= 0) {
    ctx.year = Number(m[2]);
    return month(ctx.year, monthOf(m[1]));
  }
  if ((m = text.match(/^([A-Za-z]{3,9})\.?\s+(\d{1,2})$/)) && monthOf(m[1]) >= 0 && ctx.year) return day(ctx.year, monthOf(m[1]), Number(m[2]));
  if ((m = text.match(/^([A-Za-z]{3,9})$/)) && monthOf(m[1]) >= 0) {
    // A bare month: this year's, or last year's when it hasn't come yet; each one further down is earlier.
    const at = monthOf(m[1]);
    const today = new Date(now);
    const last = ctx.bare;
    const year = last ? (at < last.month ? last.year : last.year - 1) : at <= today.getUTCMonth() ? today.getUTCFullYear() : today.getUTCFullYear() - 1;
    ctx.bare = { year, month: at };
    return month(year, at);
  }
  return null;
}

/* Parsers --------------------------------------------------------------------------- */

const cdata = (text) => String(text ?? '').replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, (_, inner) => inner.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'));
const tag = (block, name) => {
  const m = block.match(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, 'i'));
  return m ? decode(cdata(m[1])).trim() : '';
};
const https = (url) => (/^https:\/\/[^\s"'<>]{4,780}$/.test(url ?? '') ? url : null);

/** HTML as rough markdown: headings, bullets and bold kept, everything else as text. */
export function htmlToMarkdown(html) {
  let body = String(html ?? '').replace(/<(script|style|noscript|svg|template|nav|header|footer)\b[\s\S]*?<\/\1>/gi, ' ');
  const main = body.match(/<(main|article)\b[\s\S]*<\/\1>/i);
  if (main) body = main[0];
  return decode(
    body
      .replace(/\s+/g, ' ')
      .replace(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/gi, (_, level, inner) => `\n${'#'.repeat(Number(level))} ${inner.replace(/<[^>]+>/g, '')}\n`)
      .replace(/<li\b[^>]*>/gi, '\n* ')
      .replace(/<\/?(?:strong|b)\b[^>]*>/gi, '**')
      .replace(/<(?:br|\/p|\/div|\/li|\/ul|\/ol|\/tr)\b[^>]*>/gi, '\n')
      .replace(/<[^>]+>/g, ''),
  );
}

/**
 * A feed's entries: { count, items: [{ key, subject, url, text, picture, at,
 * until }] }, or null when it isn't a feed. `count` is every entry, kept or not. `split` cuts a release-notes entry (one per day, added
 * to through the day) into its notes.
 */
export function parseFeed(body, source = {}) {
  if (!/<(?:rss|feed|rdf:RDF)[\s>]/i.test(body)) return null;
  const items = [];
  let count = 0;
  for (const [block] of body.matchAll(/<(item|entry)(?:\s[^>]*)?>[\s\S]*?<\/\1>/g)) {
    const title = squash(tag(block, 'title').replace(/<[^>]+>/g, ''));
    const links = [...block.matchAll(/<link\b[^>]*\bhref="([^"]+)"[^>]*>/g)];
    const link = decode((links.find((m) => /rel="alternate"/.test(m[0])) ?? links.find((m) => !/rel="/.test(m[0])) ?? links[0])?.[1] ?? tag(block, 'link'));
    const guid = tag(block, 'guid') || tag(block, 'id') || link;
    if (!guid || (!title && !link)) continue;
    count++;
    const when = Date.parse(tag(block, 'pubDate') || tag(block, 'published') || tag(block, 'updated') || tag(block, 'dc:date'));
    const html = tag(block, 'content:encoded') || tag(block, 'content') || tag(block, 'description') || tag(block, 'summary');
    const picture = https(decode(block.match(/<(?:media:content|media:thumbnail|enclosure)\b[^>]*\burl="([^"]+)"/)?.[1] ?? html.match(/<img\b[^>]*\bsrc="([^"]+)"/)?.[1] ?? ''));
    if (source.only && !source.only.test(`${title} ${[...block.matchAll(/<category\b[^>]*>([\s\S]*?)<\/category>/g)].map((m) => decode(cdata(m[1]))).join(' ')}`)) continue;
    const dated = Number.isNaN(when) ? { at: null, until: null } : { at: new Date(when).toISOString(), until: when };
    if (!source.split) {
      items.push({ key: guid, subject: title || link, url: https(link), text: stripTags(html), raw: `${title}\n${stripTags(html)}`, picture, ...dated });
      continue;
    }
    // One note per heading; a heading with nothing under it ("Feature") labels the note that follows.
    let note = null;
    const notes = [];
    for (const line of htmlToMarkdown(html).split('\n')) {
      const heading = line.match(/^#{1,6}\s+(.*)$/);
      if (heading && note && !note.body.length) note.heads.push(squash(heading[1]));
      else if (heading) notes.push((note = { heads: [squash(heading[1])], body: [] }));
      else if (line.trim()) (note ?? (notes.push((note = { heads: [], body: [] })), note)).body.push(line);
    }
    for (const one of notes) {
      const text = plain(one.body.join('\n'));
      if (!text) continue;
      const lead = one.heads.length > 1 ? one.heads.at(-1) : one.body[0].match(/^\s*\*\*(.+?)\*\*\s*$/)?.[1];
      const subject = squash(lead ?? firstSentence(text));
      const label = one.heads[0] && one.heads[0] !== subject ? `${one.heads[0]}: ` : '';
      const on = Number.isNaN(when) ? { at: null, until: null } : { at: dated.at.slice(0, 10), until: when + 36 * 3_600_000 };
      items.push({ key: `${guid}|${letters(subject).slice(0, 80)}`, subject, url: https(link), text: `${label}${text}`, raw: `${subject}\n${text}`, picture: null, ...on });
    }
  }
  return { count, items };
}

const LOCALE = /^\/(?:intl\/[^/]+|[a-z]{2}[-_](?:[A-Z]{2}|[a-z]{2}|419|Han[st])|de|fr|es|it|ja|ko|pt|zh|nl|pl|tr|ru|ar|id|th|vi|sv|da|no|fi|cs|he|hi|uk)(?:\/|$)/;
const NOISE = /\/(?:legal|careers?|jobs?|privacy(?:-[a-z-]+)?|terms(?:-[a-z-]+)?|polic(?:y|ies)|cookies?(?:-[a-z-]+)?|login|sign-?(?:in|up)|contact|press-kit|brand|events?|authors?|tags?|categor(?:y|ies)|search|subscribe|unsubscribe|page\/\d+)(?:\/|$)/i;

/**
 * The URLs a sitemap (or, with `links`, an llms.txt or index page) lists that
 * are worth watching: { count, items: [{ key, url, until }] }. `count` is every
 * URL found, watched or not, so that a page that lost most of them reads as broken.
 */
export function parseUrls(body, source) {
  const found = [];
  if (!source.links) {
    if (!/<(?:urlset|sitemapindex)[\s>]/i.test(body)) return null;
    for (const [block] of body.matchAll(/<url\b[^>]*>[\s\S]*?<\/url>/g)) {
      const loc = decode(squash(block.match(/<loc>([\s\S]*?)<\/loc>/)?.[1] ?? ''));
      if (loc) found.push({ loc, lastmod: Date.parse(squash(block.match(/<lastmod>([\s\S]*?)<\/lastmod>/)?.[1] ?? '')) });
    }
  } else {
    for (const m of body.matchAll(/\]\(([^)\s]+)\)|\bhref="([^"]+)"/g)) found.push({ loc: decode(m[1] ?? m[2]), lastmod: NaN });
  }
  const items = new Map();
  for (const { loc, lastmod } of found) {
    let url;
    try {
      url = new URL(loc, source.url);
    } catch {
      continue;
    }
    url.hash = '';
    url.search = '';
    let href = url.href.replace(/\/$/, '');
    if (source.map) href = source.map(href);
    if (!href || !href.startsWith('https://') || !source.watch.test(href)) continue;
    const path = new URL(href).pathname;
    if (LOCALE.test(path) || NOISE.test(path) || items.has(href)) continue;
    items.set(href, { key: href, url: href, until: Number.isNaN(lastmod) ? null : lastmod });
  }
  return { count: found.length, items: [...items.values()] };
}

/**
 * A changelog's entries, newest markup or old: [{ key, subject, url, text, at,
 * until, given, href }]. The page is cut at its date headings; within a day,
 * `split` says what one entry is: 'sub' (each heading under the date),
 * 'bullets' (each top-level bullet), or 'none' (the whole day).
 */
export function parseChangelog(body, source, now = Date.now()) {
  const text = source.html ? htmlToMarkdown(body) : String(body ?? '');
  const ctx = {};
  const sections = [];
  let section = null;
  for (const line of text.split('\n')) {
    const h = line.match(/^(#{1,6})\s+(.*)$/) ?? line.match(/^()\*\*([^*]+)\*\*\s*$/);
    if (h) {
      const level = h[1].length || 7;
      const id = h[2].match(/\{%\s*id="([^"]+)"\s*%\}/)?.[1] ?? null;
      const words = plain(h[2]);
      const date = headingDate(words, ctx, now);
      if (date) {
        sections.push((section = { ...date, level, id, heading: words, lines: [], subs: [] }));
        continue;
      }
      if (section && source.split === 'sub' && level > section.level && level < 7) {
        section.subs.push({ title: words, lines: [] });
        continue;
      }
    }
    if (section) (section.subs.at(-1) ?? section).lines.push(line);
  }
  const entries = [];
  const add = (section, title, lines, extra = {}) => {
    let body = lines.join('\n').trim();
    // OpenAI heads an entry with its tags: "Feature · Model: gpt-6.3-sol · API: v1/responses".
    const tags = body.match(/^([A-Z][A-Za-z ]{2,24})((?:\s·\s[^\n]+)?)\n/);
    const given = [];
    if (tags && (tags[2] || /^(?:Feature|Update|Announcement|Fix|Deprecation|Deprecated|Breaking change|Change|Changed|New)$/.test(tags[1].trim()))) {
      for (const m of tags[0].matchAll(/Model:\s*([a-z0-9][a-z0-9.:_/-]*)/g)) given.push(m[1]);
      body = body.slice(tags[0].length);
    }
    const said = plain(body);
    if (!title && !said) return;
    const subject = clip(title || firstSentence(said), 300);
    const entry = { ...section, title };
    entries.push({
      key: `${extra.at ?? section.at}|${letters(title || said).slice(0, 80)}`,
      subject: source.subject ? source.subject(entry) : subject,
      url: extra.url ?? (source.page ?? source.url) + (source.anchor?.(entry) ? `#${source.anchor(entry)}` : ''),
      text: said || title,
      raw: `${title ?? ''}\n${body}`,
      at: extra.at ?? section.at,
      until: extra.until ?? section.until,
      given,
      href: extra.href ?? null,
    });
  };
  for (const one of sections) {
    if (source.split === 'sub' && one.subs.length) {
      for (const sub of one.subs) add(one, sub.title, sub.lines);
      continue;
    }
    const bullets = [];
    if (source.split === 'bullets') {
      for (const line of one.lines) {
        if (/^[*+-]\s+\S/.test(line)) bullets.push([line.replace(/^[*+-]\s+/, '')]);
        else if (bullets.length) bullets.at(-1).push(line);
      }
    }
    if (bullets.length) {
      for (const lines of bullets) {
        // Mistral lists "2026-12-03 — [Title](link) (tags)"; Google leads a bullet with its bold title.
        const listed = lines[0].match(/^(\d{4})-(\d{2})-(\d{2})\s+[—–-]\s+\[([^\]]+)\]\(([^)\s]+)\)\s*(.*)$/);
        if (listed) {
          const on = day(Number(listed[1]), Number(listed[2]) - 1, Number(listed[3]));
          add(one, plain(listed[4]), [listed[6].replace(/^\((.*)\)$/, '$1')], { ...(on ?? {}), url: source.link?.(listed[5]), href: listed[5] });
          continue;
        }
        const bold = lines[0].match(/^\*\*(.+?)\*\*:?\s*(.*)$/s);
        if (bold) add(one, plain(bold[1]).replace(/:$/, ''), [bold[2], ...lines.slice(1)]);
        else add(one, null, lines);
      }
      continue;
    }
    // A month heading with days under it holds nothing of its own.
    if (one.lines.some((line) => line.trim())) add(one, null, one.lines);
  }
  return entries;
}

/** What a page says about itself: { title, text, picture, published }. Markdown and llms.txt pages too. */
export function pageDetails(body, type = '') {
  const source = String(body ?? '');
  if (!/<html[\s>]|<head[\s>]|<meta\s/i.test(source.slice(0, 4000)) && !/html/i.test(type)) {
    const title = source.match(/^#\s+(.+)$/m)?.[1] ?? source.match(/^title:\s*(.+)$/m)?.[1] ?? '';
    const rest = source.replace(/^---\n[\s\S]*?\n---\n/, '').replace(/^#\s+.+$/m, '').replace(/^Source:.*$/m, '');
    return { title: plain(title), text: clip(plain(rest), TEXT), picture: null, published: null };
  }
  const meta = {};
  for (const [one] of source.matchAll(/<meta\s[^>]*>/gi)) {
    const name = one.match(/\b(?:property|name)=["']?([^"'\s>]+)/i)?.[1]?.toLowerCase();
    const said = one.match(/\bcontent=(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
    const content = said?.[1] ?? said?.[2] ?? said?.[3];
    if (name && content && !(name in meta)) meta[name] = squash(decode(content));
  }
  const fromTitle = squash(decode(source.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? '')).replace(/\s+[|\\–—-]\s+[^|\\–—-]{2,40}$/, '');
  const title = meta['og:title'] || meta['twitter:title'] || fromTitle;
  const description = meta['og:description'] || meta.description || meta['twitter:description'] || '';
  const published = meta['article:published_time'] || source.match(/"datePublished"\s*:\s*"([^"]+)"/)?.[1] || null;
  let main = source.replace(/<(script|style|noscript|svg|template|nav|header|footer|aside|form|button)\b[\s\S]*?<\/\1>/gi, ' ');
  main = main.match(/<article\b[\s\S]*<\/article>/i)?.[0] ?? main.match(/<main\b[\s\S]*<\/main>/i)?.[0] ?? main.match(/<body\b[\s\S]*/i)?.[0] ?? '';
  let opening = stripTags(main.replace(/<h1\b[\s\S]*?<\/h1>/i, ' '));
  if (title && opening.startsWith(title)) opening = opening.slice(title.length).trim();
  const text = description && !opening.startsWith(description.slice(0, 40)) ? `${description} ${opening}` : opening || description;
  return { title, text: clip(squash(text), TEXT), picture: https(meta['og:image'] ?? meta['twitter:image'] ?? ''), published: published && !Number.isNaN(Date.parse(published)) ? new Date(published).toISOString() : null };
}

/* A run ------------------------------------------------------------------------------ */

async function get(t, url, headers = {}) {
  return t.fetcher(url, { headers: { 'User-Agent': UA, Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,text/markdown,text/plain;q=0.8,*/*;q=0.5', ...headers }, redirect: 'follow', signal: AbortSignal.timeout(TIMEOUT_MS) });
}

const titleFromUrl = (url) => {
  const last = decodeURIComponent(new URL(url).pathname.split('/').filter(Boolean).at(-1) ?? '').replace(/[-_]+/g, ' ');
  return last ? last[0].toUpperCase() + last.slice(1) : url;
};

const row = (source, item, extra = {}) => {
  const { models, ids } = modelsIn(item.raw ?? `${item.subject}\n${item.text}`, item.given ?? []);
  return {
    ids,
    row: {
      kind: 'announcement',
      lab: source.lab,
      subject: clip(squash(item.subject), 300),
      url: https(item.url) ?? source.page ?? source.url,
      ref: `${source.name}:${item.key}`,
      data: { source: source.name, text: clip(squash(item.text ?? ''), TEXT), picture: item.picture ?? null, models, published_at: item.at ?? null, ...extra },
    },
  };
};

/**
 * Asks one source and returns { rows, ids } for what is new on it. `meta` is
 * the source's note between runs ({ at, etag, lm, hash, n }) and is updated in place.
 */
async function poll(source, meta, t, now, budget) {
  const out = { rows: [], ids: [] };
  meta.at = now;
  const headers = {};
  if (meta.etag) headers['If-None-Match'] = meta.etag;
  if (meta.lm) headers['If-Modified-Since'] = meta.lm;
  const response = await get(t, source.url, headers);
  if (response.status === 304) return out;
  if (response.status !== 200) throw new Error(`answered ${response.status}`);
  const body = await response.text();
  const digest = hash(body);
  const validators = { etag: response.headers.get('etag'), lm: response.headers.get('last-modified') };
  if (digest === meta.hash) return Object.assign(meta, validators) && out;

  let items;
  let count;
  if (source.type === 'rss') ({ items, count } = parseFeed(body, source) ?? {});
  else if (source.type === 'changelog') items = parseChangelog(body, source, now);
  else if (source.type === 'models') items = [...new Set(source.ids(body))].map((id) => ({ key: id, id }));
  else ({ items, count } = parseUrls(body, source) ?? {});
  count ??= items?.length ?? 0;
  // Nothing to read, or most of what was there gone: a broken page, not news. Asked again next time.
  if (!items || !count || (meta.n && count < meta.n / 2)) throw new Error(`an odd answer: ${count} entries where there were ${meta.n ?? 'none yet'}`);

  const state = await t.getState(`seen:${source.name}`);
  if (!state?.keys) {
    await t.setState(`seen:${source.name}`, { keys: items.map((item) => hash(item.key)), pending: {} });
    Object.assign(meta, validators, { hash: digest, n: count });
    return out;
  }
  const seen = new Set(state.keys);
  const pending = state.pending ?? {};
  const fresh = [];
  for (const item of items) {
    const key = hash(item.key);
    if (seen.has(key) || fresh.some((one) => one.hashed === key)) continue;
    fresh.push({ ...item, hashed: key });
  }
  let settled = true;
  const keep = (item) => void (seen.add(item.hashed), state.keys.push(item.hashed), delete pending[item.hashed]);
  if (fresh.length > MAX_NEW) {
    console.warn(`news: ${source.name} shows ${fresh.length} new entries at once; taken as the site moving, none reported`);
    fresh.forEach(keep);
  } else if (source.type === 'models') {
    const ids = fresh.filter((item) => !CHINESE.test(item.id)).map((item) => item.id);
    fresh.forEach(keep);
    if (ids.length) {
      const lines = body.split('\n');
      const text = ids.map((id) => plain(lines.find((line) => line.includes(id)) ?? id).slice(0, 280)).join(' ');
      const made = row(source, { key: [...ids].sort().join(','), subject: `${source.lab}'s models documentation now lists ${ids.join(', ')}`, url: ids.length === 1 ? source.modelUrl?.(ids[0]) : null, text, given: ids, raw: '' });
      out.rows.push(made.row);
      out.ids.push(...ids, ...made.ids);
    }
  } else {
    for (const item of fresh) {
      const old = (until) => until != null && now - until > FRESH_MS;
      if (old(item.until) || CHINESE.test(item.subject ?? '')) {
        keep(item);
        continue;
      }
      // A new URL, or a changelog entry with a page of its own: the page says what it is.
      const page = source.type === 'sitemap' ? (source.detail?.(item.url) ?? item.url) : item.href && source.detail ? source.detail(item.href) : source.type === 'rss' && !item.text ? item.url : null;
      if (page) {
        if (budget.pages <= 0) {
          settled = false;
          continue;
        }
        budget.pages--;
        let details = null;
        try {
          const answer = await get(t, page);
          if (answer.status === 200) details = pageDetails(await answer.text(), answer.headers.get('content-type') ?? '');
        } catch {}
        if (!details?.title && source.type === 'sitemap') {
          // Not there yet, or it wouldn't answer: tried again, then told by its address alone.
          pending[item.hashed] = (pending[item.hashed] ?? 0) + 1;
          if (pending[item.hashed] < PAGE_TRIES) {
            settled = false;
            continue;
          }
          details = { title: titleFromUrl(item.url), text: '', picture: null, published: null };
        }
        if (details) {
          if (details.published && old(Date.parse(details.published))) {
            keep(item);
            continue;
          }
          if (source.type === 'sitemap') Object.assign(item, { subject: details.title, at: details.published ?? (item.until ? new Date(item.until).toISOString() : null) });
          Object.assign(item, { text: [item.text, details.text].filter(Boolean).join(' — '), picture: item.picture ?? details.picture, raw: `${item.subject}\n${details.text}` });
          if (CHINESE.test(item.subject)) {
            keep(item);
            continue;
          }
        }
      }
      keep(item);
      const made = row(source, item);
      out.rows.push(made.row);
      out.ids.push(...made.ids);
    }
  }
  if (fresh.length) {
    if (state.keys.length > MAX_SEEN) state.keys = state.keys.slice(-MAX_SEEN);
    await t.setState(`seen:${source.name}`, { keys: state.keys, pending });
  }
  // With pages still to open, the source is read again next time whatever its validators say.
  Object.assign(meta, settled ? { ...validators, hash: digest } : { etag: null, lm: null, hash: null }, { n: count });
  return out;
}

/** One run over the sources that are due. `sources` and `now` are the tests' to set. */
export async function checkSources(sources, t, now = Date.now()) {
  const meta = (await t.getState('meta')) ?? {};
  const due = sources
    // Half a minute's grace: the cron never fires on the second.
    .map((source) => ({ source, late: (now - (meta[source.name]?.at ?? 0) + 30_000) / (source.every * 60_000) }))
    .filter(({ late }) => late >= 1)
    .sort((a, b) => b.late - a.late)
    .slice(0, MAX_SOURCES)
    .map(({ source }) => source);
  if (!due.length) return [];
  const budget = { pages: MAX_PAGES };
  const rows = [];
  const ids = [];
  const queue = [...due];
  const worker = async () => {
    for (let source = queue.shift(); source; source = queue.shift()) {
      const note = (meta[source.name] ??= {});
      try {
        const found = await poll(source, note, t, now, budget);
        rows.push(...found.rows);
        ids.push(...found.ids);
        note.fails = 0;
      } catch (error) {
        note.fails = (note.fails ?? 0) + 1;
        // Said once when it starts failing, then hourly: a source that is down stays down for a while.
        if (note.fails === 1 || note.fails % 30 === 0) console.warn(`news: ${source.name} (${source.url}) failed ${note.fails} time(s): ${error?.message ?? error}`);
      }
    }
  };
  await Promise.all(Array.from({ length: 6 }, worker));
  // Sources no longer watched leave the notes.
  const names = new Set(sources.map((source) => source.name));
  for (const name of Object.keys(meta)) if (!names.has(name)) delete meta[name];
  await t.setState('meta', meta);
  if (ids.length) await t.announce([...new Set(ids)]);
  return rows;
}

/* Newsletters, from our own mailbox ----------------------------------------------- */

const MAILBOX = 'news@vectorbench.ai';
/** How many of the messages that weren't read as an issue are remembered (state `news:mailbox-skipped`). */
const SKIPPED_KEPT = 30;
/**
 * Whose mail is believed: a lab's own domains and anything under them
 * (email.openai.com, mail.anthropic.com). Never an email provider's shared
 * domain, and never one whose mail can carry a stranger's words: google.com
 * sends Docs shares and Calendar invites, x.com sends notifications, so Google
 * is believed by exact address there.
 */
export const SENDERS = [
  { lab: 'OpenAI', slug: 'openai', domains: ['openai.com', 'chatgpt.com'] },
  { lab: 'Anthropic', slug: 'anthropic', domains: ['anthropic.com', 'claude.com', 'claude.ai'] },
  { lab: 'Google', slug: 'google', domains: ['deepmind.google', 'deepmind.com'], addresses: ['googledev-noreply@google.com', 'thekeyword-noreply@google.com'], sites: ['google.com', 'blog.google', 'google.dev'] },
  { lab: 'xAI', slug: 'xai', domains: ['x.ai', 'spacexsi.com', 'grok.com'] },
  { lab: 'Meta', slug: 'meta', domains: ['meta.com', 'meta.ai', 'fb.com'] },
  { lab: 'Mistral', slug: 'mistral', domains: ['mistral.ai'] },
  { lab: 'OpenRouter', slug: 'openrouter', domains: ['openrouter.ai'] },
];

const under = (host, domains) => domains.some((domain) => host === domain || host.endsWith(`.${domain}`));
/** The lab a From address belongs to, or null: "openai.com.evil.example" and "0penai.com" are nobody's. */
export function senderOf(address) {
  const m = String(address ?? '').trim().toLowerCase().match(/^[^@\s<>"]+@([a-z0-9.-]+)$/);
  if (!m) return null;
  return SENDERS.find((one) => under(m[1], one.domains) || one.addresses?.includes(m[0])) ?? null;
}

const NOT_AN_ISSUE = /\bconfirm|\bverif(?:y|ication)|\bwelcome\b|you(?:'|’| a)re (?:in|subscribed|on the list)|thanks for (?:subscribing|signing|joining)|\bsubscription\b|\breceipt\b|\binvoice\b|\bpayment\b|\bpassword\b|\bsign[- ]?in\b|\blog[- ]?in\b|\bsecurity (?:alert|code)\b|\bcode\b|\binvit(?:ed|ation|es)\b|\bshared (?:with|a)\b|action required|your (?:account|order)\b/i;
const NOT_CONTENT = /unsub|opt-?out|preferences|manage|email-settings|list-manage|privacy|terms/i;
const WEB_VERSION = /view (?:this |it |email |this email )?(?:in|on) (?:your |a |the )?(?:web )?browser|view (?:it |this email )?online|read (?:it |this |this email )?online|web version|view as a web ?page|read (?:it |this )?on the web|open in (?:your )?browser/i;
const FOOTER = /unsubscribe|manage (?:your )?(?:email )?preferences|update your (?:email )?preferences|email preferences|you(?:'|’| a)re receiving this|you received this (?:email|message)|no longer (?:want|wish) to receive|this (?:email|message) was sent to/i;

// An address that carries our subscription in it (a token, a query) is not one to post.
const personal = (url) => {
  for (const key of [...url.searchParams.keys()]) if (/^utm_/i.test(key)) url.searchParams.delete(key);
  if (url.search) return true;
  return url.pathname.split('/').some((part) => part.length >= 16 && (!/^[a-z0-9]+(?:[-_.][a-z0-9]+)*$/.test(part) || !/[-_.]/.test(part) || part.split(/[-_.]/).some((bit) => bit.length >= 12 && /\d/.test(bit) && /[a-z]/.test(bit))));
};
const publicUrl = (address, sender) => {
  try {
    const url = new URL(address);
    url.hash = '';
    return url.protocol === 'https:' && under(url.hostname.toLowerCase(), [...sender.domains, ...(sender.sites ?? [])]) && !personal(url) ? url.href : null;
  } catch {
    return null;
  }
};

/**
 * A message from the mailbox as a newsletter issue: { subject, text, link },
 * or null when it isn't one. `link` is where its "view in browser" points, if anywhere.
 */
export function readIssue(message) {
  const subject = squash(message.subject);
  if (!subject || NOT_AN_ISSUE.test(subject)) return null;
  const html = String(message.html_body ?? '');
  const written = String(message.text_body ?? '');
  const links = [...html.matchAll(/<a\b[^>]*\bhref=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi)].map((m) => ({ url: decode(m[1]).trim(), label: stripTags(m[2]) }));
  for (const [url] of written.matchAll(/https:\/\/[^\s<>()\[\]"']+/g)) links.push({ url, label: '' });
  const inText = written.match(new RegExp(`(?:${WEB_VERSION.source})[^\\n]{0,30}\\n?[\\s:(<\\[]*(https:\\/\\/[^\\s<>()\\[\\]"']+)`, 'i'))?.[1];
  const web = links.find((one) => WEB_VERSION.test(one.label) && !NOT_CONTENT.test(`${one.url} ${one.label}`))?.url ?? (inText && !NOT_CONTENT.test(inText) ? inText : null);
  // A newsletter has a way out at the bottom and somewhere to go; a confirmation or an invitation has neither.
  if (!FOOTER.test(written) && !FOOTER.test(stripTags(html))) return null;
  if (!links.some((one) => /^https:\/\//.test(one.url) && one.url !== web && !NOT_CONTENT.test(`${one.url} ${one.label}`) && !WEB_VERSION.test(one.label))) return null;
  const body = written.trim().length >= 200 ? written.replace(/^[ \t]*[-=_*]{3,}[ \t]*$/gm, ' ') : htmlToMarkdown(html.replace(/<head\b[\s\S]*?<\/head>|<title\b[\s\S]*?<\/title>/gi, ' ').replace(/<(div|span|p|td)\b[^>]*display:\s*none[^>]*>[\s\S]*?<\/\1>/gi, ' '));
  let text = plain(body.replace(/[<(\[]?\s*https?:\/\/[^\s<>()\[\]"']+\s*[>)\]]?/g, ' ')).replace(/[\u200b-\u200f\u034f\ufeff\u00ad\u2060]/g, '');
  const footer = text.search(FOOTER);
  if (footer > 0) text = text.slice(0, footer).replace(/[^.!?…]*$/, (tail) => (tail.length < 200 ? '' : tail));
  text = squash(text.replace(new RegExp(`(?:${WEB_VERSION.source})[\\s:.|]*`, 'gi'), ' '));
  if (text.startsWith(subject)) text = text.slice(subject.length).trim();
  return { subject, text, link: web };
}

/**
 * The newsletter issues that reached news@vectorbench.ai since the last look.
 * `db` is the mail Worker's database (env.MAIL); without it there is nothing to read.
 */
export async function checkMailbox(db, t) {
  if (!db) return [];
  const state = await t.getState('mailbox');
  if (!state) {
    const newest = await db.prepare(`SELECT max(id) AS id FROM messages WHERE envelope_to = ?`).bind(MAILBOX).first();
    await t.setState('mailbox', { last: newest?.id ?? '' });
    return [];
  }
  const { results } = await db
    .prepare(`SELECT id, received_at, from_address, subject, text_body, html_body, dkim, dmarc FROM messages WHERE envelope_to = ?1 AND id > ?2 ORDER BY id LIMIT 20`)
    .bind(MAILBOX, state.last ?? '')
    .all();
  if (!results.length) return [];
  const rows = [];
  const ids = [];
  const skipped = [];
  let follows = 3;
  for (const message of results) {
    const signed = message.dkim === 'pass' && message.dmarc === 'pass';
    const sender = signed ? senderOf(message.from_address) : null;
    const issue = sender && readIssue(message);
    if (!issue || CHINESE.test(issue.subject)) {
      // Kept for whoever looks after the tracker, never told to the bot: a newsletter that starts
      // arriving from an address SENDERS doesn't list shows up here as "sender".
      skipped.push({ at: message.received_at, from: clip(String(message.from_address ?? ''), 120), subject: clip(squash(message.subject), 80), why: !signed ? 'unsigned' : !sender ? 'sender' : !issue ? 'not an issue' : 'lab' });
      continue;
    }
    let url = null;
    if (issue.link) {
      url = publicUrl(issue.link, sender);
      let onSite = false;
      try {
        onSite = under(new URL(issue.link).hostname.toLowerCase(), [...sender.domains, ...(sender.sites ?? [])]);
      } catch {}
      // A click-tracker in front of the web version: one step, and only an address on the lab's own site is kept.
      if (!url && !onSite && /^https:\/\//.test(issue.link) && follows-- > 0) {
        try {
          const answer = await t.fetcher(issue.link, { method: 'GET', redirect: 'manual', headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(TIMEOUT_MS) });
          const next = answer.status >= 300 && answer.status < 400 ? answer.headers.get('location') : null;
          if (next) url = publicUrl(new URL(next, issue.link).href, sender);
        } catch {}
      }
    }
    const { models, ids: named } = modelsIn(`${issue.subject}\n${issue.text}`);
    ids.push(...named);
    rows.push({
      kind: 'announcement',
      lab: sender.lab,
      subject: clip(issue.subject, 300),
      ...(url ? { url } : {}),
      ref: `newsletter:${sender.slug}:${message.id}`,
      data: { source: `${sender.slug}-newsletter`, text: clip(issue.text, TEXT), picture: null, models, published_at: message.received_at },
    });
  }
  await t.setState('mailbox', { last: results.at(-1).id });
  if (skipped.length) await t.setState('mailbox-skipped', [...((await t.getState('mailbox-skipped')) ?? []), ...skipped].slice(-SKIPPED_KEPT));
  if (ids.length) await t.announce([...new Set(ids)]);
  return rows;
}

export async function check(env, t) {
  const [pages, mail] = await Promise.allSettled([checkSources(SOURCES, t), checkMailbox(env?.MAIL, t)]);
  if (mail.status === 'rejected') console.warn(`news: the mailbox could not be read: ${mail.reason?.message ?? mail.reason}`);
  if (pages.status === 'rejected') throw pages.reason;
  return [...pages.value, ...(mail.status === 'fulfilled' ? mail.value : [])];
}
