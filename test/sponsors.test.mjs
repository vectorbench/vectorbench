// Sponsors: named only inside their dates and always labelled, the founding
// places left on /sponsors, who has paid on /independence, and the audience
// figures (GET /api/audience), which are totals and nothing else.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openLocalD1 } from '../scripts/local-d1.mjs';
import { bodies } from '../scripts/pages.mjs';
import { activeSponsors, foundingLeft, paidSponsors } from '../scripts/sponsors.mjs';
import config from '../site.config.mjs';

const acme = { name: 'Acme <Cloud>', href: 'https://acme.example/?a=1&b=2', from: '2027-01-10', until: '2027-04-09', founding: true };
const bolt = { name: 'Bolt', href: 'https://bolt.example', from: '2027-02-01', until: '2027-02-28' };
const on = (today, sponsors = [acme, bolt]) => ({ ...config, today, sponsors });
const DAY = /^\d{4}-\d\d-\d\d$/;

test('the site as configured names no sponsor it doesn’t have', () => {
  for (const sponsor of config.sponsors) {
    assert.ok(sponsor.name && DAY.test(sponsor.from) && DAY.test(sponsor.until), 'a sponsor needs a name and both dates');
    assert.ok(sponsor.from <= sponsor.until);
  }
  if (!config.sponsors.length) {
    assert.ok(!bodies.leaderboard(config).includes('sponsor-line'));
    assert.ok(bodies.sponsors(config).includes('<p>None yet.</p>'));
  }
});

test('a sponsor is shown from its first day to its last, both included', () => {
  const names = (today) => activeSponsors(on(today)).map((sponsor) => sponsor.name);
  assert.deepEqual(names('2027-01-09'), []);
  assert.deepEqual(names('2027-01-10'), [acme.name]);
  assert.deepEqual(names('2027-02-14'), [acme.name, bolt.name]);
  assert.deepEqual(names('2027-04-09'), [acme.name]);
  assert.deepEqual(names('2027-04-10'), []);
  // An entry without both dates is never shown.
  assert.deepEqual(activeSponsors(on('2027-02-14', [{ name: 'No dates' }])), []);
});

test('under the leaderboard a sponsor is labelled, linked as sponsored, and gone outside its dates', () => {
  const before = bodies.leaderboard(on('2027-01-09'));
  assert.ok(!before.includes('sponsor-line') && !before.includes('Acme'));

  const one = bodies.leaderboard(on('2027-01-10'));
  assert.ok(one.includes('<p class="sponsor-line"><span class="sponsor-label">Sponsor</span>'), 'labelled');
  assert.ok(one.includes('<a href="https://acme.example/?a=1&amp;b=2" rel="sponsored noopener">Acme &lt;Cloud&gt;</a>'), 'escaped, and marked as paid for');
  assert.ok(one.includes('data-from="2027-01-10" data-until="2027-04-09"'), 'its dates, for the page to take it down on the day');
  assert.ok(!one.includes('Bolt'));

  const two = bodies.leaderboard(on('2027-02-14'));
  assert.ok(two.includes('<span class="sponsor-label">Sponsors</span>'));
  assert.ok(two.indexOf('Acme') > 0 && two.indexOf('Bolt') > two.indexOf('Acme'), 'in the order listed');

  const after = bodies.leaderboard(on('2027-04-10'));
  assert.ok(!after.includes('sponsor-line') && !after.includes('Acme') && !after.includes('Bolt'));
});

