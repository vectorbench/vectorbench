// The partners page and what the build writes for it: /partners,
// /partners/prompts.json and the kit. The site is built once, into .cache/,
// from the same sources as dist/. The last tests drive the page in a real
// browser at phone width with every request answered by the test (skipped
// without Chrome).

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { instruction, prompts, retiredModels, retiredPrompts } from '../bench.config.mjs';
import { partnerPrompt, partnerRules } from '../scripts/content.mjs';
import { bodies } from '../scripts/pages.mjs';
import site from '../site.config.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const OUT = '.cache/partners-pages-test';
const read = (file) => readFileSync(`${ROOT}${OUT}/${file}`, 'utf8');
const page = (id) => site.pages.find((p) => p.id === id);

before(() => {
  execFileSync('node', ['scripts/build.mjs'], { cwd: ROOT, env: { ...process.env, BUILD_DIR: OUT }, stdio: 'pipe' });
});

after(() => rmSync(`${ROOT}${OUT}`, { recursive: true, force: true }));

test('prompts.json has every prompt we ask for now, with the exact request', () => {
  const data = JSON.parse(read('partners/prompts.json'));
  assert.equal(data.name, 'VectorBench prompts');
  assert.match(data.version, /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(data.about, 'https://vectorbench.ai/partners');
  assert.equal(data.request, instruction('{prompt}'));
  assert.deepEqual(data.rules, partnerRules);
  assert.deepEqual(
    data.prompts,
    prompts.map(({ id, text }) => ({ id, text, request: instruction(text) })),
  );
  const ids = new Set(data.prompts.map((p) => p.id));
  for (const retired of retiredPrompts) assert.ok(!ids.has(retired.id), `${retired.id} is retired`);
  assert.deepEqual(data.submit, { page: 'https://vectorbench.ai/partners', api: 'https://vectorbench.ai/api/partners' });
  assert.equal(data.harnesses, undefined);
});

test('the kit is served, and holds the requests alone, each named after its prompt', () => {
  const zip = `${ROOT}${OUT}/partners/kit.zip`;
  assert.ok(existsSync(zip));
  const names = execFileSync('unzip', ['-Z1', zip], { encoding: 'utf8' }).split('\n').filter((name) => name && !name.endsWith('/'));
  assert.deepEqual(names.sort(), prompts.map((p) => `vectorbench-partner-kit/requests/${p.id}.txt`).sort());
  const unpack = (file) => execFileSync('unzip', ['-p', zip, `vectorbench-partner-kit/${file}`], { encoding: 'utf8' });
  assert.equal(unpack(`requests/${prompts[0].id}.txt`).trimEnd(), instruction(prompts[0].text).trimEnd());
  // What the kit no longer carries is in the prompt a partner copies.
  const prompt = partnerPrompt('https://vectorbench.ai');
  assert.match(prompt, /requests\//);
  assert.match(prompt, /highest reasoning setting/);
  assert.match(prompt, /no retries/);
});

test('/partners is one indexed page, and /partners/submit leads to it', () => {
  // The static assets are served with html_handling auto-trailing-slash:
  // /partners is partners.html. A partners/index.html would turn it into a redirect.
  assert.equal(page('partners').out, 'partners.html');
  assert.equal(page('partners-submit'), undefined);
  assert.ok(!existsSync(`${ROOT}${OUT}/partners/index.html`));
  assert.ok(!existsSync(`${ROOT}${OUT}/partners/submit.html`));
  assert.match(read('_redirects'), /^\/partners\/submit \/partners 301$/m);

  const partners = read('partners.html');
  assert.match(partners, /<link rel="canonical" href="https:\/\/vectorbench.ai\/partners">/);
  assert.doesNotMatch(partners, /noindex/);
  assert.match(partners, /data-page="partners"/);
  assert.match(read('sitemap.xml'), /<loc>https:\/\/vectorbench.ai\/partners<\/loc>/);
});

test('every page’s footer leads to /partners, and the masthead doesn’t', () => {
  for (const p of site.pages.filter((p) => p.kind !== 'message' || site.launched)) {
    const html = read(p.out);
    const foot = html.match(/<footer class="site-foot">[\s\S]*?<\/footer>/)?.[0] ?? '';
    assert.match(foot, /<a href="\/partners"[^>]*>Partners<\/a>/, p.route);
    assert.doesNotMatch(html.match(/<header class="masthead">[\s\S]*?<\/header>/)[0], /\/partners/, p.route);
  }
});

test('/partners has four steps, the instructions to copy, the kit, the rules and the form to send with', () => {
  const html = read('partners.html');
  assert.equal([...html.matchAll(/<h3 class="step-name">/g)].length, 4);
  const prompt = html.match(/<pre class="request pad-source partner-prompt" id="partner-prompt">([\s\S]*?)<\/pre>/)?.[1];
  assert.equal(prompt.replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&'), partnerPrompt('https://vectorbench.ai'));
  assert.ok(partnerPrompt('https://vectorbench.ai').length < 700, 'short enough to read at a glance');
  assert.match(html, /<button class="cta" type="button" id="prompt-copy">Copy<\/button>/);
  assert.match(html, /href="\/partners\/kit\.zip" download/);
  for (const rule of partnerRules) assert.ok(html.includes(rule.replace(/&/g, '&amp;')), rule);
  assert.match(html, /href="\/api\/auth\/google\/start\?return=\/partners"/);
  assert.match(html, /href="\/api\/auth\/discord\/start\?return=\/partners"/);
  for (const name of ['creditPlatform', 'creditHandle', 'model', 'madeWith']) assert.match(html, new RegExp(`name="${name}"`), name);
  assert.doesNotMatch(html, /name="effort" type="text" maxlength="30"/, 'the form doesn’t ask for a reasoning setting');
  // One form: the credit, with each platform's logo, sits with the drawings.
  const desk = html.match(/<form class="apply-form partner-desk" id="desk"[\s\S]*?<\/form>/)[0];
  assert.match(desk, /value="x" checked><span class="mark"><svg class="x-logo"/);
  assert.match(desk, /value="discord"><span class="mark"><svg class="discord-logo"/);
  assert.match(desk, /id="send-files"/);
  assert.doesNotMatch(html, /id="partner-form"|name="setup"|name="links"|Send application/);
  assert.match(html, /id="send-files" type="file" multiple accept="\.zip,\.svg/);
  assert.match(html, /<button class="cta" type="submit" id="send-go" disabled>Send<\/button>/);
  // Models taken out of the lineup (bench.config.mjs retiredModels) aren't named.
  for (const model of retiredModels) assert.ok(!html.includes(model.name), `${model.name} is no longer in the lineup`);
  assert.doesNotMatch(html, /\bpaid?\b|payment|retir/i);
});

test('nothing on the site speaks of a preferred harness, a second ranking or the agent a drawing was made in', () => {
  for (const p of site.pages.filter((p) => p.kind !== 'message' || site.launched)) {
    const html = read(p.out);
    assert.doesNotMatch(html, /preferred harness|harness partner|track=preferred|second ranking|Standard ranking/i, p.route);
  }
  const board = read('leaderboard.html');
  assert.doesNotMatch(board, /id="tracks"|track-note|track-empty/);
  assert.match(read('method.html'), /<h2 id="partners">/);
  assert.match(read('privacy.html'), /<h2 id="partners">When you send SVGs as a partner<\/h2>/);
  assert.match(read('terms.html'), /<h2 id="partners">The partnership program<\/h2>/);
});

const CHROME = [process.env.CHROME_PATH, '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'].find((path) => path && existsSync(path));
const skip = CHROME ? false : 'no Chrome on this machine';
const ORIGIN = 'http://vb.test';
const MODELS = [
  { id: 'gpt-6-astra', name: 'GPT-6 Astra', provider: 'OpenAI' },
  { id: 'claude-opus-5-5', name: 'Claude Opus 5.5', provider: 'Anthropic' },
];
const PROMPTS = [
  { id: 'fox', text: 'A fox curled up asleep in the snow' },
  { id: 'bonsai', text: 'A bonsai tree in a ceramic pot' },
  { id: 'lighthouse', text: 'A lighthouse on a rocky headland at night' },
];
const svg = (label) => Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><title>${label}</title></svg>`);

let browser;
let shells;

before(async () => {
  if (skip) return;
  const bundle = (entry) => build({ entryPoints: [entry], bundle: true, write: false, format: 'esm', outdir: 'out', loader: { '.woff2': 'empty' }, logLevel: 'silent' });
  const [js, css] = await Promise.all([bundle('src/app.js'), bundle('src/styles.css')]);
  const script = js.outputFiles.find((file) => file.path.endsWith('.js')).text;
  const styles = css.outputFiles.find((file) => file.path.endsWith('.css')).text;
  const shell = (kind) => `<!doctype html><html lang="en" class="js"><head><meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1"><style>${styles}</style></head>
    <body class="app" data-page="${kind}">${bodies[kind](site)}<script type="module" src="/app.js"></script></body></html>`;
  shells = { '/partners': shell('partners'), '/app.js': script };
  const { chromium } = await import('playwright-core');
  browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
});

after(() => browser?.close());

/** A phone-sized page whose API requests are answered by `api` (path → JSON, or a function of the posted body giving a reply). */
async function phone(path, api) {
  const context = await browser.newContext({ viewport: { width: 375, height: 740 } });
  const page = await context.newPage();
  const seen = [];
  await context.route('**/*', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== ORIGIN) return route.abort();
    if (shells[url.pathname]) {
      return route.fulfill({ contentType: url.pathname.endsWith('.js') ? 'text/javascript' : 'text/html', body: shells[url.pathname] });
    }
    const answer = api[url.pathname];
    if (answer === undefined) return route.fulfill({ status: 204, body: '' });
    seen.push({ path: url.pathname, method: request.method(), auth: request.headers().authorization ?? null, body: request.postDataJSON() });
    const reply = typeof answer === 'function' ? await answer(request.postDataJSON()) : { json: answer };
    return route.fulfill(reply);
  });
  await page.goto(ORIGIN + path, { waitUntil: 'load' });
  return { page, seen };
}

const sideways = (page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

const ME = { provider: 'google', name: 'Ada', email: 'ada@example.com', emailVerified: true, discordHandle: null };
const APPROVED = { status: 'approved', creditPlatform: 'x', creditHandle: 'ada_draws', setup: 'Codex on a Pro plan.', links: '', email: 'ada@example.com', canGetKey: true, hasKey: false };

/** A zip of drawings as an agent would leave it: a drawings/ folder, one SVG per prompt, and something that isn't one. */
function drawingsZip(names) {
  const dir = mkdtempSync(join(tmpdir(), 'vb-zip-'));
  try {
    mkdirSync(join(dir, 'drawings'));
    for (const name of names) writeFileSync(join(dir, 'drawings', name), name.endsWith('.svg') ? svg(name) : 'notes');
    execFileSync('zip', ['-qr', 'vectorbench-drawings.zip', 'drawings'], { cwd: dir });
    return readFileSync(join(dir, 'vectorbench-drawings.zip'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('the instructions copy with one press; a first-timer picks a credit and sends in the same form', { skip }, async () => {
  let application = null;
  const { page, seen } = await phone('/partners', {
    '/api/partners/apply': (body) => {
      if (body) application = { status: 'pending', email: ME.email, canGetKey: false, hasKey: false, ...body };
      return { json: { providers: { google: true, discord: true }, me: ME, application } };
    },
    '/api/partners/me': { partner: null, models: MODELS, prompts: PROMPTS, sent: [] },
    '/api/partners/drawings': (body) => ({ status: 201, json: { drawing: { id: 'x', prompt: body.prompt, status: 'pending' } } }),
  });
  await page.waitForSelector('#desk:not([hidden])');
  assert.equal(await sideways(page), 0, 'nothing runs off the side of a phone');
  assert.ok(await page.isHidden('#script'), 'no key before we’ve decided');

  // The test's address isn't a secure one, so the browser gives it no clipboard: this stands in.
  await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (text) => (window.copied = text) } }));
  await page.click('#prompt-copy');
  assert.equal(await page.evaluate(() => window.copied), partnerPrompt(site.url));
  assert.equal(await page.textContent('#prompt-copy'), 'Copied');

  // The logos are the choice: pressing Discord's asks for a Discord name.
  assert.equal(await page.textContent('#partner-handle-label'), 'X handle');
  await page.click('.partner-credit label:has(.discord-logo)');
  assert.equal(await page.textContent('#partner-handle-label'), 'Discord username');
  await page.click('.partner-credit label:has(.x-logo)');

  await page.setInputFiles('#send-files', { name: 'fox.svg', mimeType: 'image/svg+xml', buffer: svg('fox') });
  await page.selectOption('#send-model', 'gpt-6-astra');
  await page.click('#send-go');
  assert.match(await page.textContent('#send-error'), /X handle/);
  assert.equal(seen.filter((r) => r.body).length, 0, 'nothing sent without a credit');
  await page.fill('#partner-handle', 'ada_draws');
  await page.click('#send-go');
  await page.waitForFunction(() => /1 sent/.test(document.getElementById('upload-summary').textContent));
  assert.match(await page.textContent('#upload-summary'), /go live once we have/);

  const posts = seen.filter((r) => r.body);
  assert.deepEqual(posts.map((r) => r.path), ['/api/partners/apply', '/api/partners/drawings']);
  assert.deepEqual(posts[0].body, { creditPlatform: 'x', creditHandle: 'ada_draws', setup: '', links: '' });
  assert.equal(posts[1].body.prompt, 'fox');
  await page.context().close();
});

test('an approved partner drops in the zip and presses Send: one request per drawing, with no key', { skip }, async () => {
  const sentDrawings = [];
  const { page, seen } = await phone('/partners', {
    '/api/partners/apply': { providers: { google: true, discord: true }, me: ME, application: APPROVED },
    '/api/partners/me': () => ({
      json: {
        partner: { id: 'p1', credit: { platform: 'x', handle: 'ada_draws' } },
        models: MODELS,
        prompts: PROMPTS,
        sent: [{ model: 'claude-opus-5-5', drawings: [{ id: 'e0', prompt: 'fox', status: 'live' }] }, ...(sentDrawings.length ? [{ model: 'gpt-6-astra', drawings: sentDrawings }] : [])],
      },
    }),
    '/api/partners/drawings': (body) => {
      if (body.prompt === 'bonsai') return { status: 400, json: { error: 'That drawing has a script in it.', code: 'svg' } };
      sentDrawings.push({ id: `e${sentDrawings.length + 1}`, prompt: body.prompt, status: 'pending' });
      return { status: 201, json: { drawing: { id: 'x', prompt: body.prompt, status: 'pending' } } };
    },
  });
  await page.waitForSelector('#desk:not([hidden])');
  assert.ok(await page.isDisabled('#partner-handle'), 'the credit is settled once approved');
  assert.equal(await page.inputValue('#partner-handle'), 'ada_draws');
  assert.equal(await sideways(page), 0);
  assert.match(await page.textContent('#sent-so-far'), /Claude Opus 5\.5: 1 of 3 sent, 1 live/);
  assert.ok(await page.isDisabled('#send-go'), 'nothing to send yet');

  await page.setInputFiles('#send-files', { name: 'vectorbench-drawings.zip', mimeType: 'application/zip', buffer: drawingsZip(['fox.svg', 'bonsai.svg', '03-lighthouse.svg', 'unicorn.svg', 'notes.txt']) });
  await page.waitForSelector('#upload-list:not([hidden])');
  assert.deepEqual(await page.$$eval('#upload-list .upload-row code', (nodes) => nodes.map((n) => n.textContent)), ['fox.svg', 'bonsai.svg', '03-lighthouse.svg']);
  assert.match(await page.textContent('#upload-unmatched-list'), /drawings\/unicorn\.svg no prompt has this name/);
  assert.doesNotMatch(await page.textContent('#upload-unmatched-list'), /notes\.txt/);
  assert.equal(await page.textContent('#send-go'), 'Send 3 SVGs');

  // Send asks for the model and the setting first.
  await page.click('#send-go');
  assert.match(await page.textContent('#send-error'), /Choose the model/);
  await page.selectOption('#send-model', 'claude-opus-5-5');
  assert.equal(await page.textContent('#send-go'), 'Send 2 SVGs', 'the fox is already in for that model');
  await page.selectOption('#send-model', 'gpt-6-astra');
  await page.fill('#send-with', 'Codex 0.169');
  await page.click('#send-go');
  await page.waitForFunction(() => /2 sent, 1 refused/.test(document.getElementById('upload-summary').textContent));

  assert.equal(seen.filter((r) => r.path === '/api/partners/apply' && r.body).length, 0, 'the credit isn’t sent again');
  const posts = seen.filter((r) => r.path === '/api/partners/drawings');
  assert.deepEqual(posts.map((r) => r.body.prompt), ['fox', 'bonsai', 'lighthouse']);
  for (const post of posts) {
    assert.equal(post.auth, null, 'the sign-in sends them, not a key');
    assert.deepEqual({ model: post.body.model, effort: post.body.effort, madeWith: post.body.madeWith }, { model: 'gpt-6-astra', effort: undefined, madeWith: 'Codex 0.169' });
    assert.match(post.body.svg, /^<svg /);
  }
  assert.deepEqual(await page.$$eval('#upload-list .upload-row', (rows) => rows.map((r) => r.dataset.result)), ['sent', 'refused', 'sent']);
  assert.match(await page.textContent('#upload-list'), /That drawing has a script in it\./);
  assert.match(await page.textContent('#sent-so-far'), /GPT-6 Astra: 2 of 3 sent/);
  assert.ok(await page.isDisabled('#send-go'));
  assert.equal(await sideways(page), 0);
  await page.context().close();
});

test('a key for scripts is shown once, on request', { skip }, async () => {
  const KEY = `vbp_${'0a'.repeat(20)}`;
  const { page } = await phone('/partners', {
    '/api/partners/apply': { providers: { google: true, discord: true }, me: ME, application: APPROVED },
    '/api/partners/me': { partner: { id: 'p1', credit: { platform: 'x', handle: 'ada_draws' } }, models: MODELS, prompts: PROMPTS, sent: [] },
    '/api/partners/key': () => ({ status: 201, json: { key: KEY } }),
  });
  await page.waitForSelector('#script:not([hidden])');
  assert.ok(await page.isHidden('#partner-key-box'));
  await page.click('#partner-get');
  await page.waitForSelector('#partner-key-box:not([hidden])');
  assert.equal(await page.textContent('#partner-key'), KEY);
  assert.equal(await page.evaluate(() => JSON.stringify({ ...sessionStorage, ...localStorage }).includes('vbp_')), false, 'kept nowhere in the browser');
  await page.context().close();
});
