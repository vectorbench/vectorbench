// Single source of truth for the site. Add a page here and `npm run build`
// gives it its own <title>, description, canonical, Open Graph tags and a
// sitemap entry.

export default {
  url: 'https://vectorbench.ai',
  name: 'VectorBench',
  // Other names people type or Google suggests for it ("Did you mean: vector
  // bench"), given to search engines as the WebSite's and Organization's
  // alternateName so they are read as this site.
  alternateNames: ['Vector Bench', 'VectorBench.ai', 'VectorBench AI'],
  themeColor: '#000000',

  // true: "/" is the front door and every page is indexed.
  // false: "/" goes back to the holding page, and the other pages still work
  // but carry noindex, stay out of the sitemap and aren't linked from "/".
  launched: true,

  // Shown beside the wordmark while the site is young; '' hides it.
  stage: '',

  // Our own accounts elsewhere: linked in the footer and named in the page
  // metadata (twitter:site, the Organization's sameAs). github and
  // huggingface are the organizations, whose profiles link back here;
  // open.code and open.drawings are the repository and the dataset in them.
  social: { x: 'https://x.com/VectorBench', github: 'https://github.com/vectorbench', huggingface: 'https://huggingface.co/vectorbench' },

  // The link-preview picture: og.jpg, a tenth of og.png's bytes and the same
  // to the eye, so Discord's media proxy and X fetch it faster. og.png stays
  // for the X bot's own posts (worker/bot.js).
  og: {
    image: '/og.jpg',
    width: 1200,
    height: 630,
    alt: 'VectorBench: a pulsar sweeping two beams of light across black space',
  },

  cta: {
    label: 'Email for early access',
    // Delivered by Email Routing to the vectorbench-mail Worker (workers/mail).
    href: 'mailto:admin@vectorbench.ai?subject=VectorBench%20early%20access',
  },

  contact: 'mailto:admin@vectorbench.ai',

  // Shown at the top of the privacy, terms and independence pages. Move it
  // whenever any of their substance changes.
  policiesUpdated: 'December 20, 2026',

  // Where the open parts of the benchmark are published (/independence lists
  // them). '' until each is up: the page then says the link is coming.
  open: { code: 'https://github.com/vectorbench/vectorbench', drawings: 'https://huggingface.co/datasets/vectorbench/drawings', votes: '' },

  // What /sponsors offers: how many founding places, the price per month in
  // US dollars and the length of the term. The owner's numbers, 1 Dec 2026.
  sponsorOffer: { slots: 3, monthly: 500, months: 3 },
  sponsorContact: 'mailto:sponsors@vectorbench.ai',

  // The sponsors: { name, href, from, until, founding }, dates as YYYY-MM-DD
  // (UTC, both days included). Inside its dates a sponsor is named under the
  // leaderboard and on /sponsors, always labeled "Sponsor"; from its first
  // day on it is also listed under "Who has paid" on /independence. A
  // founding sponsor (founding: true) takes one of the places as soon as it
  // is listed here. Never a lab with a ranked model (/independence).
  sponsors: [],

  // Everyone else who has paid VectorBench or given it credits, shown under "Who
  // has paid" on /independence: { name, href, what }, where `what` is a plain
  // sentence such as 'Sponsor since January 2027.' Empty says "Nobody yet".
  paid: [],

  // Page views are counted first-party, with no cookie or visitor ID
  // (src/hit.js, `npm run arena -- traffic`).
  //
  // Cloudflare Web Analytics runs on top of that. 'auto': the zone injects
  // its beacon into every page by itself (it does today), so the pages only
  // need to allow it. A beacon token instead adds the script tag ourselves.
  // '' turns it off here; also switch it off in the Cloudflare dashboard.
  analytics: { cloudflare: 'auto' },

  // Ownership tokens from Google Search Console and Bing Webmaster Tools.
  // Each becomes a <meta> tag on every page. Both are empty because both
  // consoles are verified another way: Google by a TXT record on the zone
  // (a Domain property, covering every subdomain), Bing by importing it.
  verification: { google: '', bing: '' },

  // IndexNow tells Bing, Yandex, Naver, Seznam and others when pages change;
  // Bing's index also feeds ChatGPT search, Copilot and DuckDuckGo. The build
  // writes this key to /<key>.txt, which proves the site is ours, and
  // scripts/deploy.mjs sends the sitemap's addresses after a production deploy.
  indexNow: 'c4b5296ee12a84c134b69d9f45fa5e65',

  // The masthead links on every page.
  nav: [
    { href: '/arena', label: 'Battle Room' },
    { href: '/leaderboard', label: 'Leaderboard' },
    { href: '/faq', label: 'FAQ' },
  ],

  footer: [
    { href: '/method', label: 'Method' },
    { href: '/independence', label: 'Independence' },
    { href: '/sponsors', label: 'Sponsors' },
    { href: '/faq', label: 'FAQ' },
    { href: '/partners', label: 'Partners' },
    { href: '/labs', label: 'For labs' },
    { href: '/privacy', label: 'Privacy' },
    { href: '/terms', label: 'Terms' },
    { href: 'https://github.com/vectorbench/vectorbench', label: 'Open source on GitHub' },
    { href: 'https://x.com/VectorBench', label: 'Follow on X' },
    { href: 'mailto:admin@vectorbench.ai', label: 'admin@vectorbench.ai' },
  ],

  pages: [
    {
      id: 'home',
      kind: 'message',
      route: '/',
      out: 'index.html',
      // Before launch "/" renders the same page as the 404, but with a 200
      // status so the domain can be indexed and link previews unfurl.
      title: 'VectorBench',
      description: 'VectorBench is launching soon. Email us for early access.',
      heading: 'Nothing here yet.',
      lede: 'VectorBench is launching soon. Email us and we’ll tell you when it’s ready.',
      sitemap: true,
      launched: {
        kind: 'home',
        // Says what the site is in the words people search for: "VectorBench"
        // alone is shared with older projects (VectorDBBench, revec's
        // VectorBench, Vector-Bench), so the brand rides with "AI SVG
        // benchmark" and "leaderboard" wherever Google reads first.
        title: 'VectorBench: the blind AI SVG benchmark and leaderboard',
        description:
          'VectorBench is a blind benchmark of AI SVG generation. Compare two models’ SVGs for the same prompt without seeing their names; the votes set the leaderboard.',
        heading: 'Which SVG would you pick?',
        // Under the heading: what the models do and what you do. HTML.
        lede: 'VectorBench is a blind benchmark of AI SVG generation. Each model writes code in a sandbox to generate its SVG, renders it, inspects it and revises it before handing it in. You compare two results for the same prompt without seeing the model names, and the votes set the ratings. <a href="/method#limits">What the ratings show</a>.',
        action: { href: '/arena', label: 'Start voting' },
        // The big links along the bottom of the home page.
        doors: [
          { href: '/leaderboard', label: 'Leaderboard' },
          { href: '/method', label: 'Method' },
          { href: '/faq', label: 'FAQ' },
        ],
      },
    },
    {
      id: 'arena',
      kind: 'arena',
      route: '/arena',
      out: 'arena.html',
      title: 'Battle Room: compare AI-generated SVGs | VectorBench',
      description: 'Two AI models generated SVG for the same prompt with code and tools. Pick the one you prefer, then see which model made each.',
      sitemap: true,
    },
    {
      id: 'leaderboard',
      kind: 'leaderboard',
      route: '/leaderboard',
      out: 'leaderboard.html',
      title: 'AI SVG generation leaderboard | VectorBench',
      description: 'AI models rated by how often people prefer their SVGs in blind head-to-head votes. Each SVG is generated with code and tools in a sandbox. Ratings with 95% intervals.',
      sitemap: true,
    },
    {
      // The partner program: copy the instructions into an agent, send
      // back the zip of drawings it makes. The dataset it links to,
      // /partners/prompts.json, and the kit are written by the build.
      id: 'partners',
      kind: 'partners',
      route: '/partners',
      out: 'partners.html',
      // Addresses that now lead here (written to dist/_redirects). The
      // Launch pad (/launchpad, earlier /submit, /apply and /permit) was
      // retired on 1 December 2026: outside drawings come only from partners.
      from: ['/partners/submit', '/launchpad', '/submit', '/apply', '/permit'],
      title: 'Partnership program | VectorBench',
      description: 'Sign up as a partner and have your SVGs showcased on VectorBench: run our prompts with the models you can use, then send back the zip of SVGs. Credited to you.',
      sitemap: true,
    },
    {
      // Not a page of its own: the Worker (worker/seo.js) fills this template
      // with a model's numbers and serves it at /models/<id>.
      id: 'model',
      kind: 'model',
      route: '/templates/model',
      out: 'templates/model.html',
      title: 'Model | VectorBench',
      description: 'A model’s rating on VectorBench.',
      noindex: true,
      sitemap: false,
    },
    {
      id: 'method',
      kind: 'method',
      route: '/method',
      out: 'method.html',
      title: 'How the AI SVG benchmark works | VectorBench',
      description: 'How VectorBench generates SVGs, pairs them, counts votes and turns them into ratings, and what the ratings don’t show.',
      sitemap: true,
    },
    {
      id: 'independence',
      kind: 'independence',
      route: '/independence',
      out: 'independence.html',
      title: 'Independence: who pays, and what’s open | VectorBench',
      description: 'Who may pay VectorBench and what for, who has paid, and which parts of the benchmark are open: the code, the SVGs and the votes.',
      sitemap: true,
    },
    {
      id: 'sponsors',
      kind: 'sponsors',
      route: '/sponsors',
      out: 'sponsors.html',
      title: 'Sponsor VectorBench',
      description: 'What a VectorBench sponsor gets, what it costs, who can’t be one, and the site’s live audience numbers. Sponsors have no say in the ranking.',
      sitemap: true,
    },
    {
      // What we ask a lab for (credits for its own models, access by launch
      // day), the free codename pilot, and what a lab gets. The lab emails
      // link here. The audience figures are filled in by src/sponsors.js
      // from GET /api/audience, as on /sponsors.
      id: 'labs',
      kind: 'labs',
      route: '/labs',
      out: 'labs.html',
      title: 'For labs | VectorBench',
      description: 'What VectorBench asks an AI lab for, the free codename pilot for models that aren’t out yet, and what a lab gets. None of it moves a rating.',
      sitemap: true,
    },
    {
      id: 'faq',
      kind: 'faq',
      route: '/faq',
      out: 'faq.html',
      title: 'FAQ: the AI SVG benchmark | VectorBench',
      description: 'How voting works on VectorBench, how the ratings are calculated, where the SVGs come from and how to get credited.',
      sitemap: true,
    },
    {
      id: 'privacy',
      kind: 'privacy',
      route: '/privacy',
      out: 'privacy.html',
      title: 'Privacy | VectorBench',
      description: 'What VectorBench stores when you vote or send SVGs as a partner, why, for how long, and how to have it removed.',
      sitemap: true,
    },
    {
      id: 'terms',
      kind: 'terms',
      route: '/terms',
      out: 'terms.html',
      title: 'Terms | VectorBench',
      description: 'The terms for voting on VectorBench, sending SVGs as a partner and quoting the results.',
      sitemap: true,
    },
    {
      // Unlisted: how a comparison looks when the drawings come from X posts.
      id: 'preview',
      kind: 'preview',
      route: '/preview',
      out: 'preview.html',
      title: 'Preview: SVGs from X posts | VectorBench',
      description: 'A preview of a VectorBench comparison with the X posts the SVGs came from shown underneath.',
      noindex: true,
      sitemap: false,
    },
    {
      id: 'not-found',
      kind: 'message',
      route: '/404',
      out: '404.html',
      title: 'Page not found | VectorBench',
      description: 'There’s no page at this address.',
      heading: 'Nothing here yet.',
      lede: 'There’s no page at <code data-path>this address</code>. VectorBench is launching soon. Email us and we’ll tell you when it’s ready.',
      homeLink: 'Go to the homepage',
      noindex: true,
      sitemap: false,
      launched: {
        heading: 'Nothing at this address.',
        lede: 'There’s no page at <code data-path>this address</code>. The SVGs are in the Battle Room.',
        actions: [
          { href: '/arena', label: 'Start voting' },
          { href: '/', label: 'Go to the homepage' },
        ],
      },
    },
  ],
};
