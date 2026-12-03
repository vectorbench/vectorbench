import assert from 'node:assert/strict';
import { test } from 'node:test';
import { catchUp, drawPair, motionLed, pairKey, weighPairing, weighPrompt } from '../worker/deal.js';

const MODELS = ['a', 'b', 'c', 'd', 'e'];
const PROMPTS = ['p1', 'p2', 'p3', 'p4', 'p5', 'p6'];

function makePool({ pairVotes = {}, modelVotes = {}, promptVotes = {}, ratings = {}, prompts = PROMPTS, has = () => true } = {}) {
  const byPrompt = new Map();
  for (const p of prompts) {
    const drawn = MODELS.filter((m) => has(p, m)).map((m) => [m, [`${p}-${m}`]]);
    if (drawn.length >= 2) byPrompt.set(p, new Map(drawn));
  }
  return {
    byPrompt,
    pairVotes: new Map(Object.entries(pairVotes)),
    modelVotes: new Map(Object.entries(modelVotes)),
    promptVotes: new Map(Object.entries(promptVotes)),
    ratings: new Map(Object.entries(ratings)),
  };
}

const modelOf = (id) => id.split('-')[1];
const pairingOf = (drawn) => drawn.pair.map(modelOf).sort().join();
const deal = (pool, options, n = 4000) => Array.from({ length: n }, () => drawPair(pool, { seen: new Set(), ...options }));
const share = (draws, test) => draws.filter(test).length / draws.length;

/** What one visitor is dealt, pair after pair, voting on each. */
function session(pool, deals) {
  const seen = new Set();
  const recent = [];
  const dealt = [];
  for (let i = 0; i < deals; i++) {
    const drawn = drawPair(pool, { seen, recent });
    if (!drawn) break;
    dealt.push(drawn);
    seen.add(pairKey(...drawn.pair));
    recent.unshift({ promptId: drawn.promptId, models: drawn.pair.map(modelOf) });
    recent.length = Math.min(recent.length, 6);
  }
  return dealt;
}

const sessions = (pool, visitors, deals) => Array.from({ length: visitors }, () => session(pool, deals));

test('never deals a pair the visitor voted on, and stops when none is left', () => {
  const pool = makePool();
  const seen = new Set();
  for (let i = 0; i < PROMPTS.length * 10; i++) {
    const drawn = drawPair(pool, { seen });
    assert.ok(drawn);
    const key = pairKey(...drawn.pair);
    assert.ok(!seen.has(key));
    assert.equal(drawn.pair[0].split('-')[0], drawn.promptId);
    assert.notEqual(modelOf(drawn.pair[0]), modelOf(drawn.pair[1]));
    seen.add(key);
  }
  assert.equal(drawPair(pool, { seen }), null);
});

test('two models that have drawn every prompt don’t meet more often than models that have drawn few', () => {
  // The live pool when a tester noticed "it's always Sol against Astra":
  // a and b drew all twenty prompts, c most, d a handful, and one prompt was
  // drawn by a and b alone.
  const prompts = Array.from({ length: 20 }, (_, i) => `p${i + 1}`);
  const drew = { a: 20, b: 20, c: 15, d: 6, e: 19 };
  const pool = makePool({ prompts, has: (p, m) => Number(p.slice(1)) <= drew[m] });
  assert.deepEqual([...pool.byPrompt.get('p20').keys()], ['a', 'b']);

  const firstDeals = sessions(pool, 1500, 10).flat();
  const counts = Map.groupBy(firstDeals, pairingOf);
  assert.equal(counts.size, 10);
  for (const [pairing, dealt] of counts) {
    const part = dealt.length / firstDeals.length;
    assert.ok(part > 0.08 && part < 0.12, `${pairing} is ${(part * 100).toFixed(1)}% of deals; an even spread is 10%`);
  }
  // And so each model is in about two deals in five.
  for (const model of MODELS) {
    const part = share(firstDeals, (d) => d.pair.map(modelOf).includes(model));
    assert.ok(part > 0.35 && part < 0.45, `${model} is in ${(part * 100).toFixed(1)}% of deals`);
  }
});

test('the same two models rarely meet twice running, or again within a few deals', () => {
  const runs = sessions(makePool(), 600, 20);
  let deals = 0;
  let straightBack = 0;
  let soonAfter = 0;
  for (const dealt of runs) {
    const pairings = dealt.map(pairingOf);
    pairings.forEach((pairing, i) => {
      deals += 1;
      if (pairings[i - 1] === pairing) straightBack += 1;
      if (pairings.slice(Math.max(0, i - 3), i).includes(pairing)) soonAfter += 1;
    });
  }
  // Dealt blind, a pairing would come straight back 10% of the time and
  // within three deals 27%.
  assert.ok(straightBack / deals < 0.015, `straight back ${((straightBack / deals) * 100).toFixed(1)}%`);
  assert.ok(soonAfter / deals < 0.08, `within three deals ${((soonAfter / deals) * 100).toFixed(1)}%`);
});

