// Builds dist/: bundles JS + CSS with hashed names, renders every page in
// site.config.mjs with its own meta, and writes sitemap.xml, robots.txt and
// site.webmanifest from the same config.

import { build } from 'esbuild';
import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { buildKit, dataset } from './partner-kit.mjs';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { markSvg } from '../src/brand.js';
import site from '../site.config.mjs';
import { createHash } from 'node:crypto';
import { faq, partnerRules, plain } from './content.mjs';
import * as fixtures from './fixtures.mjs';
import { bodies, standingsTable } from './pages.mjs';
import { instruction, prompts } from '../bench.config.mjs';

// BUILD_DIR, a path inside the project, builds somewhere else (the tests do).
const DIST = process.env.BUILD_DIR || 'dist';

const escape = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const absolute = (path) => new URL(path, site.url).href;

// dist/ is updated in place: new files are written first and stale ones
// pruned at the end, so a running `wrangler dev` never sees a half-empty
// directory and its asset list stays in step with the pages.
const written = new Set();
const write = async (file, data) => {
  await mkdir(dirname(`${DIST}/${file}`), { recursive: true });
  await writeFile(`${DIST}/${file}`, data);
  written.add(join(DIST, file));
};

await mkdir(DIST, { recursive: true });
if (existsSync('public')) {
  await cp('public', DIST, { recursive: true });
  for (const file of await readdir('public', { recursive: true })) written.add(join(DIST, file));
}

const { metafile } = await build({
  entryPoints: { main: 'src/main.js', app: 'src/app.js', site: 'src/styles.css' },
  outdir: `${DIST}/assets`,
  entryNames: '[name]-[hash]',
  assetNames: '[name]-[hash]',
  publicPath: '/assets',
  bundle: true,
  minify: true,
  format: 'esm',
  target: ['es2020', 'chrome100', 'safari15', 'firefox100'],
  loader: { '.woff2': 'file' },
  legalComments: 'none',
  metafile: true,
  logLevel: 'warning',
});

const outputs = Object.entries(metafile.outputs);
for (const [file] of outputs) written.add(join(file));
const asset = (test) => '/' + outputs.find(([file, meta]) => test(file, meta))[0].replace(`${DIST}/`, '');
const js = asset((_, meta) => meta.entryPoint === 'src/main.js');
const appJs = asset((_, meta) => meta.entryPoint === 'src/app.js');
const css = asset((file, meta) => meta.entryPoint === 'src/styles.css' && file.endsWith('.css'));
const font = asset((file) => /archivo-latin-wdth-normal-.*\.woff2$/.test(file));
// The owner's dashboard (worker/dash-page.js) isn't built here and can't know
// the hashed name, so it gets the same face at a fixed address.
await write('fonts/archivo-wdth.woff2', await readFile(join(DIST, font)));

const mark = markSvg({ attrs: 'aria-hidden="true" focusable="false"' });

// After launch a page's `launched` block replaces its holding-page copy.
// Before it, the arena pages exist but are kept away from search engines.
const pages = site.pages.map((page) => {
  const live = site.launched ? { ...page, ...page.launched } : page;
  const isMessage = live.kind === 'message' || live.kind === 'home';
  return {
    ...live,
    noindex: live.noindex || (!site.launched && !isMessage),
    sitemap: live.sitemap && (site.launched || isMessage),
  };
});

// Cloudflare Web Analytics: 'auto', a beacon token, or '' (site.config.mjs).
const insights = site.analytics.cloudflare;

// The one inline script; its hash goes in the Content-Security-Policy.
const BOOT = `document.documentElement.className='js'`;
const sky = (page) => page.kind === 'message' || page.kind === 'home';

// What a page is called in a breadcrumb: its label in the masthead or the
// footer, or else its title without the site's name.
const label = (page) =>
  [...site.nav, ...site.footer].find((link) => link.href === page.route)?.label ?? page.title.split(' | ')[0];

