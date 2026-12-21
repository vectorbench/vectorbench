// /labs, the page the lab emails link to, and the codename pilot it offers:
// the same terms, word for word, on /labs and /independence#pilot, live
// figures rather than numbers that go stale, and paid private tests still
// described as not on offer.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { codenameTerms } from '../scripts/content.mjs';
import { bodies } from '../scripts/pages.mjs';
import config from '../site.config.mjs';

const labs = bodies.labs(config);
const independence = bodies.independence(config);

test('/labs is a page in the sitemap and the footer', () => {
  const page = config.pages.find((p) => p.route === '/labs');
  assert.ok(page && page.sitemap && !page.noindex && page.description);
  assert.ok(config.footer.some((link) => link.href === '/labs'));
});

test('the codename pilot’s terms read the same on /labs and /independence', () => {
  assert.ok(codenameTerms.length >= 5);
  for (const term of codenameTerms) {
    assert.ok(labs.includes(`<li>${term}</li>`), term);
    assert.ok(independence.includes(`<li>${term}</li>`), term);
  }
  assert.match(independence, /id="pilot"/);
  assert.match(labs, /id="pilot"/);
});

test('/labs fills its figures live, links the rule and names no person', () => {
  for (const figure of ['votes', 'weekVotes', 'weekVoters', 'weekViews']) assert.ok(labs.includes(`data-audience="${figure}"`), figure);
  assert.ok(labs.includes('href="/independence"'));
  assert.ok(labs.includes(`href="${config.contact}"`));
  // Figures come from /api/audience; nothing like "9,717 votes" is written in.
  assert.doesNotMatch(labs, /\d,\d{3}/);
  // The only address on it is the public contact.
  assert.deepEqual([...labs.matchAll(/[\w.+-]+@[\w-]+\.[\w.]+/g)].map((m) => m[0]), [config.contact.replace('mailto:', ''), config.contact.replace('mailto:', '')]);
});

test('/independence links /labs and still keeps paid private tests off offer', () => {
  assert.ok(independence.includes('href="/labs"'));
  assert.match(independence, /id="tests">Paid tests before a release/);
  assert.match(independence, /This isn’t on offer\./);
});