test('no model sits in deal after deal', () => {
  let longest = 0;
  for (const dealt of sessions(makePool(), 400, 30)) {
    for (const model of MODELS) {
      let run = 0;
      for (const drawn of dealt) {
        run = drawn.pair.map(modelOf).includes(model) ? run + 1 : 0;
        longest = Math.max(longest, run);
      }
    }
  }
  // Dealt blind, some model would show six or more times running in nearly
  // every one of these sessions.
  assert.ok(longest <= 6, `a model was in ${longest} deals running`);
});

test('the last prompt rarely comes straight back', () => {
  const draws = deal(makePool(), { recent: [{ promptId: 'p1', models: ['a', 'b'] }] });
  const repeats = share(draws, (d) => d.promptId === 'p1');
  assert.ok(repeats < 0.02, `repeated ${repeats}`);
});

test('the models just seen step back, the exact pair most', () => {
  const draws = deal(makePool(), { recent: [{ promptId: 'p1', models: ['a', 'b'] }] });
  const both = draws.filter((d) => pairingOf(d) === 'a,b').length;
  const neither = draws.filter((d) => !d.pair.map(modelOf).some((m) => m === 'a' || m === 'b')).length;
  // 1 pairing with both, 3 with neither: neither should be well over 3x as common.
  assert.ok(neither > both * 10, `both ${both}, neither ${neither}`);
});

test('head-to-heads with few votes come up more', () => {
  const pool = makePool({ pairVotes: { [pairKey('a', 'b')]: 200 } });
  const draws = deal(pool, {});
  const ab = draws.filter((d) => pairingOf(d) === 'a,b').length;
  const cd = draws.filter((d) => pairingOf(d) === 'c,d').length;
  assert.ok(cd > ab * 3, `ab ${ab}, cd ${cd}`);
});

const each = (votes, others = {}) => Object.fromEntries(MODELS.map((m) => [m, others[m] ?? votes]));
const inDeals = (draws, model) => share(draws, (d) => d.pair.map(modelOf).includes(model));

test('a model far behind on votes is in most deals until it catches up', () => {
  // Like GPT-6.2 Sol and Astra on the live board: a sixth of the votes the
  // others have, and intervals twice as wide.
  const behind = deal(makePool({ modelVotes: each(800, { a: 130 }) }), {});
  assert.ok(inDeals(behind, 'a') > 0.75, `a is in ${(inDeals(behind, 'a') * 100).toFixed(1)}% of deals`);
  for (const model of ['b', 'c', 'd', 'e']) assert.ok(inDeals(behind, model) < 0.35, `${model} is in ${(inDeals(behind, model) * 100).toFixed(1)}%`);

  // Nearly level, it comes up only a little more; level, like the rest.
  const close = deal(makePool({ modelVotes: each(800, { a: 720 }) }), {});
  assert.ok(inDeals(close, 'a') > 0.42 && inDeals(close, 'a') < 0.6, `a is in ${(inDeals(close, 'a') * 100).toFixed(1)}%`);
  const level = deal(makePool({ modelVotes: each(800) }), {});
  for (const model of MODELS) assert.ok(inDeals(level, model) > 0.35 && inDeals(level, model) < 0.45, `${model} is in ${(inDeals(level, model) * 100).toFixed(1)}%`);
});

test('two models behind catch up against the rest more than against each other', () => {
  const draws = deal(makePool({ modelVotes: each(800, { a: 0, b: 0 }) }), {});
  const ab = share(draws, (d) => pairingOf(d) === 'a,b');
  assert.ok(inDeals(draws, 'a') > 0.55 && inDeals(draws, 'b') > 0.55, `a ${inDeals(draws, 'a')}, b ${inDeals(draws, 'b')}`);
  assert.ok(ab < 0.3, `a met b in ${(ab * 100).toFixed(1)}% of deals`);
});

test('how far each model is behind is measured against the most votes any model in the pool has', () => {
  const pool = makePool({ modelVotes: each(800, { a: 400, b: 760, c: 0 }) });
  const behind = catchUp(pool);
  assert.equal(behind.get('d'), 1);
  assert.equal(behind.get('c'), 16);
  assert.ok(behind.get('a') > 12 && behind.get('a') < 16, `a ${behind.get('a')}`);
  assert.ok(behind.get('b') > 1.1 && behind.get('b') < 1.3, `b ${behind.get('b')}`);
  // A pool with no votes yet, or one whose models are level, deals evenly.
  assert.deepEqual([...catchUp(makePool()).values()], [1, 1, 1, 1, 1]);
  assert.deepEqual([...catchUp(makePool({ modelVotes: each(800) })).values()], [1, 1, 1, 1, 1]);
  // A model that no longer draws doesn't set the pace.
  assert.equal(catchUp(makePool({ modelVotes: each(800, { retired: 5000 }) })).get('a'), 1);
});