/** Structured data, for the pages where a search engine can use it. */
function structured(page) {
  // Nothing for pages kept out of search, or for the template the Worker fills.
  if (page.noindex || page.kind === 'model') return [];
  const blocks = [];
  const organization = absolute('/#organization');
  if (page.route === '/') {
    const front = site.pages.find((p) => p.route === '/');
    blocks.push(
      {
        '@context': 'https://schema.org',
        '@type': 'WebSite',
        '@id': absolute('/#website'),
        name: site.name,
        ...(site.alternateNames?.length ? { alternateName: site.alternateNames } : {}),
        url: absolute('/'),
        description: front.launched?.description ?? front.description,
        inLanguage: 'en',
        publisher: { '@id': organization },
      },
      {
        '@context': 'https://schema.org',
        '@type': 'Organization',
        '@id': organization,
        name: site.name,
        ...(site.alternateNames?.length ? { alternateName: site.alternateNames } : {}),
        description: 'VectorBench rates AI models by how often people prefer the SVGs they generate, in blind head-to-head votes.',
        url: absolute('/'),
        logo: absolute('/icon-512.png'),
        email: site.contact.replace('mailto:', ''),
        // Our own pages elsewhere: the X account, the code and the SVGs. They
        // tie the name to this site rather than to the projects that share it.
        sameAs: [...Object.values(site.social ?? {}), site.open?.code, site.open?.drawings].filter(Boolean),
      },
    );
  } else {
    blocks.push({
      '@context': 'https://schema.org',
      '@type': 'BreadcrumbList',
      itemListElement: [
        { '@type': 'ListItem', position: 1, name: site.name, item: absolute('/') },
        { '@type': 'ListItem', position: 2, name: label(page), item: absolute(page.route) },
      ],
    });
  }
  if (page.kind === 'faq') {
    blocks.push({
      '@context': 'https://schema.org',
      '@type': 'FAQPage',
      mainEntity: faq.map((item) => ({
        '@type': 'Question',
        name: item.q,
        acceptedAnswer: { '@type': 'Answer', text: plain(item.a) },
      })),
    });
  }
  return blocks.map((block) => `<script type="application/ld+json">${JSON.stringify(block).replace(/</g, '\\u003c')}</script>`);
}

function head(page) {
  const url = absolute(page.route);
  const og = site.og;
  return [
    `<meta charset="utf-8">`,
    `<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">`,
    `<title>${escape(page.title)}</title>`,
    `<meta name="description" content="${escape(page.description)}">`,
    page.noindex ? `<meta name="robots" content="noindex">` : `<link rel="canonical" href="${url}">`,
    // Lets Google show the share picture large in results and Discover.
    page.noindex ? '' : `<meta name="robots" content="max-image-preview:large">`,
    `<meta name="theme-color" content="${site.themeColor}">`,
    `<meta name="color-scheme" content="dark">`,
    `<script>${BOOT}</script>`,
    site.verification.google ? `<meta name="google-site-verification" content="${escape(site.verification.google)}">` : '',
    site.verification.bing ? `<meta name="msvalidate.01" content="${escape(site.verification.bing)}">` : '',

    `<link rel="icon" href="/favicon-48.png" type="image/png" sizes="48x48">`,
    `<link rel="icon" href="/favicon.ico" sizes="any">`,
    // The avatar again, drawn as a vector, so the tab icon is sharp at any size.
    `<link rel="icon" href="/favicon.svg" type="image/svg+xml">`,
    `<link rel="apple-touch-icon" href="/apple-touch-icon.png">`,
    `<link rel="manifest" href="/site.webmanifest">`,

    `<meta property="og:type" content="website">`,
    `<meta property="og:locale" content="en_US">`,
    `<meta property="og:site_name" content="${escape(site.name)}">`,
    `<meta property="og:title" content="${escape(page.title)}">`,
    `<meta property="og:description" content="${escape(page.description)}">`,
    page.noindex ? '' : `<meta property="og:url" content="${url}">`,
    `<meta property="og:image" content="${absolute(og.image)}">`,
    `<meta property="og:image:width" content="${og.width}">`,
    `<meta property="og:image:height" content="${og.height}">`,
    `<meta property="og:image:alt" content="${escape(og.alt)}">`,
    `<meta name="twitter:card" content="summary_large_image">`,
    site.social?.x ? `<meta name="twitter:site" content="@${escape(new URL(site.social.x).pathname.slice(1))}">` : '',

    `<link rel="preload" href="${font}" as="font" type="font/woff2" crossorigin>`,
    `<link rel="stylesheet" href="${css}">`,
    `<script type="module" src="${sky(page) ? js : appJs}"></script>`,
    insights && insights !== 'auto'
      ? `<script defer src="https://static.cloudflareinsights.com/beacon.min.js" data-cf-beacon='${JSON.stringify({ token: insights })}'></script>`
      : '',
    ...structured(page),
  ]
    .filter(Boolean)
    .join('\n    ');
}

// The X logo, drawn in the text color beside our links to the account.
const X_LOGO =
  '<svg class="x-logo" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path fill="currentColor" d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z"/></svg>';

