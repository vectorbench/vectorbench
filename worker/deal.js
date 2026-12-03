// Which pair of drawings a visitor sees next.
//
// It is drawn in two steps, each at random by weight, so nothing is
// predictable:
//
//   1. Which two models. Every pairing that still has a pair this visitor
//      hasn't judged starts out equally likely, however many prompts each
//      model has drawn. (Counting every prompt separately, as this once did,
//      made two models that had drawn everything meet twice as often as the
//      rest.) Then, first of all: a model with fewer votes than the busiest
//      one comes up more, by far while it is far behind, so every model's
//      interval on the leaderboard narrows at the same pace and a model that
//      joins late catches up (catchUp). After that: a pairing with few votes
//      between its models comes up a little more, so every head-to-head fills
//      in; the pairings and the models this visitor has just seen step back;
//      and once the ratings mean something, close contests come up slightly
//      more than lopsided ones.
//   2. Which prompt, among those both models have drawn: not one of the last
//      few this visitor saw, and prompts with few votes catch up.
//
// There is one pool: every live drawing of a prompt can meet every other
// model's drawing of it, whoever made it and however (ours, a partner's, one
// sent in). A model can have several live drawings of a prompt; once the
// pairing and the prompt are chosen, one pair of them is picked at random.
//
// Except where motion is deciding the vote: on a prompt where animated
// drawings have clearly been beating still ones (motionLed), an animated
// drawing only meets other animated ones and a still one other still ones,
// so a vote there turns on the drawing rather than on whether it moves.
//
// The vote counts are the ones the leaderboard is fitted from: the votes of
// the current round, or of the coming one while it waits for its votes
// (worker/round.js), since those are the ones it needs and the ones it will
// be fitted from.
//
// Pure functions: tested under Node.

import { SCALE } from './rating.js';

export const pairKey = (a, b) => (a < b ? `${a}|${b}` : `${b}|${a}`);

// How far back a visitor's recent pairs push a prompt away: the last one
// almost never repeats, one five pairs back is barely held back.
const PROMPT_ECHO = [0.02, 0.12, 0.3, 0.55, 0.8];
// The same for the two models as a pairing.
const PAIRING_ECHO = [0.03, 0.15, 0.35, 0.6, 0.8];
// And for a single model, by how many of the visitor's last three pairs it
// was in, so no model sits in deal after deal.
const MODEL_MEMORY = 3;
const MODEL_ECHO = [1, 0.75, 0.45, 0.2];
// A rating built on fewer votes than this is mostly noise, and leaning on it
// would keep dealing whichever two models happen to sit together.
const RATED_VOTES = 100;
// How much more a model behind on votes comes up: its weight is
// ((lead + CATCH_UP_EASE) / (votes + CATCH_UP_EASE)) ^ CATCH_UP_POWER, at most
// CATCH_UP, where lead is the most votes any model in the pool has. So
// a model with a third of the leader's votes or fewer comes up the full
// CATCH_UP times as much, one with half of them 13 to 16 times, one with 80%
// of them about 2.3 times, and one level with the leader as usual. A pairing takes the mean of its two models' weights, not the
// product, so two models that are both behind don't keep meeting each other
// (a product dealt one such pairing in one deal of eleven). In a simulation
// of the live arena this closed the gap between the most and fewest votes
// at least twice as fast as the pairing counts alone, and after 3,000 more
// votes left the widest interval on the leaderboard up to a sixth narrower.
const CATCH_UP = 16;
const CATCH_UP_POWER = 4;
const CATCH_UP_EASE = 50;

// How many decisive votes between an animated and a still drawing of a prompt
// it takes before motionLed can say motion is winning them, and how sure it
// has to be: the animated side's wins sit this many standard errors above an
// even split.
const MOTION_VOTES = 20;
const MOTION_Z = 2;

/**
 * Whether motion alone is winning a prompt's votes: `animatedWins` and
 * `stillWins` count the decisive votes (not ties) between an animated drawing
 * and a still one. Once it is, those two never meet again on that prompt, so
 * the count stops moving and the prompt stays matched.
 */
export function motionLed(animatedWins, stillWins) {
  const n = animatedWins + stillWins;
  return n >= MOTION_VOTES && (animatedWins - n / 2) / Math.sqrt(n / 4) >= MOTION_Z;
}

const promptEcho = (promptId, recent) => {
  const at = recent.findIndex((r) => r.promptId === promptId);
  return at !== -1 && at < PROMPT_ECHO.length ? PROMPT_ECHO[at] : 1;
};

/**
 * How much more each model in the pool should come up, so the ones behind
 * on votes catch up: model id -> weight, 1 for the leader, up to CATCH_UP.
 * `pool.modelVotes`: model id -> votes.
 */