test('prompts with few votes catch up', () => {
  const pool = makePool({ promptVotes: { p1: 400 } });
  const draws = deal(pool, {});
  assert.ok(share(draws, (d) => d.promptId === 'p2') > share(draws, (d) => d.promptId === 'p1') * 2);
  assert.ok(weighPrompt('p2', pool, []) > weighPrompt('p1', pool, []));
});

test('close contests weigh a little more than lopsided ones, and only once the ratings are settled', () => {
  const prompts = [{ promptId: 'p1' }];
  const rated = (votes) =>
    makePool({ ratings: { a: { rating: 1100, votes }, b: { rating: 1090, votes }, c: { rating: 700, votes } } });
  const close = weighPairing({ a: 'a', b: 'b', prompts }, rated(300), []);
  const far = weighPairing({ a: 'a', b: 'c', prompts }, rated(300), []);
  // Enough to notice in the vote counts, not enough for a visitor to keep
  // meeting the same two models.
  assert.ok(close > far && close < far * 1.35, `close ${close}, far ${far}`);
  // On a few dozen votes a rating is noise: it changes nothing.
  assert.equal(weighPairing({ a: 'a', b: 'b', prompts }, rated(40), []), weighPairing({ a: 'a', b: 'c', prompts }, rated(40), []));
  // Unrated models are neither favored nor held back.
  assert.equal(weighPairing({ a: 'd', b: 'e', prompts }, rated(300), []), weighPairing({ a: 'd', b: 'e', prompts }, makePool(), []));
});

test('a pairing whose only prompt left was just shown waits its turn', () => {
  const recent = [{ promptId: 'p1', models: ['c', 'd'] }];
  const stale = weighPairing({ a: 'a', b: 'b', prompts: [{ promptId: 'p1' }] }, makePool(), recent);
  const fresh = weighPairing({ a: 'a', b: 'b', prompts: [{ promptId: 'p1' }, { promptId: 'p2' }] }, makePool(), recent);
  assert.ok(fresh > stale * 20);
});

test('sides are shuffled', () => {
  const pool = makePool();
  pool.byPrompt = new Map([['p1', new Map([['a', ['p1-a']], ['b', ['p1-b']]])]]);
  const lefts = deal(pool, {}, 2000).filter((d) => d.pair[0] === 'p1-a').length;
  assert.ok(lefts > 850 && lefts < 1150, `left ${lefts}`);
});

test('one pool: a model’s several drawings of a prompt all meet the other models’, and never each other', () => {
  const pool = makePool();
  // Model a has two live drawings of p1: ours and one a partner sent.
  pool.byPrompt = new Map([['p1', new Map([['a', ['p1-a', 'p1-a-partner']], ['b', ['p1-b']], ['c', ['p1-c']]])]]);
  const draws = deal(pool, {}, 3000);
  assert.ok(draws.every((d) => !('track' in d)));
  const ids = new Set(draws.flatMap((d) => d.pair));
  assert.deepEqual([...ids].sort(), ['p1-a', 'p1-a-partner', 'p1-b', 'p1-c']);
  assert.ok(draws.every((d) => !(d.pair[0].startsWith('p1-a') && d.pair[1].startsWith('p1-a'))), 'a model never meets itself');
  // Two drawings don't make a model come up more: it is one model in the pairings.
  const withA = share(draws, (d) => d.pair.some((id) => id.startsWith('p1-a')));
  assert.ok(withA > 0.6 && withA < 0.73, `a is in ${(withA * 100).toFixed(1)}%`);
  // Each pair of drawings is judged once; then the other drawing still can be.
  const seen = new Set([pairKey('p1-a', 'p1-b')]);
  const left = deal(pool, { seen }, 500).filter((d) => pairingOf(d) === 'a,b');
  assert.ok(left.length > 0 && left.every((d) => d.pair.includes('p1-a-partner')));
});

test('motionLed waits for enough votes and a clear lead for motion', () => {
  assert.equal(motionLed(94, 28), true); // balloon, 1 Dec 2026
  assert.equal(motionLed(61, 34), true); // lighthouse
  assert.equal(motionLed(21, 13), false); // octopus-tea: leaning, not clear
  assert.equal(motionLed(14, 2), false); // too few votes to say
  assert.equal(motionLed(4, 19), false); // still drawings winning is not motion winning
});

test('on a motion-matched prompt animated and still drawings never meet', () => {
  const pool = makePool({ prompts: ['p1', 'p2'] });
  pool.animated = new Set(['p1-a', 'p1-b', 'p2-a', 'p2-b']);
  pool.motionMatched = new Set(['p1']);
  const draws = deal(pool, {});
  const moves = (id) => pool.animated.has(id);
  const p1 = draws.filter((d) => d.promptId === 'p1');
  const p2 = draws.filter((d) => d.promptId === 'p2');
  assert.ok(p1.length > 0 && p2.length > 0);
  assert.ok(p1.every((d) => moves(d.pair[0]) === moves(d.pair[1])));
  // p2 isn't matched, so mixed pairs still come up there.
  assert.ok(p2.some((d) => moves(d.pair[0]) !== moves(d.pair[1])));
});