// GitHub's mark, the same size and color, beside our links to the code.
const GITHUB_LOGO =
  '<svg class="x-logo" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path fill="currentColor" d="M12 .5C5.73.5.5 5.74.5 12.02c0 5.08 3.29 9.38 7.86 10.9.58.1.79-.25.79-.56v-2c-3.2.7-3.87-1.37-3.87-1.37-.52-1.33-1.28-1.69-1.28-1.69-1.04-.71.08-.7.08-.7 1.15.08 1.76 1.19 1.76 1.19 1.03 1.76 2.69 1.25 3.35.96.1-.75.4-1.25.73-1.54-2.55-.29-5.24-1.28-5.24-5.68 0-1.26.45-2.28 1.19-3.09-.12-.29-.52-1.46.11-3.05 0 0 .97-.31 3.17 1.18a11 11 0 0 1 5.77 0c2.2-1.49 3.17-1.18 3.17-1.18.63 1.59.23 2.76.11 3.05.74.81 1.19 1.83 1.19 3.09 0 4.41-2.69 5.39-5.25 5.67.41.36.78 1.06.78 2.14v3.17c0 .31.21.67.8.56A11.53 11.53 0 0 0 23.5 12.02C23.5 5.74 18.27.5 12 .5z"/></svg>';

function masthead(page) {
  const showNav = site.launched || !sky(page);
  const links = site.nav
    .map((link) => `<a href="${link.href}"${link.href === page.route ? ' aria-current="page"' : ''}>${escape(link.label)}</a>`)
    .join('');
  const code = site.open?.code
    ? `\n      <a class="masthead-x masthead-code" href="${escape(site.open.code)}" aria-label="Source: ${escape(site.name)}’s code on GitHub">${GITHUB_LOGO}<span>Source</span></a>`
    : '';
  const x = site.social?.x
    ? `\n      <a class="masthead-x" href="${escape(site.social.x)}" rel="me" aria-label="${escape(site.name)} on X">${X_LOGO}</a>`
    : '';
  return `<a class="skip" href="#main">Skip to the content</a>
    <header class="masthead">
      <a class="wordmark" href="/">${mark}<span>${escape(site.name)}<span class="tld" aria-hidden="true">.ai</span></span>${
        site.stage ? `<span class="stage">${escape(site.stage)}</span>` : ''
      }</a>${
        showNav ? `\n      <nav class="nav" aria-label="Site">${links}</nav>${code || x ? `\n      <span class="masthead-social">${code}${x}\n      </span>` : ''}` : ''
      }
    </header>`;
}

function footer(page) {
  if (!site.launched && sky(page)) return '';
  const links = site.footer
    .map((link) => {
      const current = link.href === page.route ? ' aria-current="page"' : '';
      // Our own profiles elsewhere say so, for anyone checking who runs them.
      const me = Object.values(site.social ?? {}).includes(link.href) ? ' rel="me"' : '';
      const logo = link.href === site.social?.x ? X_LOGO : link.href === site.open?.code ? GITHUB_LOGO : '';
      return `<a href="${escape(link.href)}"${current}${me}>${logo}${escape(link.label)}</a>`;
    })
    .join('');
  return `
    <footer class="site-foot">
      <nav aria-label="More">${links}</nav>
    </footer>`;
}

/** The holding page and the 404: one message over the pulsar. */
function message(page) {
  const actions = page.actions
    ? page.actions.map((a, i) => `<a class="${i ? 'home-link' : 'cta'}" href="${escape(a.href)}">${escape(a.label)}</a>`)
    : [
        `<a class="cta" href="${escape(site.cta.href)}">${escape(site.cta.label)}</a>`,
        ...(page.homeLink ? [`<a class="home-link" href="/">${escape(page.homeLink)}</a>`] : []),
      ];
  return `<canvas class="sky" aria-hidden="true"></canvas>
    ${masthead(page)}
    <main class="message" id="main">
      <h1>${escape(page.heading)}</h1>
      <p class="lede">${page.lede}</p>
      <div class="actions">
        ${actions.join('\n        ')}
      </div>
    </main>${footer(page)}`;
}