test('the sponsors page says the offer, how many founding places are left, and who sponsors now', () => {
  const offer = config.sponsorOffer;
  const page = (today, sponsors) => bodies.sponsors(on(today, sponsors));
  const total = `$${(offer.monthly * offer.months).toLocaleString('en-US')} for the term`;

  const open = page('2026-12-01', []);
  assert.ok(open.includes(`$${offer.monthly} a month`) && open.includes(total), 'the price and the term');
  assert.ok(open.includes('All three are open.'));
  assert.ok(open.includes('can’t be a sponsor'));
  assert.ok(open.includes('href="/independence"'));
  for (const figure of ['votes', 'weekVotes', 'weekVoters', 'weekViews']) assert.ok(open.includes(`data-audience="${figure}"`), figure);

  // A founding place is taken as soon as its sponsor is listed, before it
  // starts; the name waits for its first day.
  const sold = page('2026-12-20', [acme, bolt]);
  assert.equal(foundingLeft(on('2026-12-20')), offer.slots - 1);
  assert.ok(sold.includes('Two of the three are still open.'));
  assert.ok(!sold.includes('Acme'));
  assert.ok(sold.includes('<p>None yet.</p>'));

  const live = page('2027-01-10', [acme, bolt]);
  assert.ok(live.includes('rel="sponsored noopener">Acme &lt;Cloud&gt;</a></span></li>'));
  assert.ok(!live.includes('<p>None yet.</p>'));

  const full = page('2027-01-10', [acme, { ...acme, name: 'B' }, { ...acme, name: 'C' }, { ...acme, name: 'D' }]);
  assert.ok(full.includes('All of them are taken.'));
});

test('the independence page goes on naming a sponsor after its term, with everyone else who paid', () => {
  assert.deepEqual(paidSponsors(on('2027-01-09')), []);
  assert.deepEqual(
    paidSponsors(on('2027-03-01')).map((paid) => paid.what),
    ['Sponsor since January 2027.', 'Sponsor from February 2027 to February 2027.'],
  );

  assert.ok(bodies.independence(on('2027-01-09', [acme])).includes('Nobody yet.'));
  const later = bodies.independence({ ...on('2027-06-01', [acme]), paid: [{ name: 'A lab', what: 'API credits for its models, March 2027.' }] });
  assert.ok(!later.includes('Nobody yet.'));
  assert.ok(later.includes('Acme &lt;Cloud&gt;</a>: Sponsor from January 2027 to April 2027.'));
  assert.ok(later.includes('A lab: API credits for its models, March 2027.'));
});

test('the audience figures are totals, and say nothing about a voter', async () => {
  const { default: worker } = await import('../worker/index.js?sponsors=1');
  const DB = openLocalD1();
  const daysAgo = (n) => new Date(Date.now() - n * 86_400_000).toISOString();
  const insert = DB.sqlite.prepare(
    `INSERT INTO votes (matchup_id, prompt_id, left_entry, right_entry, left_model, right_model, outcome, voter_id, ip_hash, think_ms, counted, created_at)
     VALUES (?, 'fox', 'a', 'b', 'alpha', 'bravo', 'left', ?, 'hash', 4000, ?, ?)`,
  );
  insert.run('m1', 'ada', 1, daysAgo(1));
  insert.run('m2', 'ada', 1, daysAgo(2));
  insert.run('m3', 'grace', 1, daysAgo(3));
  insert.run('m4', 'grace', 1, daysAgo(20));
  insert.run('m5', 'a-script', 0, daysAgo(1)); // voided: not an audience
  const views = DB.sqlite.prepare(`INSERT INTO page_views (day, path, referrer, views) VALUES (?, ?, ?, ?)`);
  views.run(daysAgo(1).slice(0, 10), '/', '', 40);
  views.run(daysAgo(2).slice(0, 10), '/arena', 'x.com', 2);
  views.run(daysAgo(30).slice(0, 10), '/', '', 900);

  const env = { DB, ASSETS: { fetch: async () => new Response('a page') } };
  const response = await worker.fetch(new Request('https://vectorbench.ai/api/audience'), env, { waitUntil: () => {} });
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.deepEqual(Object.keys(data).sort(), ['at', 'votes', 'week']);
  assert.deepEqual(data.week, { votes: 3, voters: 2, views: 42 });
  assert.equal(data.votes, 4);
  const text = JSON.stringify(data);
  for (const secret of ['ada', 'grace', 'hash']) assert.ok(!text.includes(secret), secret);
});
