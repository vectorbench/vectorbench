// What the build writes for search engines and AI assistants: the template
// the Worker fills for /models/<id>, structured data, robots.txt, the
// IndexNow key and the redirects from retired addresses. The site is built
// once, into .cache/, from the same sources as dist/.

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import site from '../site.config.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const OUT = '.cache/build-seo-test';
const read = (file) => readFileSync(`${ROOT}${OUT}/${file}`, 'utf8');

before(() => {
  execFileSync('node', ['scripts/build.mjs'], { cwd: ROOT, env: { ...process.env, BUILD_DIR: OUT }, stdio: 'pipe' });
});

after(() => rmSync(`${ROOT}${OUT}`, { recursive: true, force: true }));

/** Every JSON-LD block on a built page, parsed. */
const structured = (html) =>
  [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map((m) => JSON.parse(m[1]));

const indexable = site.pages.filter((page) => !page.noindex);

test('the model template has what the Worker fills, and stays out of search', () => {
  const html = read('templates/model.html');
  assert.match(html, /<meta name="robots" content="noindex">/);
  assert.doesNotMatch(html, /rel="canonical"/);
  assert.match(html, /<h1 id="model-name">Model<\/h1>/);
  assert.match(html, /<p class="page-lede" id="model-lede"><\/p>/);
  assert.match(html, /<dl class="model-facts" id="model-facts"><\/dl>/);
  assert.match(html, /<tbody id="rivals-rows"><\/tbody>/);
  for (const id of ['model-name', 'model-lede', 'model-facts', 'rivals-rows']) {
    assert.equal(html.split(`id="${id}"`).length - 1, 1, `one #${id}`);
  }
  const columns = [...html.match(/<table class="rivals">[\s\S]*?<\/thead>/)[0].matchAll(/<th scope="col">([^<]+)<\/th>/g)].map((m) => m[1]);
  assert.deepEqual(columns, ['Against', 'Votes', 'Won', 'Lost', 'Even', 'Win rate', 'Expected']);
  assert.match(html, /<a class="cta" href="\/arena">Vote in the Battle Room<\/a>/);
  assert.match(html, /href="\/leaderboard">The full leaderboard<\/a>/);
  assert.match(html, /href="\/method">How the ranking works<\/a>/);
  // The masthead and footer of every other page.
  assert.match(html, /<header class="masthead">/);
  assert.match(html, /<footer class="site-foot">/);
  // No drawings, and no structured data: the Worker writes its own.
  assert.doesNotMatch(html, /<img|<svg class="drawing"/);
  assert.deepEqual(structured(html), []);
  assert.doesNotMatch(read('sitemap.xml'), /templates|models/);
});

test('every indexable page but the home page has a breadcrumb back to it', () => {
  assert.ok(indexable.length > 5);
  for (const page of indexable) {
    const blocks = structured(read(page.out));
    const crumbs = blocks.filter((block) => block['@type'] === 'BreadcrumbList');
    if (page.route === '/') {
      assert.equal(crumbs.length, 0, 'none on the home page');
      continue;
    }
    assert.equal(crumbs.length, 1, page.route);
    const [home, here] = crumbs[0].itemListElement;
    assert.equal(crumbs[0]['@context'], 'https://schema.org');
    assert.deepEqual(home, { '@type': 'ListItem', position: 1, name: 'VectorBench', item: 'https://vectorbench.ai/' });
    assert.equal(here.position, 2);
    assert.equal(here.item, `https://vectorbench.ai${page.route}`);
    assert.ok(here.name && !here.name.includes('|'), `${page.route} is called ${here.name}`);
  }
  const names = Object.fromEntries(
    indexable.filter((page) => page.route !== '/').map((page) => [page.route, structured(read(page.out)).find((b) => b['@type'] === 'BreadcrumbList').itemListElement[1].name]),
  );
  assert.equal(names['/arena'], 'Battle Room');
  assert.equal(names['/leaderboard'], 'Leaderboard');
  assert.equal(names['/method'], 'Method');
  assert.equal(names['/partners'], 'Partners');
});

test('indexable pages let Google show their picture large; hidden ones stay noindex', () => {
  for (const page of site.pages) {
    const robots = [...read(page.out).matchAll(/<meta name="robots" content="([^"]*)">/g)].map((m) => m[1]);
    assert.deepEqual(robots, page.noindex ? ['noindex'] : ['max-image-preview:large'], page.route);
  }
});

test('pages kept out of search carry no structured data', () => {
  for (const page of site.pages.filter((page) => page.noindex)) {
    assert.deepEqual(structured(read(page.out)), [], page.route);
  }
});

test('the home page says what the site is and who publishes it', () => {
  const blocks = structured(read('index.html'));
  const website = blocks.find((block) => block['@type'] === 'WebSite');
  const organization = blocks.find((block) => block['@type'] === 'Organization');
  assert.equal(website['@id'], 'https://vectorbench.ai/#website');
  assert.equal(website.description, site.pages.find((page) => page.id === 'home').launched.description);
  assert.equal(website.inLanguage, 'en');
  assert.deepEqual(website.publisher, { '@id': 'https://vectorbench.ai/#organization' });
  assert.equal(organization['@id'], 'https://vectorbench.ai/#organization');
  assert.ok(organization.description.length > 20);
  // The other names it goes by, and its own pages elsewhere, so the name is
  // read as this site and not the older projects that share it.
  assert.deepEqual(website.alternateName, site.alternateNames);
  assert.deepEqual(organization.alternateName, site.alternateNames);
  assert.ok(organization.sameAs.includes(site.social.x));
  assert.ok(organization.sameAs.includes(site.open.code));
  assert.ok(organization.sameAs.includes('https://github.com/vectorbench'));
  assert.ok(organization.sameAs.includes('https://huggingface.co/vectorbench'));
  // The title and the first words under the heading name the topic.
  const html = read('index.html');
  assert.match(html.match(/<title>([^<]*)<\/title>/)[1], /VectorBench.*AI SVG benchmark/);
  assert.match(html, /<p class="lede">VectorBench is a blind benchmark of AI SVG generation\./);
  // The leaderboard's Dataset comes from the Worker, with live numbers.
  assert.ok(!structured(read('leaderboard.html')).some((block) => block['@type'] === 'Dataset'));
});

test('every page links the icons, and the manifest describes the app', () => {
  const png = (file) => {
    const bytes = readFileSync(`${ROOT}${OUT}/${file}`);
    return [bytes.readUInt32BE(16), bytes.readUInt32BE(20)];
  };
  for (const page of site.pages) {
    const html = read(page.out);
    // Google's result shows a square icon whose side is a multiple of 48px.
    assert.match(html, /<link rel="icon" href="\/favicon-48.png" type="image\/png" sizes="48x48">/, page.out);
    assert.match(html, /<link rel="icon" href="\/favicon.ico" sizes="any">/, page.out);
    assert.match(html, /<link rel="icon" href="\/favicon.svg" type="image\/svg\+xml">/, page.out);
  }
  assert.deepEqual(png('favicon-48.png'), [48, 48]);
  const svg = read('favicon.svg');
  assert.match(svg, /^<svg xmlns="http:\/\/www.w3.org\/2000\/svg" viewBox="0 0 64 64">/);
  assert.doesNotMatch(svg, /<script|href="http/);

  const manifest = JSON.parse(read('site.webmanifest'));
  assert.equal(manifest.id, '/');
  assert.equal(manifest.scope, '/');
  assert.equal(manifest.start_url, '/');
  assert.equal(manifest.lang, 'en');
  assert.match(manifest.description, /AI SVG/);
  assert.ok(manifest.categories.length);
  for (const icon of manifest.icons) {
    const [width, height] = png(icon.src.slice(1));
    assert.equal(`${width}x${height}`, icon.sizes, icon.src);
  }
  assert.ok(manifest.icons.some((icon) => icon.purpose === 'maskable'));
});

test('the FAQ page keeps its questions', () => {
  const faq = structured(read('faq.html')).find((block) => block['@type'] === 'FAQPage');
  assert.ok(faq.mainEntity.length > 3);
  assert.ok(faq.mainEntity.every((item) => item.name && item.acceptedAnswer.text));
});

test('robots.txt welcomes crawlers and keeps them off the API, bar the standings and the link-preview cards', () => {
  assert.equal(
    read('robots.txt'),
    `# VectorBench welcomes search engines and AI assistants.
User-agent: *
Content-Signal: search=yes, ai-input=yes, ai-train=yes
Allow: /
Allow: /api/leaderboard
Allow: /api/og/
Disallow: /api/

# X fetches the picture on a shared link; nobody else may.
User-agent: Twitterbot
Allow: /
Allow: /api/leaderboard
Allow: /api/og/
Allow: /api/share/
Disallow: /api/

Sitemap: https://vectorbench.ai/sitemap.xml
`,
  );
});

// The Launch pad was retired on 1 December 2026: outside drawings come only
// from partners now. Its addresses, and the older ones that led to it, go
// to /partners for good.
test('the Launch pad’s addresses lead to /partners, and the page is gone', () => {
  const rules = read('_redirects').trim().split('\n').map((line) => line.split(/\s+/));
  for (const from of ['/launchpad', '/submit', '/apply', '/permit']) {
    assert.deepEqual(rules.filter(([path]) => path === from), [[from, '/partners', '301']], from);
  }
  assert.ok(!existsSync(`${ROOT}${OUT}/launchpad.html`));
  assert.ok(!site.pages.some((page) => page.kind === 'launchpad' || page.route === '/launchpad'));
  assert.doesNotMatch(read('sitemap.xml'), /launchpad/);
  assert.ok(![...site.nav, ...site.footer].some((link) => link.href.startsWith('/launchpad')));
  for (const page of site.pages.filter((page) => page.out.endsWith('.html'))) {
    assert.doesNotMatch(read(page.out), /\/launchpad|Launch pad/, page.out);
  }
  // Nothing on the site asks the browser to reach a model provider any more.
  assert.doesNotMatch(read('_headers'), /connect-src[^\n]*https: /);
});

test('the IndexNow key is served at the address the protocol expects', () => {
  assert.match(site.indexNow, /^[0-9a-f]{32}$/);
  assert.equal(read(`${site.indexNow}.txt`), site.indexNow);
});

test('a standings row links the model’s name to its page', async () => {
  // Just enough of a document for row() to build its cells.
  const node = (tag) => ({
    tag,
    className: '',
    children: [],
    attributes: {},
    style: { setProperty() {} },
    append(...nodes) {
      this.children.push(...nodes);
    },
    setAttribute(name, value) {
      this.attributes[name] = value;
    },
  });
  globalThis.document = { createElement: node };
  try {
    const { row } = await import('../src/leaderboard.js');
    const tr = row(
      { id: 'vela 2/x', name: 'Vela 2', provider: 'Vela Labs', rank: 1, rating: 1100, low: 1080, high: 1120, votes: 40, wins: 30, ties: 4 },
      { ticks: [1000], at: () => 50 },
    );
    const cell = tr.children.find((child) => child.className === 'col-model');
    assert.equal(cell.tag, 'th');
    assert.equal(cell.scope, 'row');
    const [name, provider] = cell.children;
    assert.deepEqual([name.tag, name.className, name.textContent, name.href], ['a', 'model-name', 'Vela 2', '/models/vela%202%2Fx']);
    assert.deepEqual([provider.tag, provider.className, provider.textContent], ['span', 'model-provider', 'Vela Labs']);
  } finally {
    delete globalThis.document;
  }
});