/** The front door: what this is, one way in, and the other places to go. */
function home(page) {
  const doors = page.doors
    .map(
      (door) => `
        <a class="door" href="${escape(door.href)}">
          <span class="door-name">${escape(door.label)}</span>
        </a>`,
    )
    .join('');
  return `<canvas class="sky" aria-hidden="true"></canvas>
    ${masthead(page)}
    <main class="home" id="main">
      <div class="message">
        <h1>${escape(page.heading)}</h1>${page.lede ? `
        <p class="lede">${page.lede}</p>` : ''}
        <div class="actions">
          <a class="cta" href="${escape(page.action.href)}">${escape(page.action.label)}</a>
        </div>
      </div>
      <nav class="doors" aria-label="Explore">${doors}
      </nav>
    </main>
    <section class="favorites" id="favorites" aria-labelledby="favorites-title" data-no-orbit hidden>
      <div class="favorites-head">
        <h2 id="favorites-title">Leaderboard</h2>
        <a class="home-link" href="/leaderboard">See the full leaderboard</a>
      </div>
${standingsTable()}
    </section>${footer(page)}`;
}

// What the /preview page shows until real post links are pasted in: two of
// the made-up fixture drawings, with made-up posts by made-up people.
const drawing = (model) => fixtures.entries().find((e) => e.prompt === 'lighthouse' && e.model === model).svg;
await mkdir(`${DIST}/preview`, { recursive: true });
await write('preview/a.svg', drawing('vela-2'));
await write('preview/b.svg', drawing('geminga'));
const sample = {
  prompt: 'A lighthouse on a rocky headland at night',
  record: 'In 172 matchups voters have picked Vela 2 119 times and Geminga 37, with 16 called even.',
  left: {
    image: '/preview/a.svg',
    model: 'Vela 2',
    post: {
      id: '0', url: 'https://x.com/bezier_bea', handle: 'bezier_bea', author: 'Bea Bézier', date: 'November 12, 2026', checked: true,
      text: 'Asked Vela 2 for a lighthouse on a rocky headland at night.\nOne shot, no edits. It even drew the waves.',
    },
  },
  right: {
    image: '/preview/b.svg',
    model: 'Geminga',
    post: {
      id: '0', url: 'https://x.com/kernel_kai', handle: 'kernel_kai', author: 'Kai Kernel', date: 'November 13, 2026', checked: true,
      text: 'Geminga’s lighthouse. It forgot the door, but the beam works.\nSame prompt as everyone else, first answer.',
    },
  },
};

const NOSCRIPT = `
    <noscript><p class="noscript">VectorBench needs JavaScript to deal SVGs and count votes. Turn it on and reload.</p></noscript>`;

function render(page) {
  const body =
    page.kind === 'home'
      ? home(page)
      : page.kind === 'message'
        ? message(page)
        : `${masthead(page)}${['arena', 'leaderboard'].includes(page.kind) ? NOSCRIPT : ''}${bodies[page.kind](site, sample)}${footer(page)}`;
  return `<!doctype html>
<html lang="en" class="no-js">
  <head>
    ${head(page)}
  </head>
  <body class="${sky(page) ? 'has-sky' : 'app'} page-${page.id}" data-page="${page.kind}">
    ${body}
  </body>
</html>
`;
}

for (const page of pages) {
  await write(page.out, render(page));
}

const today = new Date().toISOString().slice(0, 10);
const urls = pages
  .filter((page) => page.sitemap && !page.noindex)
  .map((page) => `  <url>\n    <loc>${absolute(page.route)}</loc>\n    <lastmod>${today}</lastmod>\n  </url>`);
await write(
  'sitemap.xml',
  `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join('\n')}\n</urlset>\n`,
);

// Everything is open to search engines and AI assistants, and the Content
// Signals line says so in Cloudflare's terms: fine to index, fine to quote in
// an answer, fine to train on (the owner, 2026-11-16: so future models know the
// site). The API is for the pages, not for crawlers (a fetched matchup is
// a dealt one), apart from the public standings and the link-preview cards
// (worker/og.js), which X's and LinkedIn's crawlers fetch only if allowed.
//
// X's crawler alone may also fetch /api/share/: the picture on a shared
// link (/s/<code>, worker/share.js) lives there, and Twitterbot obeys
// robots.txt, so without this X shows shared links bare. Everyone else stays
// out, so the drawings, which name their model, never reach Google Images
// (the owner, 2026-12-16). A crawler follows only the group that names it,
// so Twitterbot's repeats the general rules.
const general = [`Allow: /`, `Allow: /api/leaderboard`, `Allow: /api/og/`];
await write(
  'robots.txt',
  [
    `# ${site.name} welcomes search engines and AI assistants.`,
    `User-agent: *`,
    `Content-Signal: search=yes, ai-input=yes, ai-train=yes`,
    ...general,
    `Disallow: /api/`,
    ``,
    `# X fetches the picture on a shared link; nobody else may.`,
    `User-agent: Twitterbot`,
    ...general,
    `Allow: /api/share/`,
    `Disallow: /api/`,
    ``,
    `Sitemap: ${absolute('/sitemap.xml')}`,
    ``,
  ].join('\n'),
);

