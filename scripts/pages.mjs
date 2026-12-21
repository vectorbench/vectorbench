// The <main> of each arena page. Static shells: src/app.js fills in the
// drawings, standings and form options from the API.

import { BOOTSTRAP_ROUNDS, MIN_VOTES_TO_RANK, SCALE } from '../worker/rating.js';
import { codenameTerms, faq, partnerPrompt, partnerRules } from './content.mjs';
import { activeSponsors, foundingLeft, paidSponsors } from './sponsors.mjs';
import { criteria, firstInstruction, instruction, prompts, secondInstruction } from '../bench.config.mjs';
import { firstRequest as firstToolsRequest, limits as toolLimits, request as toolsRequest, secondRequest as secondToolsRequest } from '../harness/request.mjs';

const html = (text) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** "A, B and C". */
const series = (items) => (items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`);

const key = (label) => `<kbd>${label}</kbd>`;

// The verdict tag on a plate says how you judged it, once you have.
const verdict = (text = '') => `<p class="verdict"${text ? '' : ' hidden'}><span class="verdict-mark" aria-hidden="true"></span><span class="verdict-text">${text}</span></p>`;

// A blank picture stands in until src/arena.js deals a pair: an <img> needs a src.
const BLANK = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';

const plate = (side, letter) => `
        <figure class="plate" data-side="${side}">
          <button class="plate-view" type="button" data-enlarge="${side}" aria-label="Enlarge SVG ${letter}">
            <img src="${BLANK}" alt="SVG ${letter}" width="400" height="400" decoding="async">
          </button>
          <pre class="request plate-code" role="region" tabindex="0" aria-label="SVG code of SVG ${letter}" hidden></pre>
          ${verdict()}
        </figure>`;

// Two small marks: green stars for "both good", red crosses for "both bad".
const pair = (kind) => `<span class="pair pair-${kind}" aria-hidden="true"><i></i><i></i></span>`;

// In place of a reasoning setting after every name: one line, under the
// reveal and the leaderboard, with the details on the sources page.
const effortNote = 'Every model generates at the highest reasoning setting it can finish an SVG at. <a href="/method#settings">Settings by model</a>';

const identity = (side) => `
        <div class="identity" data-side="${side}" hidden>
          <p class="identity-model"></p>
          <p class="identity-note test-note" hidden></p>
          <p class="identity-credit" hidden></p>
          <div class="identity-post" hidden></div>
          <label class="switch identity-code">
            <input type="checkbox" role="switch" data-code="${side}">
            <span class="switch-track" aria-hidden="true"><span class="star"></span></span>
            <span class="switch-label">SVG code</span>
          </label>
          <button class="quiet-button identity-share" type="button" data-share="${side}">Share</button>
        </div>`;

// One criterion the pair can be judged on, besides the vote: A on its left,
// B on its right, what is being asked between them. Optional, and open before
// the vote as well as after; a line goes once it is answered, and one left
// alone says neither is better (src/arena.js).
const judgePick = (c, value, letter) =>
  `<button class="judge-pick" type="button" value="${value}" aria-label="${letter} is better: ${html(c.name)}" disabled><span class="mark">${letter}</span></button>`;

const judgeRow = (c) => `
            <div class="judge-row" role="group" aria-labelledby="judge-${c.id}" aria-describedby="judge-${c.id}-hint" data-criterion="${c.id}"${c.when ? ` data-when="${c.when}" hidden` : ''}>
              ${judgePick(c, 'left', 'A')}
              <p class="judge-what"><span class="judge-name" id="judge-${c.id}">${html(c.name)}</span><span class="judge-hint" id="judge-${c.id}-hint">${html(c.hint)}</span></p>
              ${judgePick(c, 'right', 'B')}
            </div>`;

const judge = () => `
        <section class="judge" id="judge" aria-labelledby="judge-title">
          <header class="judge-head">
            <h2 class="judge-title" id="judge-title">Which is better at each?</h2>
            <p class="judge-note" id="judge-note" aria-live="polite">Optional.</p>
            <button class="judge-undo" id="judge-undo" type="button" hidden>Start over</button>
          </header>
          <div class="judge-rows">${criteria.map(judgeRow).join('')}
          </div>
        </section>`;

/**
 * The standings table: the leaderboard page's and the home page's. Rows are
 * filled by src/leaderboard.js.
 * Until there are enough votes the table stays hidden and #board-lock shows
 * how far there is to go.
 */
/**
 * A sponsor's name as a link, carrying its dates so src/app.js can take it
 * down on the day it ends even if the site hasn't been built since.
 */
const sponsorLink = (sponsor) =>
  `<span class="sponsor" data-from="${html(sponsor.from)}" data-until="${html(sponsor.until)}">${
    sponsor.href ? `<a href="${html(sponsor.href)}" rel="sponsored noopener">${html(sponsor.name)}</a>` : html(sponsor.name)
  }</span>`;

/** The line under the leaderboard naming the current sponsors; nothing when there are none. */
export const sponsorLine = (site) => {
  const sponsors = activeSponsors(site);
  if (!sponsors.length) return '';
  return `
      <p class="sponsor-line"><span class="sponsor-label">${sponsors.length > 1 ? 'Sponsors' : 'Sponsor'}</span> ${sponsors.map(sponsorLink).join(', ')} <a class="sponsor-why" href="/sponsors">What a sponsor is</a></p>`;
};

export const standingsTable = () => `
      <div class="board-lock" id="board-lock" hidden>
        <p class="lock-title" id="lock-title"></p>
        <div class="lock-meter" id="lock-meter" role="progressbar" aria-labelledby="lock-title" aria-valuemin="0"><span class="lock-fill" id="lock-fill"></span></div>
        <p class="lock-count" id="lock-count"></p>
        <a class="cta" href="/arena">Vote now</a>
      </div>
      <table class="standings" id="standings" hidden>
        <thead>
          <tr>
            <th class="col-rank" scope="col">Rank</th>
            <th class="col-model" scope="col">Model</th>
            <th class="col-rating" scope="col">Rating</th>
            <th class="col-span" scope="col"><span class="visually-hidden">Rating with its 95% interval</span><span class="axis" id="axis" aria-hidden="true"></span></th>
            <th class="col-votes" scope="col">Votes</th>
            <th class="col-rate" scope="col">Win rate</th>
          </tr>
        </thead>
        <tbody id="ranked"></tbody>
        <tbody id="unranked" hidden></tbody>
      </table>`;

export const bodies = {
  arena: () => `
    <main class="arena" id="main" data-state="loading">
      <header class="brief">
        <p class="brief-lead">Two models were asked for an SVG of</p>
        <h1 class="brief-prompt" id="prompt" aria-live="polite">&nbsp;</h1>
      </header>

      <div class="bench">${plate('left', 'A')}${plate('right', 'B')}

        <div class="foot" data-side="left">${identity('left')}
        </div>
        <div class="foot" data-side="right">${identity('right')}
        </div>

        <div class="ballot" id="ballot" role="group" aria-label="Your vote">
        <div class="ballot-grid">
          <button class="vote vote-side" type="button" data-outcome="left">${key('←')} A is better</button>
          <button class="vote vote-side" type="button" data-outcome="right">B is better ${key('→')}</button>
          <div class="ballot-even">
            <button class="vote vote-even" type="button" data-outcome="tie">${pair('good')} Both good ${key('↑')}</button>
            <button class="vote vote-even" type="button" data-outcome="both_bad">${pair('bad')} Both bad ${key('↓')}</button>
          </div>
          <button class="skip-pair quiet-button" type="button" data-skip>Skip this pair ${key('Esc')}</button>
        </div>
        </div>
        <div class="after" id="after" hidden>
          <button class="cta next" type="button" id="next">Next matchup ${key('Space')}</button>
          <p class="effort-note">${effortNote}</p>
        </div>
        <div class="check" id="check" hidden></div>
${judge()}
      </div>

      <p class="status" id="status" role="status"></p>

      <dialog class="loupe" id="loupe" aria-label="Enlarged SVG">
        <div class="loupe-bar">
          <p class="loupe-name" id="loupe-name"></p>
          <button class="quiet-button" type="button" id="loupe-flip">Show B</button>
          <button class="quiet-button" type="button" id="loupe-close">Close ${key('Esc')}</button>
        </div>
        <img id="loupe-image" src="${BLANK}" alt="" width="400" height="400">
      </dialog>
    </main>`,

  leaderboard: (site) => `
    <main class="board" id="main">
      <header class="page-head">
        <h1>Leaderboard</h1>
        <p class="page-lede" id="board-summary">Counting votes.</p>
      </header>

      <div class="choices views" id="views" role="radiogroup" aria-label="What the chart shows" hidden>
        <label><input type="radio" name="view" value="rating" checked><span class="mark">Overall rating</span></label>
        <label><input type="radio" name="view" value="criteria"><span class="mark">By criterion</span></label>
      </div>

      <figure class="leads" id="leads" hidden>
        <figcaption class="leads-head">
          <h2 class="leads-title" id="leads-title">Who leads</h2>
          <p class="leads-sub" id="leads-sub"></p>
        </figcaption>
        <div class="leads-scale" aria-hidden="true"><span class="leads-axis" id="leads-axis"></span></div>
        <ol class="leads-rows" id="leads-rows"></ol>
        <p class="leads-key"><span><span class="key-dot" aria-hidden="true"></span>Rating</span><span><span class="key-beam" aria-hidden="true"></span>95% interval</span><span><span class="key-average" aria-hidden="true"></span>An average model</span></p>
        <p class="leads-hint">Bracketed models overlap, so they share a rank. Hover over, tap or tab to a model to see how often voters would prefer it over each of the others.</p>
        <div class="leads-tip" id="leads-tip" hidden></div>
      </figure>

      <figure class="crit" id="crit" hidden>
        <figcaption class="leads-head">
          <h2 class="leads-title">Win rate by criterion</h2>
          <p class="leads-sub" id="crit-sub"></p>
        </figcaption>
        <div class="crit-legend" id="crit-legend" role="group" aria-label="Models shown"></div>
        <div class="crit-plot" id="crit-plot"></div>
        <div class="crit-scroll"><table class="crit-table" id="crit-table"></table></div>
        <div class="crit-empty" id="crit-empty" hidden>
          <p class="lock-title">Not enough judgments to draw this yet</p>
          <p class="lock-count">Under each pair in the Battle Room you can say which SVG is better at each of ${criteria.length} things, such as ${series(criteria.slice(0, 3).map((c) => c.name.toLowerCase()))}. It’s optional, and it’s what this chart is drawn from.</p>
          <p class="lock-count" id="crit-empty-count"></p>
          <a class="cta" href="/arena">Vote now</a>
        </div>
      </figure>

${standingsTable()}

      <p class="board-note" id="board-note" hidden>
        A model’s rank is one more than the number of models confidently ahead of it, meaning their whole interval sits above its own.
        <a href="/method">How the ranking works</a>
        <span class="effort-note">${effortNote}</span>
      </p>${sponsorLine(site)}
    </main>`,

  // The partner program, on one page: the instructions to copy into an
  // agent, then (src/partners.js) sign in, say who to credit, and send the zip
  // of drawings it made.
  partners: (site) => `
    <main class="partners" id="main" data-state="loading">
      <header class="page-head">
        <h1>Partnership program</h1>
        <p class="page-lede">Sign up as a partner and have your SVGs showcased on VectorBench. Generate SVGs for our ${prompts.length} prompts with the models you can run and send them in: they join the same Battle Room and the same ranking as every other SVG, credited to you.</p>
      </header>

      <section class="partners-part" aria-labelledby="how">
        <h2 id="how">Four steps</h2>
        <ol class="partners-steps">
          <li>
            <h3 class="step-name">Copy this into your agent</h3>
            <p>Codex, Claude Code, Antigravity or any other, running the model you want to generate SVGs with.</p>
            <pre class="request pad-source partner-prompt" id="partner-prompt">${html(partnerPrompt(site.url))}</pre>
            <div class="actions">
              <button class="cta" type="button" id="prompt-copy">Copy</button>
              <a class="home-link" href="/partners/kit.zip" download>Download the prompts (zip)</a>
            </div>
            <p class="hint">Or from a terminal, with an API key and the <a href="https://cli.github.com">GitHub CLI</a>: <code>npx vectorbench@latest draw --model &lt;id&gt;</code>. GitHub makes the SVGs on your key and signs each one with the model and reasoning setting it asked for, so we can check them instead of taking your word. Your key is stored as a secret of your own repository and never reaches us. Add <code>--local</code> to generate on your own machine instead, which is the way to use a plan.</p>
          </li>
          <li>
            <h3 class="step-name">Set the highest available reasoning level for your model, up to “max”</h3>
          </li>
          <li>
            <h3 class="step-name">Let it generate</h3>
            <p>It downloads the prompts, generates each one and hands you a zip of SVGs.</p>
          </li>
          <li>
            <h3 class="step-name">Send the zip</h3>
            <p>Sign in below, choose the model, drop the zip in and press Send.</p>
          </li>
        </ol>
      </section>

      <section class="partners-part partners-apply" id="send" aria-labelledby="send-title">
        <h2 id="send-title">Send SVGs</h2>
        <noscript><p class="hint">Sending needs JavaScript. Turn it on and reload.</p></noscript>
        <p class="form-error" id="partner-error" role="alert" hidden></p>

        <div class="apply-signin" id="partner-signin" hidden>
          <p>Sign in first, so your SVGs are yours. We keep your name and email address from the account you sign in with, and nothing else from it. <a class="home-link" href="/privacy#partners">What we store</a></p>
          <div class="actions">
            <a class="cta" id="partner-discord" href="/api/auth/discord/start?return=/partners" hidden>Continue with Discord</a>
            <a class="cta" id="partner-google" href="/api/auth/google/start?return=/partners" hidden>Continue with Google</a>
          </div>
          <p class="hint" id="partner-none" hidden>Signing in isn’t available right now. Come back a little later.</p>
        </div>

        <p class="apply-who" id="partner-who" hidden><span id="partner-me"></span> <button class="quiet-button" type="button" id="partner-signout">Sign out</button></p>

        <section class="submitted apply-status" id="partner-status" tabindex="-1" aria-live="polite" aria-labelledby="partner-status-title" hidden>
          <h3 id="partner-status-title">Sending is off</h3>
          <p id="partner-status-text"></p>
          <div class="actions">
            <a class="home-link" id="partner-contact" href="${site.contact}" hidden>Email us</a>
          </div>
        </section>

        <form class="apply-form partner-desk" id="desk" novalidate hidden>
          <fieldset class="field credit">
            <legend>Credit your SVGs to</legend>
            <div class="choices partner-credit">
              <label><input type="radio" name="creditPlatform" value="x" checked><span class="mark"><svg class="x-logo" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path fill="currentColor" d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z"/></svg><span class="visually-hidden">X</span></span></label>
              <label><input type="radio" name="creditPlatform" value="discord"><span class="mark"><svg class="discord-logo" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path fill="currentColor" d="M20.317 4.37a19.79 19.79 0 0 0-4.885-1.515.074.074 0 0 0-.079.037c-.21.375-.444.864-.608 1.25a18.27 18.27 0 0 0-5.487 0 12.64 12.64 0 0 0-.617-1.25.077.077 0 0 0-.079-.037A19.74 19.74 0 0 0 3.677 4.37a.07.07 0 0 0-.032.027C.533 9.046-.32 13.58.099 18.057a.082.082 0 0 0 .031.057 19.9 19.9 0 0 0 5.993 3.03.078.078 0 0 0 .084-.028 14.09 14.09 0 0 0 1.226-1.994.076.076 0 0 0-.041-.106 13.107 13.107 0 0 1-1.872-.892.077.077 0 0 1-.008-.128 10.2 10.2 0 0 0 .372-.292.074.074 0 0 1 .077-.01c3.928 1.793 8.18 1.793 12.062 0a.074.074 0 0 1 .078.01c.12.098.246.198.373.292a.077.077 0 0 1-.006.127 12.299 12.299 0 0 1-1.873.892.077.077 0 0 0-.041.107c.36.698.772 1.362 1.225 1.993a.076.076 0 0 0 .084.028 19.839 19.839 0 0 0 6.002-3.03.077.077 0 0 0 .032-.054c.5-5.177-.838-9.674-3.549-13.66a.061.061 0 0 0-.031-.03zM8.02 15.33c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.956-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.956 2.418-2.157 2.418zm7.975 0c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.955-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.946 2.418-2.157 2.418z"/></svg><span class="visually-hidden">Discord</span></span></label>
            </div>
            <div class="credit-fields">
              <div class="field" id="partner-handle-field">
                <label for="partner-handle" id="partner-handle-label">X handle</label>
                <input id="partner-handle" name="creditHandle" type="text" maxlength="60" autocomplete="off" autocapitalize="off" spellcheck="false">
              </div>
              <p class="hint" id="partner-own-discord" hidden></p>
            </div>
          </fieldset>
          <div class="field">
            <label for="send-model">Model</label>
            <select id="send-model" name="model"></select>
          </div>
          <div class="field">
            <label for="send-with">Made with <span class="optional">optional</span></label>
            <input id="send-with" name="madeWith" type="text" maxlength="200" autocomplete="off" spellcheck="false" placeholder="The agent and its version, and your plan or API">
          </div>
          <div class="field">
            <span class="field-label">SVGs</span>
            <label class="partner-drop" id="send-drop" for="send-files">
              <span class="partner-drop-ask">Drop the zip here, or <span class="file-pick">choose it</span></span>
              <span class="hint">A .zip of SVGs, or the SVG files themselves, each named after its prompt, like <code>${html(prompts[0].id)}.svg</code>.</span>
            </label>
            <input class="visually-hidden" id="send-files" type="file" multiple accept=".zip,.svg,application/zip,image/svg+xml">
          </div>
          <div class="field open-data">
            <label class="pad-check"><input type="checkbox" id="send-open-data" name="openData"><span class="mark mark-box">Add these to the open dataset</span></label>
            <span class="hint">Optional. The SVGs we accept can also go in VectorBench’s public SVG dataset, under CC0. <a href="/terms#open-data">What that means</a></span>
          </div>
          <ul class="upload-list" id="upload-list" hidden></ul>
          <div class="upload-unmatched" id="upload-unmatched" hidden>
            <p class="field-label">Not sent</p>
            <ul id="upload-unmatched-list"></ul>
          </div>
          <p class="form-error" id="send-error" role="alert" hidden></p>
          <p class="hint" id="upload-summary" role="status"></p>
          <div class="actions">
            <button class="cta" type="submit" id="send-go" disabled>Send</button>
            <button class="quiet-button" type="button" id="send-stop" hidden>Stop</button>
          </div>
          <p class="hint" id="sent-so-far" hidden></p>
        </form>
      </section>

      <section class="partners-part" aria-labelledby="rules">
        <h2 id="rules">The rules</h2>
        <ol class="partners-rules">${partnerRules.map((rule) => `\n          <li>${html(rule)}</li>`).join('')}
        </ol>
        <p>The instructions above already tell your agent all of this. Your SVGs go live once we’ve looked through them; you don’t have to send all ${prompts.length} first. A model that isn’t out yet is welcome if you have early access: it goes up as a stealth model, under a code name we give it, with no maker named. If it’s your lab’s own model, <a href="/labs">the page for labs</a> has the terms.</p>
      </section>

      <section class="partners-part" aria-labelledby="credit">
        <h2 id="credit">Review and credit</h2>
        <p>Every SVG is reviewed before it goes live. We check that it answers its prompt and that it’s the model’s own unedited answer. Once it’s in the Battle Room it’s credited to your X or Discord each time its model is revealed. We also showcase some of the best on our X account, <a href="https://x.com/VectorBench">@VectorBench</a>, crediting your handle in every post.</p>
      </section>

      <section class="partners-part partner-script" id="script" aria-labelledby="script-title" hidden>
        <h2 id="script-title">Or let your agent send them</h2>
        <p>With a partner key, a script or your agent can send the SVGs itself, one request per SVG. The key is shown once.</p>
        <div class="apply-code" id="partner-key-box" hidden>
          <code id="partner-key"></code>
          <div class="actions">
            <button class="quiet-button" type="button" id="partner-copy">Copy</button>
          </div>
          <p class="hint">Getting another key switches this one off. Anyone who has it can send SVGs in your name, so keep it to yourself.</p>
        </div>
        <p class="form-error" id="partner-key-error" role="alert" hidden></p>
        <div class="actions">
          <button class="quiet-button" type="button" id="partner-get">Get a partner key</button>
        </div>
        <pre class="request pad-source">${html(`for svg in drawings/*.svg; do
  jq -n --arg model "<model id>" --arg effort "max" \\
     --arg prompt "$(basename "$svg" .svg)" --rawfile svg "$svg" \\
     '{model: $model, effort: $effort, prompt: $prompt, svg: $svg}' |
  curl -sS ${site.url}/api/partners/drawings \\
    -H "Authorization: Bearer $VB_KEY" \\
    -H "Content-Type: application/json" \\
    --data-binary @-
done`)}</pre>
        <p class="hint">Model ids are listed by <code>GET ${html(site.url)}/api/partners/me</code> with the same header. An SVG can be up to 200 KB, and a partner can send 500 SVGs a day. A second SVG for the same prompt and model is refused: the first answer stands.</p>
      </section>
    </main>`,

  method: (site) => `
    <main class="prose" id="main">
      <h1>How the ranking works</h1>
      <p class="page-lede">VectorBench rates AI models on one question: given two SVGs generated for the same prompt, with no model names shown, which do people prefer? Each model builds its SVG in a sandbox with code and tools, so the result reflects how well it uses them as much as how it composes a picture. <a href="#limits">What the ratings don’t show</a> is below.</p>

      <h2>The matchup</h2>
      <p>Every model gets the same prompts and answers each with an SVG. A matchup is two of those SVGs for one prompt, from two different models. Which SVG lands on the left is a coin toss, and the model names stay hidden until you vote.</p>
      <p>You can say A is better, B is better, both are good, or both are bad. After you vote we show which model made each one. Which SVG goes on the left is decided at random each time. You’re never dealt a pair you’ve already judged.</p>
      <p>The next pair is chosen in two steps. First, which two models: every pairing starts out equally likely, however many prompts each model has answered. A model with fewer votes than the most-voted one comes up more, up to 16 times as often while it is far behind, so a model that joins late catches up and every model’s interval on the leaderboard narrows at the same pace. A pairing with fewer votes also comes up a little more, so every head-to-head fills in, and the models you’ve just seen step back. Then, which prompt, among those both have drawn and you haven’t just seen.</p>
      <p>Some SVGs move and some are still. On a prompt where the votes show animated SVGs clearly beating still ones, at least 20 such votes with motion winning well beyond chance, an animated SVG only meets other animated ones and a still one other still ones, so the vote turns on the SVG rather than on whether it moves.</p>

      <h2>The rating</h2>
      <p>Ratings come from a Bradley-Terry model, the same statistical method LM Arena uses, reported on the familiar Elo scale. It finds the set of ratings that best explains every vote at once, so the result doesn’t depend on the order votes arrived in and no vote counts more than another.</p>
      <p>The scale is centered on 1000. A gap of ${SCALE} points means the stronger model is preferred ten times out of eleven; a gap of 100 means about 64% of the time. “Both good” and “both bad” each count as half a win for either side.</p>
      <p>When the SVGs themselves are replaced, the ratings start again from the votes on the new ones, once those reach 1,000 with at least 100 for every model. Until then the older votes still count, and they stay on record either way.</p>

      <h2 id="criteria">Judging by criterion</h2>
      <p>Under each pair you can also say which SVG is better at one thing at a time. It’s optional, you can do it before or after you vote, and it never changes your vote or the ratings. Skip any where neither is better: an answer you don’t give isn’t counted for either side. The leaderboard’s second chart is drawn from these answers alone: for each model, how often its SVG was called the better one on each criterion. A model is placed on a criterion once it has 20 judgments there.</p>
      <ul>
${criteria.map((c) => `        <li><strong>${html(c.name)}.</strong> ${html(c.hint)}${c.when === 'animated' ? ' Asked only when at least one of the two SVGs moves.' : ''}</li>`).join('\n')}
      </ul>
      <p>Each is something you can see in the SVG and that the <a href="#tools">sandbox</a> gives a model a tool to get right: parts placed from measurements in code, 3D models drawn with hidden surfaces removed, shading worked out from the lights, color chosen in a perceptual color space, generated repetition and noise, a look at the SVG as a thumbnail and close up, a check for stray and broken shapes, and a look at several moments of an animation. So the chart shows which models use those tools well. Whether an SVG shows what was asked is left to the vote itself.</p>

      <h2>The interval and the rank</h2>
      <p>Each rating comes with a 95% interval, drawn as a beam on the leaderboard. We get it by refitting the ratings on ${BOOTSTRAP_ROUNDS.toLocaleString('en-US')} resampled copies of the votes and seeing how far each rating moves. A short beam means the votes agree; a long one means we need more of them.</p>
      <p>A model’s rank is one more than the number of models that are confidently better than it, meaning their whole interval sits above its own. Two models whose beams overlap share a rank until the votes separate them. A model needs ${MIN_VOTES_TO_RANK} votes before it’s ranked at all.</p>

      <h2 id="runs">Our own runs</h2>
      <p>Every model gets the same request, word for word, at the highest reasoning setting it can finish an SVG at, and what it hands in is kept. No choosing the best of several, no edits. A run that breaks off before it hands anything in, because the service failed or a usage limit ran out, isn’t an answer: it’s started again, up to three times, and after that the prompt is left without an SVG for that model. An SVG goes live as soon as it’s done and checked, so a model doesn’t wait for its whole set.</p>
      <p>Since 19 November 2026 we run only on subscriptions, not through paid APIs. Claude models are asked through Claude Code on a Claude subscription, working through the same sandbox tool as every other model; Claude Code still adds a short note of its own, about 560 tokens with the working folder, system and date. OpenAI’s models are asked the same way through Codex on a ChatGPT subscription: our request is the only input, with no system prompt of Codex’s own, and the model has only our tool, in the same sandbox, with the same budget; ChatGPT’s own output cap applies instead of ours. Other makers’ models get new SVGs only from <a href="#partners">partners</a>, or from a lab that gives us credits for its API. One exception, by our choice: Gemini Helium’s SVGs were asked on 19 December 2026 through a paid reseller of the makers’ APIs, with its Chat Completions interface. The reseller adds about 33 tokens of its own to each request, which we can’t see, and its replies name the model we asked for, so its logs can’t show which model answered the way a maker’s response IDs do. Their SVGs already on the site were asked before then, through the makers’ APIs or through OpenRouter pinned to the maker’s own servers. Every request and answer is logged with the provider’s response ID and the route it took.</p>
      <h3 id="lineup">Which models are run</h3>
      <p>The lineup starts from the frontier: every public model whose score at its highest setting is within 10 points of the leader on the Artificial Analysis Intelligence Index, rechecked monthly. We also add some models outside that margin by choice, as we did with Claude Sonnet 5.5, Claude Haiku 5.5, Gemini 4 Hydrogen and GPT-6 Luna, and take models out by choice. A model that drops out of the margin stays on the leaderboard with the SVGs it has; one we take out leaves the site, and its SVGs and votes stay in the record. Nobody can pay for a place either way.</p>
      <h3 id="tools">Generating with tools</h3>
      <p>Since 17 November 2026 every SVG is generated with tools instead of in one reply. Each model works in its own Linux sandbox with no network, through one tool, bash. It can render its SVG exactly as voters will see it and look at the picture, zoom in on any part, set versions side by side, write code that models the subject and generates the shapes, and change the file as often as it likes, all within the same budget for every model, now ${toolLimits.replies} replies and ${toolLimits.minutes / 60} hours. The file it hands in is its entry, and it has to be under 200 KB and pass the same checks as any SVG on the site. Each model gets one run per prompt.</p>
      <p>Before that, prompts added from 16 November 2026 on were asked with one plain request and the first answer was kept. Those SVGs are retired; in a matchup both SVGs were always made the same way.</p>
      <p>On 18 November 2026 the harness went to version 2. The request now asks each model to build its SVG with code wherever code does better than hand-written markup: the subject’s real structure, repeated detail, organic form, light and lettering. It also welcomes animation where the subject has motion of its own, as SVG animation that plays in the &lt;img&gt; tag, and a new command shows an animated SVG at several moments. The sandbox gained libraries for 3D solids, noise, boolean operations on curves and perceptual color, open-license typefaces to outline lettering in, the SVGO minifier, and commands to zoom in on an SVG, compare versions, see where its bytes go and shrink it. The budget went from 30 replies to 40. SVGs made before then were made with version 1, and every SVG’s log records the harness version, the sandbox image and the exact request it was sent.</p>
      <p>Later the same day, after test runs, it went to version 3. The sandbox gained vb3d, a module that renders 3D models as shaded SVG with hidden surfaces removed and cast shadows, OpenCV, and a one-page guide in the working folder. The request now asks for the real thing’s measurements in the code, for the thing itself rather than a diagram of it (no arrows, axis lines or callouts unless the subject calls for them), for the subject before the setting, and for a close check of every part before handing in. On 29 November 2026 every Claude model and GPT-6.2 Sol had all their SVGs remade with version 3. The other OpenAI models are being remade the same way as subscription use allows, each SVG replacing the old one as it’s done. Our Gemini 4 SVGs are version 1; Gemini Helium’s are version 4.</p>
      <p>On 12 December 2026 it went to version 4: the same request, tool and sandbox, with three hours in place of one. Time the model couldn’t use doesn’t count against it any more: the machine running the harness asleep, a request made again after a dropped connection, or a wait for a rate limit. Each log records any such time apart from the budget. A version 3 run of GPT-6.3 Astra had been cut off at reply 30 of 40 after the machine slept for ten hours partway through.</p>
      <h3 id="request">The request</h3>
      <p>Generating with tools, this is the whole of what each model is sent as its first message, with the prompt in place of the brackets:</p>
      <pre class="request">${html(toolsRequest('[the prompt]'))}</pre>
      <p>Version 1 of the harness, from 17 November 2026, sent this, with a budget of 30 replies:</p>
      <pre class="request">${html(firstToolsRequest('[the prompt]'))}</pre>
      <p>Version 2, on 18 November 2026, sent this:</p>
      <pre class="request">${html(secondToolsRequest('[the prompt]'))}</pre>
      <p>One plain request was this message alone, and partners still give their agents these words.</p>
      <pre class="request">${html(instruction('[the prompt]'))}</pre>
      <p>From 16 to 18 November 2026 the plain request asked for a still image instead:</p>
      <pre class="request">${html(secondInstruction('[the prompt]'))}</pre>
      <p>SVGs made before 16 November 2026 were asked more briefly. Their logs keep the exact words each model was sent.</p>
      <pre class="request">${html(firstInstruction('[the prompt]'))}</pre>
      <h3 id="settings">Reasoning settings</h3>
      <p>Each model is asked at the highest reasoning setting its API accepts, and a run on a subscription uses the same level. A mode an agent offers beyond that level, such as one that hands the work to extra subagents, isn’t a reasoning setting and isn’t used. The names differ by maker, so the top of one scale isn’t the top of another: Claude Fable 5.2, Claude Opus 5.5, Claude Sonnet 5.5, Claude Haiku 5.5, GPT-6 Astra, GPT-6.1 Sol, GPT-6.2 Sol, GPT-6.2 Astra, GPT-6.3 Astra, GPT-6 Luna, GPT-6.1 Terra and Gemini Helium go up to max; Gemini 4 Hydrogen to xhigh; Gemini 4 Carbon to high. Two models are asked below their top: Claude Opus 5.5 and Claude Sonnet 5.5. At max they ran past the 128K-token output limit before finishing most SVGs, so they are asked at xhigh, one step down. SVGs they made at max before the change keep that label. Gemini Helium’s API takes max above xhigh; in our tests it thought about as long at either.</p>

      <h2 id="partners">Partners’ SVGs</h2>
      <p>Not every SVG is one we asked for ourselves. <a href="/partners">Partners</a> are people we approve to run our prompts with models they have access to, in an agent of their choosing, and send us the SVGs.</p>
      <p>There is one pool and one ranking. A partner’s SVG for a prompt can meet any other model’s SVG for it in the Battle Room, ours or anyone’s, and every vote counts toward the same ratings. A model can have more than one SVG for a prompt in the pool; a matchup shows one of them, and the reveal names the model and credits the partner.</p>
      <p>Partners follow these rules:</p>
      <ul>${partnerRules.map((rule) => `\n        <li>${html(rule)}</li>`).join('')}
      </ul>
      <p>Each SVG is sent with its model. Before it joins the Battle Room we check that it answers the prompt it was entered for, that it’s consistent with what the named model produces, and that it’s the model’s unedited output. SVGs with scripts or anything loaded from outside the file are refused automatically, and so is anything over 200 KB unless we’ve looked at it and let it in by hand. A partner’s SVGs go live once we’ve looked through them, without waiting for the model’s whole set.</p>
      <p>An SVG made with <code>vectorbench draw</code> doesn’t rest on the partner’s word for its model. It is made on GitHub’s own runners, by <a href="https://github.com/vectorbench/vectorbench/blob/main/.github/workflows/draw.yml">our workflow</a> at a released version, on the partner’s API key, and GitHub signs the SVG together with a record of the run: the model and reasoning setting that were asked for, and the provider’s response IDs. We check that signature when the SVG is sent, and refuse one that was changed afterwards or signed by anything else. Its reveal links to the run. What the signature can’t show is how many times someone ran it before sending, and SVGs made on a subscription, on the partner’s own machine, still rest on our review alone.</p>
      <p>A partner with early access can send SVGs from a model that isn’t out yet. They’re checked and voted on like any other, and count toward the same ranking. The model goes up as a stealth model: under a code name we give it, such as Cherry, marked “Stealth test model”, with no maker named. A lab can enter its own model the same way, free, in <a href="/independence#pilot">the codename pilot</a>.</p>
      <p>If a problem turns up later, we take the SVG out. The votes it had already received stay in the record.</p>

      <h3>SVGs from X posts</h3>
      <p>When an SVG was first shown in a post on X, we show that post under the SVG once its model is revealed. To pair the two, we need the SVG code itself. We render that code and compare it automatically with the picture in the post. If any part of the picture comes out different, the code is refused, so what you vote on is what was posted.</p>

      <h2>Keeping votes honest</h2>
      <p>Votes only count for a matchup we dealt, once, from the browser we dealt it to. A browser may have to pass a bot check (Cloudflare Turnstile) before its votes are taken; most people never see it. One browser can cast 30 votes a minute and 300 a day, and a vote cast faster than anyone could look at two SVGs is turned away. Each pair is judged once a day per network address, whatever browser or cookie asks, so clearing cookies doesn’t buy a second vote; people sharing an address share the pairs for that day.</p>
      <p>We also look for voting that doesn’t look like people: answers given too quickly, one browser picking the same model nearly every time, many browsers behind one address, and bursts from one network. Votes like that are taken out of the count and the ratings are fitted again without them. The votes themselves stay on record.</p>
      <p>To do this we keep a random ID in a cookie, a scrambled form of your network address and of the network around it, and the number of the operator that network belongs to. Nothing else about you.</p>

      <h2 id="limits">What the ratings don’t show</h2>
      <p>The ratings answer a narrow question. Read them with these limits in mind:</p>
      <ul>
        <li>A model’s SVG for a prompt is a single try, kept as it came out. Another try could change a matchup.</li>
        <li>There are only ${prompts.length} prompts, chosen by us, and they lean toward the subjects we found fun.</li>
        <li>The harness has changed several times, and not every model ran under the same version or on the same day. Partners’ SVGs come from agents and setups of their own.</li>
        <li>Models don’t run on equal terms: reasoning settings mean different things from maker to maker, and each subscription agent brings its own limits.</li>
        <li>Voters are whoever visits, voting on taste with no rubric (judging by criterion is optional and kept apart from the ratings), and the votes are spread thin across many models and prompts.</li>
        <li>Generating SVG with these tools is a narrow task. A rating here says little about a model’s work anywhere else.</li>
      </ul>

      <h2>What the ranking is built on</h2>
      <p>The rating method isn’t ours. It follows published work, which you can check our numbers against:</p>
      <ul class="references">
        <li><a href="https://github.com/Arena-OSS/arena-rank" rel="noopener">arena-rank</a>, LM Arena’s open-source Bradley-Terry ranking, which our fit matches on scale and tie handling.</li>
        <li><a href="https://www.lmsys.org/blog/2023-12-07-leaderboard/" rel="noopener">LMSYS on moving from online Elo to Bradley-Terry</a>, and why the order of votes shouldn’t matter.</li>
        <li><a href="https://doi.org/10.1214/aos/1079120141" rel="noopener">Hunter, “MM algorithms for generalized Bradley-Terry models”</a> (Annals of Statistics, 2004), the fitting procedure we use.</li>
      </ul>

      <h2 id="independence">Who pays, and what’s open</h2>
      <p>Nobody can pay for a place in this ranking. <a href="/independence">The independence page</a> says who may pay VectorBench and for what, who has, and which parts of the benchmark are open for anyone to check.</p>
      <p>Spotted something wrong? <a href="${site.contact}">Email us</a>.</p>
    </main>`,

  // What a sponsor buys and what it costs. The offer (places, price, term)
  // and the sponsors themselves come from site.config.mjs; the audience
  // figures are filled in by src/sponsors.js from GET /api/audience, so the
  // page never quotes a number that has gone stale.
  sponsors: (site) => {
    const offer = site.sponsorOffer;
    const left = foundingLeft(site);
    const current = activeSponsors(site);
    const dollars = (n) => `$${n.toLocaleString('en-US')}`;
    const number = (n) => ['no', 'one', 'two', 'three', 'four', 'five', 'six'][n] ?? String(n);
    const contact = site.sponsorContact ?? site.contact;
    return `
    <main class="prose" id="main">
      <h1>Sponsor VectorBench</h1>
      <p class="page-lede">VectorBench is a blind ranking of how well AI models generate SVGs. Sponsors pay for the SVGs and the hosting, and are named for it. They have no say in the ranking.</p>

      <h2 id="founding">Founding sponsors</h2>
      <p>There are ${number(offer.slots)} founding places. Each runs for ${number(offer.months)} months from the day of the public launch, which is planned for the next major model release, and costs ${dollars(offer.monthly)} a month: ${dollars(offer.monthly * offer.months)} for the term. ${
        left === 0 ? 'All of them are taken.' : left === offer.slots ? `All ${number(left)} are open.` : `${number(left)[0].toUpperCase()}${number(left).slice(1)} of the ${number(offer.slots)} ${left === 1 ? 'is' : 'are'} still open.`
      }</p>

      <h2 id="gets">What a sponsor gets</h2>
      <ul>
        <li>Its name and link under <a href="/leaderboard">the leaderboard</a>, labeled “Sponsor”.</li>
        <li>Its name and link on this page, and in the README of the open-source repository.</li>
        <li>A credit in the weekly results post from <a href="${site.social.x}" rel="noopener">@VectorBench</a> on X.</li>
        <li>A place under “Who has paid” on <a href="/independence#paid">the independence page</a>, for as long as the site is up.</li>
      </ul>

      <h2 id="not">What it doesn’t get</h2>
      <p>A sponsor has no effect on which SVGs are shown, how votes are counted, how models are rated, which models are run or which prompts are asked. It sees nothing about voters and gets no results ahead of anyone else. We may rank, and write about, a sponsor’s products and its competitors’ as we would anyone’s. <a href="/independence">The independence page</a> has the whole rule.</p>
      <p>A lab whose model is on the leaderboard can’t be a sponsor. If a sponsor releases a model that we go on to rank, its sponsorship ends and the months it hasn’t used are refunded. A lab can give credits for its own models instead: <a href="/labs">what we ask labs for</a>.</p>

      <h2 id="audience">Who sees it</h2>
      <p>VectorBench is for people who follow new AI models and want to see which one generates the best SVGs. The site is young, and these are its numbers as of now, counted live.</p>
      <dl class="model-facts audience" id="audience-facts">
        <div><dt>Votes counted, all time</dt><dd data-audience="votes">…</dd></div>
        <div><dt>Votes in the last 7 days</dt><dd data-audience="weekVotes">…</dd></div>
        <div><dt>Voters in the last 7 days</dt><dd data-audience="weekVoters">…</dd></div>
        <div><dt>Page views in the last 7 days</dt><dd data-audience="weekViews">…</dd></div>
      </dl>
      <p class="hint">Page views leave out anyone whose browser asks not to be tracked. <a href="/api/audience">The same numbers as JSON</a></p>

      <h2 id="current">Current sponsors</h2>${
        current.length
          ? `
      <ul>${current.map((sponsor) => `\n        <li>${sponsorLink(sponsor)}</li>`).join('')}
      </ul>`
          : `
      <p>None yet.</p>`
      }

      <h2 id="how">How it works</h2>
      <p>Write to <a href="${contact}">${contact.replace('mailto:', '')}</a>. We send a one-page agreement that says what’s above, and an invoice for the term. You send the name and link to show. Either side can end it early, and the months not used are refunded.</p>
    </main>`;
  },

  // The page the lab emails link to: what we ask a lab for, the free codename
  // pilot, what a lab gets. Written for someone who clicked from a short
  // email. The audience figures are filled in by src/sponsors.js from
  // GET /api/audience, as on /sponsors; the pilot's terms come from
  // scripts/content.mjs, the same words /independence#pilot shows.
  labs: (site) => `
    <main class="prose" id="main">
      <h1>For labs</h1>
      <p class="page-lede">VectorBench is a blind ranking of how well AI models generate SVG with code: every model gets the same ${prompts.length} prompts, the same request and the same sandbox. People vote between two models’ SVGs for the same prompt without seeing the names, and the votes alone set <a href="/leaderboard">the leaderboard</a>.</p>
      <dl class="model-facts audience" id="audience-facts">
        <div><dt>Votes counted, all time</dt><dd data-audience="votes">…</dd></div>
        <div><dt>Votes in the last 7 days</dt><dd data-audience="weekVotes">…</dd></div>
        <div><dt>Voters in the last 7 days</dt><dd data-audience="weekVoters">…</dd></div>
        <div><dt>Page views in the last 7 days</dt><dd data-audience="weekViews">…</dd></div>
      </dl>
      <p class="hint">Counted live. <a href="/api/audience">The same numbers as JSON</a></p>

      <h2 id="ask">What we ask for</h2>
      <ul>
        <li><strong>Credits for your own models.</strong> They pay for SVGs of your models and nothing else: the same request, the same sandbox and the same budget as every other model, as <a href="/method#runs">the method page</a> describes. Without them, a model we can’t run on our own subscriptions gets new SVGs only from partners.</li>
        <li><strong>Access on or before launch day</strong>, so a new model’s SVGs are in the Battle Room the day it ships. Given before the release, it lets us generate ahead and put the SVGs live when the model is out.</li>
      </ul>

      <h2 id="pilot">The codename pilot</h2>
      <p>A model that isn’t out yet can join the blind pool under a codename. It’s free, and the terms are the same for every lab:</p>
      <ul>${codenameTerms.map((term) => `\n        <li>${term}</li>`).join('')}
      </ul>

      <h2 id="gets">What a lab gets</h2>
      <ul>
        <li><strong>Launch-day coverage.</strong> Its new model in the Battle Room and on the leaderboard from the day it ships, and in our posts from <a href="${site.social.x}" rel="noopener">@VectorBench</a> on X, as for any new model we have SVGs of.</li>
        <li><strong>Per-prompt results for its models</strong>, as public aggregates: how each model does prompt by prompt and against each rival. What we send a lab, we publish for everyone, and it never says anything about a voter.</li>
        <li><strong>Its name under <a href="/independence#paid">“Who has paid”</a></strong> when it gives credits, with what the credits paid for.</li>
      </ul>

      <h2 id="rating">None of it moves a rating</h2>
      <p>Credits, early access and the pilot don’t buy a rating, a rank or a place in the lineup, or any say in which prompts are asked or which SVGs are shown. Ratings come only from blind votes. <a href="/independence">The independence page</a> has the whole rule.</p>

      <h2 id="contact">Write to us</h2>
      <p><a href="${site.contact}">${site.contact.replace('mailto:', '')}</a>. Say which you’re interested in: credits, launch-day access or the pilot.</p>
    </main>`,

  // Who may pay and what for, who has, and what is open. The rule is the
  // owner's: money buys work or a labeled placement, never position. The
  // names under "Who has paid" and the links under "What’s open" come from
  // site.config.mjs, so a new sponsor or a published dataset is a config
  // change.
  independence: (site) => {
    const open = site.open ?? {};
    const where = (href, label) => (href ? ` <a href="${href}" rel="noopener">${label}</a>` : ' The link will be here when it’s up.');
    const paid = [...paidSponsors(site), ...(site.paid ?? [])];
    return `
    <main class="prose" id="main">
      <h1>Independence</h1>
      <p class="page-lede">The ranking is made by voters and by nothing else. This page says who may pay VectorBench and what they get for it, who has paid, and which parts of the benchmark are open.</p>
      <p class="hint">Last updated ${site.policiesUpdated}.</p>

      <h2>What money can’t buy</h2>
      <ul>
        <li>A rating or a rank. Both come only from blind votes, counted <a href="/method">as the method page describes</a>.</li>
        <li>A place in the lineup. <a href="/method#lineup">Which models are run</a> follows a public rule and our own choices, which we name, and money plays no part in either.</li>
        <li>A say in which prompts are asked, which SVGs are shown, or how often.</li>
        <li>Anything about a voter. Nobody who pays sees more about voters than what we publish for everyone.</li>
      </ul>

      <h2 id="who">Who may pay, and for what</h2>
      <h3>Sponsors</h3>
      <p>A company can sponsor VectorBench and be named for it. A sponsor is labeled as one wherever it appears. A lab whose model is on the leaderboard can’t be a sponsor. <a href="/sponsors">What a sponsor gets, and what it costs</a></p>
      <h3>Credits from labs</h3>
      <p>A lab can give us credits for its own API, so its models can be run. Credits pay for SVGs and nothing else: the same request, the same sandbox and the same budget as every other model. A lab that gives credits is named below. <a href="/labs">What we ask labs for, and what they get</a></p>
      <h3 id="pilot">The codename pilot</h3>
      <p>A lab can enter a model that isn’t out yet in the blind pool under a codename. It’s free, and these rules hold:</p>
      <ul>${codenameTerms.map((term) => `\n        <li>${term}</li>`).join('')}
      </ul>
      <h3 id="tests">Paid tests before a release</h3>
      <p>Later, a lab may be able to pay to have a model that isn’t out yet run on our prompts and voted on blind, under a codename, and get its results privately. This isn’t on offer. If it ever is, these rules hold:</p>
      <ul>
        <li>One price, published on this page, the same for every lab.</li>
        <li>Votes on a codename model stay out of the public ratings until the model is released.</li>
        <li>After the release we name every model that was tested this way, including the ones that never shipped under that name, with the lab that paid and when.</li>
        <li>Once it’s out, the model is ranked like any other: from votes on SVGs made in the open.</li>
      </ul>
      <h3>Analysis</h3>
      <p>Anyone can pay us to study the public results for them, such as how a model does prompt by prompt. They pay for our time. They don’t get anything about a voter, and they don’t get votes ahead of everyone else.</p>
      <h3>Supporters</h3>
      <p>Anyone can give money to support VectorBench, once a way to do it is set up. A supporter gets our thanks and nothing else.</p>

      <h2 id="paid">Who has paid</h2>${
        paid.length
          ? `
      <ul>${paid.map((item) => `\n        <li>${item.href ? `<a href="${item.href}" rel="noopener">${html(item.name)}</a>` : html(item.name)}: ${html(item.what)}</li>`).join('')}
      </ul>`
          : `
      <p>Nobody yet. VectorBench has taken no money and no credits from anyone. When that changes, the name goes here, with what it paid for.</p>`
      }

      <h2 id="open">What’s open</h2>
      <p>A ranking you can’t check is only a claim. These are, or are about to be, open to anyone:</p>
      <ul>
        <li><strong>The request.</strong> Every word a model is sent is on <a href="/method#request">the method page</a>. The prompts are under CC BY 4.0.</li>
        <li><strong>The code.</strong> The site, the rating fit and the sandbox the models work in, under the Apache 2.0 license.${where(open.code, 'The repository')}</li>
        <li><strong>The SVGs.</strong> Every SVG we made ourselves for the public prompts, as the model handed it in, dedicated to the public domain under CC0. An SVG someone else made is included only if they asked for that.${where(open.drawings, 'The SVG dataset')}</li>
        <li><strong>The votes.</strong> Published every month, a month behind, under CC BY 4.0: for each vote the two SVGs, the answer, the day and how long it took. Network data is never included, and each release replaces the voter IDs with new ones, so two releases can’t be joined to follow one voter.${where(open.votes, 'The votes dataset')}</li>
      </ul>
      <p>A small set of prompts is kept back and never published, so that a paid test before a release can’t be prepared for. Those prompts aren’t used for the public ranking, and the SVGs made for them stay private too. The codename pilot uses the public prompts.</p>

      <p>Questions go to <a href="${site.contact}">${site.contact.replace('mailto:', '')}</a>.</p>
    </main>`;
  },

  // A template: the Worker (worker/seo.js) fills the elements with ids and
  // serves the result at /models/<id>. No drawings here: showing which model
  // drew one would spoil the blind vote in the Battle Room.
  model: () => `
    <main class="model" id="main">
      <header class="page-head">
        <nav class="crumbs" aria-label="Breadcrumb"><a href="/leaderboard">Leaderboard</a></nav>
        <h1 id="model-name">Model</h1>
        <p class="page-lede" id="model-lede"></p>
      </header>

      <dl class="model-facts" id="model-facts"></dl>

      <h2>Head to head</h2>
      <p class="model-note">Every vote this model has been in, by the model it was up against. Expected is how often the ratings say voters would prefer it.</p>
      <div class="rivals-scroll">
        <table class="rivals">
          <thead>
            <tr>
              <th scope="col">Against</th>
              <th scope="col">Votes</th>
              <th scope="col">Won</th>
              <th scope="col">Lost</th>
              <th scope="col">Even</th>
              <th scope="col">Win rate</th>
              <th scope="col">Expected</th>
            </tr>
          </thead>
          <tbody id="rivals-rows"></tbody>
        </table>
      </div>

      <div class="actions model-actions">
        <a class="cta" href="/arena">Vote in the Battle Room</a>
        <a class="home-link" href="/leaderboard">The full leaderboard</a>
        <a class="home-link" href="/method">How the ranking works</a>
      </div>
    </main>`,

  faq: () => `
    <main class="faq" id="main">
      <header class="page-head">
        <h1>Questions, answered</h1>
      </header>
      <dl class="answers">${faq
        .map(
          (item) => `
        <div class="answer">
          <dt>${item.q}</dt>
          <dd>${item.a}</dd>
        </div>`,
        )
        .join('')}
      </dl>
    </main>`,

  privacy: (site) => `
    <main class="prose" id="main">
      <h1>Privacy</h1>
      <p class="page-lede">VectorBench has no ad trackers, and you never need an account to vote. This is everything it stores, why, and for how long.</p>
      <p class="hint">Last updated ${site.policiesUpdated}.</p>

      <h2>When you vote</h2>
      <p>We set one cookie, <code>vb_voter</code>, holding a random ID that lasts a year. It’s how a vote is counted once and how we avoid dealing you the same pair twice. With each vote we store that ID, the pair you saw, your answer, how long you took, and which SVG you called better on any single criteria you chose to judge. Votes are the benchmark, so they’re kept for as long as the leaderboard is.</p>
      <p>We also store a scrambled form of your network address and of the network around it, and the number of the operator that network belongs to. None of these can be turned back into your address. We use them only to limit how fast one visitor can vote, and to find votes cast by scripts. The record of which pairs we dealt you is deleted after a day.</p>
      <p id="open-votes">We publish the votes as open data, once a month and a month behind, so anyone can check the ranking. A published vote says which two SVGs were shown, the answer, the day, and how long the voter took, rounded. It never includes the scrambled network details, and the random ID is replaced with a different one in every release, so the releases can’t be joined to follow one browser. <a href="/independence#open">What’s open</a></p>
      <p>If the bot check runs, a second cookie, <code>vb_pass</code>, records for a day that this browser passed it, so it isn’t checked again for every vote.</p>

      <h2 id="partners">When you send SVGs as a partner</h2>
      <p>To send SVGs as a <a href="/partners">partner</a>, you sign in with Google or Discord, and the provider tells us its ID for your account, your display name (and, from Discord, your username), your email address and whether it has been verified. We don’t receive your password, and we don’t keep the provider’s access token: it’s used once, to ask who signed in. The sign-in is kept in a cookie, <code>vb_session</code>, for seven days or until you sign out; another, <code>vb_oauth</code>, lasts up to ten minutes while you’re away signing in. Signing in on its own stores nothing with us.</p>
      <p>When you first send SVGs we store which provider you used, its ID for you, your name and email address from it, and the X or Discord name you want credited. We use the email address to tell you when your SVGs are accepted, and only if the provider says it’s verified.</p>
      <p>An SVG made with <code>vectorbench draw</code> comes with GitHub’s signature and a record of its run, which name the public GitHub repository the run happened in (yours) and the run’s address. We store those with the SVG, and its reveal links to the run. Your API key is never part of this: it stays a secret of your repository on GitHub and isn’t sent to us.</p>
      <p>Each SVG you send is stored with the model you sent it under, what you said it was made with, whether you asked for it to go in the open dataset, and any reasoning setting, run details or session log a script of yours adds. A session log holds whatever your agent recorded, which can include file paths and your username on that machine, so read it before you send it. An SVG that joins the Battle Room is public, credited to the name on your application.</p>
      <p>When an SVG first appeared in a public post on X, we store a link to the post and a copy of its public words, author and date, and show them under the SVG.</p>
      <p>If you ask for a partner key, to send SVGs from a script, we never store the key itself, only a scrambled form of it (its SHA-256 hash), when it was issued and when it was last used. Getting a new key switches the old one off.</p>
      <p>An accepted partner’s record is kept, with its SVGs, for as long as its SVGs are in the benchmark. A declined one is deleted 90 days after the decision. One that’s still waiting is kept until it’s decided, and you can <a href="${site.contact}">ask us</a> to delete any of them sooner.</p>

      <h2>Page views</h2>
      <p>We count which pages are opened each day and which site sent the visitor. The count has no cookie and no visitor ID, and nothing is counted if your browser sends a Do Not Track or Global Privacy Control signal.${
        site.analytics.cloudflare
          ? ' We also use Cloudflare Web Analytics, which measures visits and page speed without cookies and without following you to other sites.'
          : ''
      }</p>

      <h2>On your device</h2>
      <p>Besides the cookies above, the partners page keeps one note in your browser while you’re away signing in, so it can take you back to the form. It’s gone when you close the tab.</p>

      <h2>When we write to each other</h2>
      <p>If you email us, we keep the message so we can answer it. If we’ve written to you about SVGs you posted publicly, we keep your public handle, the post we wrote about and what we sent, so we don’t write twice.</p>
      <p>If you sponsor VectorBench, give it credits, enter a model in <a href="/labs#pilot">the codename pilot</a>, or pay for a test or for analysis, we keep the names and addresses of the people we deal with, and any agreement and invoices, for as long as the law asks us to keep business records.</p>

      <h2>Who else handles it</h2>
      <p>Cloudflare hosts the site, its database and its mail, so every request passes through its network and it keeps its own short-lived logs. The bot check on voting is Cloudflare Turnstile, which runs in your browser when the check is on. Nothing on our pages loads from X, Discord, Google or a model provider. If you sign in to send SVGs as a partner, Google or Discord handles the sign-in on its own pages, under its own privacy policy, and knows that you signed in to VectorBench.</p>
      <p>We don’t sell what we store, and we don’t share anything that could identify you. VectorBench may be supported by sponsors. A sponsor sees what every visitor sees: the SVGs, the leaderboard and totals such as how many votes were cast.</p>

      <h2>Backups</h2>
      <p>So the benchmark survives a mistake or an outage, Cloudflare keeps 30 days of the database’s history and we keep a copy from each night for a year. Something deleted from the site, including anything with a shorter time above, stays in those copies until they run out, and is only used again if we have to restore the site.</p>

      <h2>Having something removed</h2>
      <p><a href="${site.contact}">Email us</a> with the X or Discord name on the SVG or your partner credit, and we’ll remove the SVG or just the credit. To drop your voter ID, clear this site’s cookies. Wherever you live, you can ask what we hold about you and have it corrected or deleted; because votes are tied only to the random ID in your cookie, we’ll need that ID to find yours.</p>

      <h2>Children</h2>
      <p>VectorBench isn’t aimed at children under 13, and we don’t knowingly collect anything from them.</p>

      <h2>Changes</h2>
      <p>If what we store changes, this page changes first and the date at the top moves with it.</p>
    </main>`,

  terms: (site) => `
    <main class="prose" id="main">
      <h1>Terms</h1>
      <p class="page-lede">VectorBench is free to use, and voting needs no account. Using it means agreeing to what’s on this page.</p>
      <p class="hint">Last updated ${site.policiesUpdated}.</p>

      <h2>Voting</h2>
      <p>Vote for the SVG you think is better, once per pair, yourself. Don’t vote with scripts or other automation, don’t try to work out which model made which SVG before voting, and don’t organize votes for or against a model. We limit how fast anyone can vote, and we may leave out votes that look automated or coordinated.</p>

      <h2>SVGs you send</h2>
      <p>Most SVGs are made by VectorBench. Others come from members of <a href="/partners">the partnership program</a>, and a few from <a href="#posts">public posts</a>. When you send one, you’re telling us that it’s the unedited output of the model you named, in answer to its prompt, and that you’re free to share it.</p>
      <p>You keep whatever rights you have in it. You give VectorBench permission, free of charge and worldwide, to store it, show it, copy it and publish it as part of the benchmark and in material about the benchmark, with the credit you asked for. That permission lasts until you ask us to take the SVG out. Votes it has already received stay in the record.</p>
      <p>We check every SVG before it joins the Battle Room and may refuse or remove one for any reason, including that we can’t confirm where it came from.</p>

      <h2 id="posts">SVGs from public posts</h2>
      <p>A few SVGs first appeared in public posts on X. Each is shown with a link to its post and credit to the person who posted it. If one is yours and you’d like it taken out or credited differently, <a href="${site.contact}">email us</a>. To have more of yours shown, join <a href="/partners">the partnership program</a>.</p>

      <h2 id="open-data">The open dataset</h2>
      <p>VectorBench publishes the SVGs it made itself as a public dataset, for anyone to use. An SVG you send as a partner goes in it only if you tick “Add these to the open dataset” when you send it, and only once it has been accepted.</p>
      <p>Ticking the box means you agree to that SVG being released under <a href="https://creativecommons.org/publicdomain/zero/1.0/" rel="noopener">CC0 1.0</a>, which lets anyone use it for anything, and to it being listed there with the model you named and the credit you asked for. Ask us and we’ll leave it out of every later release. Copies of a release that’s already out can’t be recalled.</p>

      <h2 id="partners">The partnership program</h2>
      <p>Anyone can sign in with Google or Discord and <a href="/partners">send SVGs as a partner</a>. We decide whose SVGs go in, and may say no without giving a reason. The X or Discord name you ask to be credited must be your own, and we may ask you to confirm it from that account. A partner key is for the person it was issued to, so don’t pass yours on. We can switch a key off.</p>
      <p>When you send an SVG as a partner, you’re telling us that it was made by the model you sent it under, and by the rules on <a href="/partners#rules">the partners page</a>: at the model’s highest reasoning setting, with the first answer kept just as the model made it.</p>
      <p>You run the models with your own accounts. What that costs, and whether it’s allowed under the terms of the agent and the model provider, is between you and them. Leave secrets such as API keys out of anything you send.</p>

      <h2>What the results are</h2>
      <p>The ratings are a statistical estimate of which SVGs people preferred, <a href="/method">worked out as described on the method page</a>. They aren’t a measure of anything else about a model, and they aren’t advice. You’re welcome to quote the leaderboard and link to it, with credit to VectorBench.</p>
      <p>Model and company names belong to their owners. Listing a model doesn’t mean its maker endorses VectorBench or has anything to do with it.</p>

      <h2>Sponsors and paid work</h2>
      <p>VectorBench may be supported by sponsors, and a sponsor is named as one wherever it appears. Sponsorship has no effect on which SVGs are shown, how votes are counted or how models are rated.</p>
      <p>A sponsorship, a paid test before a release or a piece of paid analysis comes with its own written agreement, which says what is paid for. Credits from a lab and the free codename pilot follow <a href="/independence#who">the independence page</a>. None of them changes these terms for anyone else, or what <a href="/independence">the independence page</a> says money can’t buy.</p>

      <h2>Looking after the site</h2>
      <p>Don’t try to break the site, get around its limits, or collect its SVGs or votes in bulk through the API; <a href="/independence#open">the open data</a> is there for that. Don’t send anything unlawful, or anything built to harm the people who see it.</p>
      <p>If something here is yours and shouldn’t be, or is wrong, <a href="${site.contact}">email us</a> and we’ll look at it.</p>

      <h2>No guarantees</h2>
      <p>VectorBench is provided as it is. We don’t promise that it will always be available or that the results are free of error. As far as the law allows, we aren’t liable for losses that come from using the site or relying on what it shows.</p>

      <h2>Changes</h2>
      <p>If these terms change, this page changes and the date at the top moves with it. Carrying on using VectorBench after a change means accepting it.</p>
      <p>Questions go to <a href="${site.contact}">${site.contact.replace('mailto:', '')}</a>.</p>
    </main>`,

  // A finished comparison with X post cards, for showing people what the
  // arena looks like when drawings come from posts. Everything on it is a
  // sample until real post links are pasted in.
  preview: (site, sample) => `
    <main class="arena preview" id="main" data-state="revealed" data-outcome="left">
      <p class="preview-banner">This is a preview. The SVGs, models and posts on it are samples.</p>
      <header class="brief">
        <p class="brief-lead">Two models were asked for an SVG of</p>
        <h1 class="brief-prompt">${sample.prompt}</h1>
      </header>

      <div class="bench">${['left', 'right']
        .map(
          (side) => `
        <figure class="plate" data-side="${side}">
          <div class="plate-view"><img src="${sample[side].image}" alt="SVG ${side === 'left' ? 'A' : 'B'}" width="400" height="400"></div>
          ${side === 'left' ? verdict('Your pick') : ''}
        </figure>`,
        )
        .join('')}
${['left', 'right']
  .map(
    (side) => `
        <div class="foot" data-side="${side}">
          <div class="identity" data-side="${side}">
            <p class="identity-model">${sample[side].model}</p>
            <div class="identity-post"></div>
          </div>
        </div>`,
  )
  .join('')}
      </div>

      <p class="status">${sample.record}</p>

      <form class="try-post" id="try-post" novalidate>
        <h2>Try it with real posts</h2>
        <p class="hint">Paste a link to any public X post to see it as a card under an SVG. On a real card, reply, repost and like open X so you finish the action from your own account.</p>
        <div class="try-fields">
          <div class="field">
            <label for="try-left">Post under SVG A</label>
            <input id="try-left" name="left" type="text" inputmode="url" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="https://x.com/name/status/…">
          </div>
          <div class="field">
            <label for="try-right">Post under SVG B</label>
            <input id="try-right" name="right" type="text" inputmode="url" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="https://x.com/name/status/…">
          </div>
        </div>
        <p class="form-error" id="try-error" role="alert" hidden></p>
        <button class="cta" type="submit">Show these posts</button>
        <p class="hint" id="try-note" role="status"></p>
      </form>

      <script type="application/json" id="preview-posts">${JSON.stringify({ left: sample.left.post, right: sample.right.post }).replace(/</g, '\\u003c')}</script>
    </main>`,
};