export function catchUp(pool) {
  const votes = pool.modelVotes ?? new Map();
  const models = new Set();
  for (const byModel of pool.byPrompt.values()) for (const model of byModel.keys()) models.add(model);
  const lead = Math.max(0, ...[...models].map((m) => votes.get(m) ?? 0));
  return new Map(
    [...models].map((m) => [m, Math.min(CATCH_UP, ((lead + CATCH_UP_EASE) / ((votes.get(m) ?? 0) + CATCH_UP_EASE)) ** CATCH_UP_POWER)]),
  );
}

/**
 * The weight of dealing models `a` and `b` next. `prompts` are the prompts
 * this visitor can still be shown for them; `recent` is the visitor's last
 * pairs, newest first: { promptId, models }. `behind` is catchUp().
 */
export function weighPairing({ a, b, prompts }, pool, recent, behind = catchUp(pool)) {
  let weight = ((behind.get(a) ?? 1) + (behind.get(b) ?? 1)) / 2;
  const key = pairKey(a, b);
  weight /= Math.sqrt((pool.pairVotes.get(key) ?? 0) + 10);

  const at = recent.findIndex((r) => pairKey(r.models[0], r.models[1]) === key);
  if (at !== -1 && at < PAIRING_ECHO.length) weight *= PAIRING_ECHO[at];

  const lately = recent.slice(0, MODEL_MEMORY);
  for (const model of [a, b]) weight *= MODEL_ECHO[lately.filter((r) => r.models.includes(model)).length];

  const [ra, rb] = [pool.ratings.get(a), pool.ratings.get(b)];
  if (ra && rb && ra.votes >= RATED_VOTES && rb.votes >= RATED_VOTES) {
    weight *= 0.75 + 0.25 * Math.exp(-Math.abs(ra.rating - rb.rating) / (SCALE / 2));
  }

  // If the only prompts left for these two are ones just shown, wait.
  return weight * Math.max(...prompts.map((p) => promptEcho(p.promptId, recent)));
}

/** The weight of one prompt, once the two models are chosen. */
export function weighPrompt(promptId, pool, recent) {
  return promptEcho(promptId, recent) / Math.sqrt((pool.promptVotes.get(promptId) ?? 0) / 4 + 4);
}

const pickBy = (items, weightOf, random) => {
  const weights = items.map(weightOf);
  let roll = random() * weights.reduce((sum, w) => sum + w, 0);
  for (let i = 0; i < items.length; i++) {
    roll -= weights[i];
    if (roll <= 0) return items[i];
  }
  return items[items.length - 1];
};

/**
 * A pair this visitor hasn't voted on, sides shuffled, or null when none is left.
 * `pool.byPrompt`: prompt id -> Map(model id -> entry ids), every live
 * drawing there is. `seen`: pairKey of entry ids already voted on.
 * `pool.pairVotes`: pairKey of two models -> votes, `pool.modelVotes`:
 * model id -> votes, and `pool.promptVotes`: prompt id -> votes.
 * `pool.motionMatched`: prompt ids where animated and still drawings don't
 * meet, and `pool.animated`: the ids of the drawings that move.
 */
export function drawPair(pool, { seen, recent = [], random = Math.random }) {
  const animated = pool.animated ?? new Set();
  const pairings = new Map();
  for (const [promptId, byModel] of pool.byPrompt) {
    const models = [...byModel.keys()];
    const matched = pool.motionMatched?.has(promptId);
    for (let i = 0; i < models.length; i++) {
      for (let j = i + 1; j < models.length; j++) {
        const pairs = [];
        for (const x of byModel.get(models[i])) {
          for (const y of byModel.get(models[j])) {
            if (matched && animated.has(x) !== animated.has(y)) continue;
            if (!seen.has(pairKey(x, y))) pairs.push([x, y]);
          }
        }
        if (!pairs.length) continue;
        const key = pairKey(models[i], models[j]);
        if (!pairings.has(key)) pairings.set(key, { a: models[i], b: models[j], prompts: [] });
        pairings.get(key).prompts.push({ promptId, pairs });
      }
    }
  }
  if (!pairings.size) return null;

  const behind = catchUp(pool);
  const pairing = pickBy([...pairings.values()], (p) => weighPairing(p, pool, recent, behind), random);
  const chosen = pickBy(pairing.prompts, (p) => weighPrompt(p.promptId, pool, recent), random);
  const pair = chosen.pairs[Math.floor(random() * chosen.pairs.length)];
  return { promptId: chosen.promptId, pair: random() < 0.5 ? pair : [pair[1], pair[0]] };
}