// The dataset a partner runs (/partners): every prompt we ask for now, with
// the exact request it's given as, and the rules. Retired prompts are left
// out: nothing new is taken for them. Its shape is relied on by partners'
// scripts, so add to it rather than change it.
await write('partners/prompts.json', JSON.stringify(dataset(site.url, today), null, 2) + '\n');

// The partner kit (scripts/partner-kit.mjs): each request as a file, with the
// instructions a partner's agent follows, zipped. The Copy button on
// /partners points an agent at it.
{
  const scratch = await mkdtemp(join(tmpdir(), 'vb-kit-'));
  try {
    await write('partners/kit.zip', await readFile(await buildKit(scratch)));
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

// The IndexNow key, at the address the protocol looks for it (site.config.mjs).
if (site.indexNow) await write(`${site.indexNow}.txt`, site.indexNow);

const expires = new Date(Date.now() + 365 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
await mkdir(`${DIST}/.well-known`, { recursive: true });
await write(
  '.well-known/security.txt',
  `Contact: ${site.contact}\nExpires: ${expires}T00:00:00.000Z\nPreferred-Languages: en\nCanonical: ${absolute('/.well-known/security.txt')}\n`,
);

const front = site.pages.find((p) => p.route === '/');
await write(
  'site.webmanifest',
  JSON.stringify(
    {
      id: '/',
      name: site.name,
      short_name: site.name,
      description: front.launched?.description ?? front.description,
      lang: 'en',
      start_url: '/',
      scope: '/',
      display: 'standalone',
      categories: ['education', 'entertainment', 'utilities'],
      background_color: site.themeColor,
      theme_color: site.themeColor,
      icons: [
        { src: '/icon-192.png', sizes: '192x192', type: 'image/png' },
        { src: '/icon-512.png', sizes: '512x512', type: 'image/png' },
        { src: '/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
      ],
    },
    null,
    2,
  ) + '\n',
);

// Old addresses of pages that have moved.
await write('_redirects', pages.flatMap((page) => (page.from ?? []).map((from) => `${from} ${page.route} 301`)).join('\n') + '\n');

// Pages may only run this site's own scripts (plus the bot check on voting
// and, if configured, Cloudflare's analytics beacon), and only talk to this
// site, unless site.config.mjs gives a page more to `connect` to.
const bootHash = createHash('sha256').update(BOOT).digest('base64');
const csp = (connect = []) => [
  `default-src 'self'`,
  `script-src 'self' 'sha256-${bootHash}' https://challenges.cloudflare.com${insights ? ' https://static.cloudflareinsights.com' : ''}`,
  `style-src 'self'`,
  `img-src 'self' data: blob:`,
  `font-src 'self'`,
  `connect-src ${["'self'", ...(insights ? ['https://cloudflareinsights.com'] : []), ...connect].join(' ')}`,
  `frame-src https://challenges.cloudflare.com`,
  `object-src 'none'`,
  `base-uri 'none'`,
  `form-action 'self'`,
  `frame-ancestors 'none'`,
].join('; ');

await write(
  '_headers',
  [
    `/assets/*`,
    `  Cache-Control: public, max-age=31536000, immutable`,
    ``,
    `/*`,
    `  X-Content-Type-Options: nosniff`,
    `  Referrer-Policy: strict-origin-when-cross-origin`,
    `  Strict-Transport-Security: max-age=31536000; includeSubDomains`,
    `  Permissions-Policy: camera=(), microphone=(), geolocation=(), browsing-topics=()`,
    `  Cross-Origin-Opener-Policy: same-origin`,
    `  Content-Security-Policy: ${csp()}`,
    ``,
    // A rule can't replace a header an earlier rule set, only add to it, so
    // the site-wide policy is detached first.
    ...pages
      .filter((page) => page.connect)
      .flatMap((page) => [page.route, `  ! Content-Security-Policy`, `  Content-Security-Policy: ${csp(page.connect)}`, ``]),
  ].join('\n'),
);

for (const entry of await readdir(DIST, { recursive: true, withFileTypes: true })) {
  const file = join(entry.parentPath, entry.name);
  if (entry.isFile() && !written.has(file)) await rm(file);
}

console.log(`built ${pages.length} pages → ${DIST}/ (${js}, ${css})`);
