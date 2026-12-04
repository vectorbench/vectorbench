// Made-up models, prompts and drawings for local development, so the arena
// and leaderboard have something to show (`npm run arena -- seed`). None of
// this is real model output and none of it ever goes to the live database:
// the model names are pulsars, not products.

import { mulberry32, winProbability } from '../worker/rating.js';

// `skill` is the rating the simulated voters converge on, and also how much
// care the drawing below is given.
export const models = [
  { id: 'vela-2', name: 'Vela 2', provider: 'Parallax Labs', skill: 1150 },
  { id: 'crab-pro', name: 'Crab Pro', provider: 'Northlight', skill: 1085 },
  { id: 'geminga', name: 'Geminga', provider: 'Parallax Labs', skill: 1020 },
  { id: 'lyra-mini', name: 'Lyra Mini', provider: 'Northlight', skill: 975 },
  { id: 'hulse-7b', name: 'Hulse 7B', provider: 'Taylor Open Models', skill: 915 },
  { id: 'magnetar-flash', name: 'Magnetar Flash', provider: 'Quasar', skill: 850 },
  // Recently added: too few votes to be ranked yet.
  { id: 'vela-2-mini', name: 'Vela 2 Mini', provider: 'Parallax Labs', skill: 1040, votes: 24 },
];

export const prompts = [
  { id: 'lighthouse', text: 'A lighthouse on a rocky headland at night' },
  { id: 'sailboat', text: 'A sailboat on a calm sea at sunset' },
  { id: 'cactus', text: 'A cactus in a terracotta pot' },
  { id: 'rocket', text: 'A rocket lifting off through clouds' },
  { id: 'mountain-lake', text: 'A mountain lake at dawn' },
  { id: 'balloon', text: 'A hot-air balloon drifting over hills' },
];

// Credits shown under community drawings: an X handle, a Discord name with a
// profile id, and a Discord name without one.
// The X credit also carries a made-up post, to exercise the post card. Its id
// is not a real post, so X's like and repost pages won't find it.
const credits = [
  {
    model: 'crab-pro', prompt: 'sailboat', platform: 'x', handle: 'bezier_bea',
    post: {
      id: '1990000000000000001', url: 'https://x.com/bezier_bea/status/1990000000000000001', handle: 'bezier_bea', author: 'Bea Bézier',
      text: 'Asked Crab Pro for a sailboat on a calm sea at sunset.\nOne shot, no edits. The reflection is what got me.', date: 'November 12, 2026',
    },
  },
  { model: 'geminga', prompt: 'cactus', platform: 'discord', handle: 'pathfinder.sol', userId: '123456789012345678' },
  { model: 'hulse-7b', prompt: 'rocket', platform: 'discord', handle: 'nodes_and_handles' },
];

const hash = (text) => [...text].reduce((h, c) => Math.imul(h ^ c.charCodeAt(0), 16777619) >>> 0, 2166136261);

/** Drawing tools for one model on one prompt: weaker models wobble more. */
function pen(model, prompt) {
  const rand = mulberry32(hash(`${model.id}/${prompt.id}`));
  const q = Math.min(1, Math.max(0, (model.skill - 820) / 340));
  const n = (v) => Math.round(v * 10) / 10;
  return {
    q,
    rand,
    detail: q > 0.68 ? 3 : q > 0.34 ? 2 : 1,
    hue: Math.round((rand() - 0.5) * 36),
    /** A coordinate, knocked off course by up to `slack` px at zero skill. */
    j: (v, slack = 18) => n(v + (rand() - 0.5) * 2 * slack * (1 - q)),
    n,
  };
}

const frame = (body) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 400">${body}</svg>`;
const hsl = (h, s, l, a = 1) => (a === 1 ? `hsl(${h} ${s}% ${l}%)` : `hsl(${h} ${s}% ${l}% / ${a})`);
const sky = (id, top, bottom) =>
  `<defs><linearGradient id="${id}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${top}"/><stop offset="1" stop-color="${bottom}"/></linearGradient></defs>`;

const draw = {
  lighthouse({ detail, hue, j, rand, n }) {
    const h = 225 + hue;
    let s = detail > 1 ? sky('s', hsl(h, 55, 9), hsl(h, 50, 24)) : '';
    s += `<rect width="400" height="400" fill="${detail > 1 ? 'url(#s)' : hsl(h, 50, 16)}"/>`;
    for (let i = 0; i < detail * 9; i++) s += `<circle cx="${n(rand() * 400)}" cy="${n(rand() * 230)}" r="${n(0.6 + rand() * 1.2)}" fill="#fff" opacity="${n(0.5 + rand() * 0.5)}"/>`;
    if (detail > 1) s += `<circle cx="${j(312)}" cy="${j(74)}" r="26" fill="${hsl(50, 80, 90)}"/>`;
    if (detail > 2) s += `<circle cx="302" cy="66" r="24" fill="${hsl(h, 55, 11)}"/>`;
    if (detail > 1) s += `<path d="M${j(196)} ${j(118)} L20 ${j(70)} L20 ${j(150)}Z" fill="${hsl(52, 95, 80, 0.3)}"/><path d="M${j(204)} ${j(118)} L400 ${j(92)} L400 ${j(150)}Z" fill="${hsl(52, 95, 80, 0.18)}"/>`;
    s += `<rect y="${j(318)}" width="400" height="90" fill="${hsl(h - 10, 55, 22)}"/>`;
    if (detail > 2) for (let y = 336; y < 400; y += 18) s += `<path d="M0 ${y} q25 -7 50 0 t50 0 t50 0 t50 0 t50 0 t50 0 t50 0 t50 0" fill="none" stroke="${hsl(h - 10, 60, 42)}" stroke-width="1.5"/>`;
    s += `<path d="M${j(96)} 330 Q${j(150)} ${j(268)} ${j(206)} ${j(280)} T${j(318)} 330Z" fill="${hsl(h + 10, 14, 26)}"/>`;
    s += `<path d="M${j(172)} ${j(292)} L${j(184)} ${j(136)} L${j(216)} ${j(136)} L${j(228)} ${j(292)}Z" fill="#f4f1ea"/>`;
    for (let i = 0; i < detail; i++) {
      const y = 160 + i * (110 / detail);
      s += `<path d="M${j(182 - i * 3)} ${j(y)} h${36 + i * 6} l1.6 ${n(110 / detail / 2)} h-${39 + i * 6}Z" fill="${hsl(4 + hue, 72, 48)}"/>`;
    }
    s += `<rect x="${j(180)}" y="${j(106)}" width="40" height="30" fill="${hsl(52, 95, 74)}" stroke="#22262e" stroke-width="3"/>`;
    s += `<path d="M${j(174)} ${j(106)} L${j(200)} ${j(84)} L${j(226)} ${j(106)}Z" fill="#22262e"/>`;
    if (detail > 2) s += `<rect x="193" y="258" width="14" height="34" rx="7" fill="#22262e"/><rect x="170" y="134" width="60" height="5" fill="#22262e"/>`;
    return frame(s);
  },

  sailboat({ detail, hue, j, rand, n }) {
    const h = 22 + hue;
    let s = detail > 1 ? sky('s', hsl(h + 220, 45, 38), hsl(h, 90, 68)) : '';
    s += `<rect width="400" height="400" fill="${detail > 1 ? 'url(#s)' : hsl(h, 85, 70)}"/>`;
    s += `<circle cx="${j(270)}" cy="${j(236)}" r="${detail > 1 ? 44 : 36}" fill="${hsl(42, 100, 72)}"/>`;
    s += `<rect y="${j(250, 8)}" width="400" height="160" fill="${hsl(205 + hue, 55, 30)}"/>`;
    if (detail > 1) for (let i = 0; i < detail * 3; i++) s += `<rect x="${n(250 - i * 5 + rand() * 12)}" y="${262 + i * 14}" width="${n(40 + i * 10)}" height="3" rx="1.5" fill="${hsl(42, 100, 72, 0.55)}"/>`;
    s += `<path d="M${j(96)} ${j(268)} H${j(254)} L${j(232)} ${j(300)} H${j(118)}Z" fill="${hsl(8 + hue, 60, 34)}"/>`;
    if (detail > 2) s += `<path d="M100 274 H250" stroke="#f4f1ea" stroke-width="3"/>`;
    s += `<rect x="${j(170)}" y="${j(92)}" width="5" height="178" fill="#2b2118"/>`;
    s += `<path d="M${j(180)} ${j(100)} L${j(180)} ${j(256)} L${j(262)} ${j(256)}Z" fill="#fbf6ea"/>`;
    s += `<path d="M${j(165)} ${j(120)} L${j(165)} ${j(256)} L${j(104)} ${j(256)}Z" fill="${hsl(42, 60, 86)}"/>`;
    if (detail > 2) {
      s += `<path d="M172 92 l26 8 l-26 8Z" fill="${hsl(4, 80, 52)}"/>`;
      for (const [x, y] of [[70, 96], [104, 78], [330, 118]]) s += `<path d="M${x} ${y} q8 -9 16 0 q8 -9 16 0" fill="none" stroke="#2b2118" stroke-width="2"/>`;
    }
    return frame(s);
  },

  cactus({ detail, hue, j, rand, n }) {
    const g = 135 + hue;
    let s = `<rect width="400" height="400" fill="${hsl(40 + hue, 55, 90)}"/>`;
    if (detail > 1) s += `<ellipse cx="${j(204)}" cy="356" rx="104" ry="14" fill="${hsl(30, 25, 70, 0.6)}"/>`;
    if (detail > 1) {
      s += `<path d="M${j(160)} ${j(214)} H${j(118)} V${j(150)}" fill="none" stroke="${hsl(g, 42, 36)}" stroke-width="30" stroke-linecap="round" stroke-linejoin="round"/>`;
      s += `<path d="M${j(240)} ${j(190)} H${j(284)} V${j(128)}" fill="none" stroke="${hsl(g, 42, 36)}" stroke-width="30" stroke-linecap="round" stroke-linejoin="round"/>`;
    }
    s += `<rect x="${j(164)}" y="${j(74)}" width="72" height="210" rx="36" fill="${hsl(g, 45, 40)}"/>`;
    if (detail > 2) {
      for (const x of [182, 200, 218]) s += `<path d="M${x} 86 V270" stroke="${hsl(g, 45, 30)}" stroke-width="2"/>`;
      for (let i = 0; i < 16; i++) {
        const x = 170 + rand() * 60;
        const y = 92 + rand() * 170;
        s += `<path d="M${n(x)} ${n(y)} l5 -5 M${n(x)} ${n(y)} l-5 -5" stroke="#fbf6ea" stroke-width="1.4" stroke-linecap="round"/>`;
      }
      s += `<circle cx="200" cy="72" r="13" fill="${hsl(335, 80, 66)}"/><circle cx="200" cy="72" r="5" fill="${hsl(48, 95, 62)}"/>`;
    }
    s += `<path d="M${j(136)} ${j(272)} H${j(264)} L${j(248)} ${j(352)} H${j(152)}Z" fill="${hsl(16 + hue / 2, 58, 50)}"/>`;
    s += `<rect x="${j(128)}" y="${j(258)}" width="144" height="24" rx="${detail > 1 ? 5 : 0}" fill="${hsl(16 + hue / 2, 60, 43)}"/>`;
    return frame(s);
  },

  rocket({ detail, hue, j, rand, n }) {
    const h = 205 + hue;
    let s = detail > 1 ? sky('s', hsl(h + 15, 60, 30), hsl(h, 70, 72)) : '';
    s += `<rect width="400" height="400" fill="${detail > 1 ? 'url(#s)' : hsl(h, 65, 62)}"/>`;
    const cloud = (x, y, r, a) =>
      `<g fill="#fff" opacity="${a}"><circle cx="${n(x)}" cy="${n(y)}" r="${n(r)}"/><circle cx="${n(x + r)}" cy="${n(y + 6)}" r="${n(r * 0.8)}"/><circle cx="${n(x - r)}" cy="${n(y + 8)}" r="${n(r * 0.7)}"/></g>`;
    for (let i = 0; i < detail + 1; i++) s += cloud(40 + rand() * 320, 60 + rand() * 150, 18 + rand() * 12, 0.7);
    s += `<path d="M${j(180)} ${j(262)} Q${j(200)} ${j(360)} ${j(220)} ${j(262)}Z" fill="${hsl(28, 100, 58)}"/>`;
    if (detail > 1) s += `<path d="M${j(189)} 262 Q200 320 ${j(211)} 262Z" fill="${hsl(50, 100, 70)}"/>`;
    s += `<path d="M${j(172)} ${j(214)} L${j(142)} ${j(270)} L${j(176)} ${j(258)}Z M${j(228)} ${j(214)} L${j(258)} ${j(270)} L${j(224)} ${j(258)}Z" fill="${hsl(4 + hue, 75, 50)}"/>`;
    s += `<path d="M${j(200)} ${j(64)} C${j(246)} ${j(120)} ${j(238)} ${j(210)} ${j(226)} ${j(264)} H${j(174)} C${j(162)} ${j(210)} ${j(154)} ${j(120)} ${j(200)} ${j(64)}Z" fill="#f4f6fb"/>`;
    if (detail > 1) s += `<path d="M200 64 C218 86 226 104 229 122 H171 C174 104 182 86 200 64Z" fill="${hsl(4 + hue, 75, 50)}"/>`;
    s += `<circle cx="${j(200)}" cy="${j(162)}" r="18" fill="${hsl(h, 70, 55)}" stroke="#2a3140" stroke-width="5"/>`;
    if (detail > 2) s += `<path d="M178 230 H222" stroke="#c7cfdd" stroke-width="4"/><circle cx="194" cy="156" r="5" fill="#fff" opacity="0.7"/>`;
    for (let i = 0; i < detail * 3; i++) s += cloud(110 + rand() * 180, 350 + rand() * 34, 22 + rand() * 16, 0.95);
    return frame(s);
  },

  'mountain-lake'({ detail, hue, j, rand, n }) {
    const h = 265 + hue;
    let s = detail > 1 ? sky('s', hsl(h, 45, 62), hsl(24, 95, 80)) : '';
    s += `<rect width="400" height="400" fill="${detail > 1 ? 'url(#s)' : hsl(24, 85, 80)}"/>`;
    s += `<circle cx="${j(206)}" cy="${j(214)}" r="34" fill="${hsl(44, 100, 78)}"/>`;
    s += `<path d="M-10 250 L${j(70)} ${j(120)} L${j(132)} ${j(196)} L${j(196)} ${j(92)} L${j(280)} ${j(206)} L${j(332)} ${j(142)} L410 250Z" fill="${hsl(h - 30, 26, 38)}"/>`;
    if (detail > 1) s += `<path d="M${j(196, 6)} ${j(92, 6)} l-26 42 l14 -8 l12 14 l10 -14 l18 14Z" fill="#fbfaff"/><path d="M${j(70, 6)} ${j(120, 6)} l-16 30 l12 -6 l10 10 l14 -10Z" fill="#fbfaff"/>`;
    s += `<rect y="${j(248, 6)}" width="400" height="160" fill="${hsl(h - 50, 45, 42)}"/>`;
    if (detail > 2) {
      s += `<path d="M-10 250 L70 330 L132 284 L196 356 L280 278 L332 316 L410 250Z" fill="${hsl(h - 30, 30, 34, 0.5)}"/>`;
      for (let i = 0; i < 5; i++) s += `<rect x="${n(176 + rand() * 26)}" y="${262 + i * 20}" width="${n(30 + i * 8)}" height="2.6" rx="1.3" fill="${hsl(44, 100, 82, 0.7)}"/>`;
    }
    for (let i = 0; i < detail * 3; i++) {
      const x = i % 2 ? 20 + rand() * 90 : 300 + rand() * 80;
      const y = 250 + rand() * 6;
      s += `<path d="M${n(x)} ${n(y - 44)} l14 44 h-28Z" fill="${hsl(150 + hue, 35, 20)}"/>`;
    }
    return frame(s);
  },

  balloon({ detail, hue, j, rand, n }) {
    const h = 198 + hue;
    let s = detail > 1 ? sky('s', hsl(h, 70, 62), hsl(h - 20, 80, 90)) : '';
    s += `<rect width="400" height="400" fill="${detail > 1 ? 'url(#s)' : hsl(h, 70, 78)}"/>`;
    if (detail > 1) for (let i = 0; i < detail; i++) {
      const x = 40 + rand() * 300;
      const y = 50 + rand() * 120;
      s += `<g fill="#fff" opacity="0.85"><ellipse cx="${n(x)}" cy="${n(y)}" rx="34" ry="13"/><ellipse cx="${n(x + 18)}" cy="${n(y - 9)}" rx="20" ry="12"/></g>`;
    }
    s += `<path d="M0 ${j(330)} Q${j(100)} ${j(270)} ${j(210)} ${j(322)} T400 ${j(304)} V400 H0Z" fill="${hsl(110 + hue, 42, 46)}"/>`;
    if (detail > 1) s += `<path d="M0 ${j(366)} Q${j(140)} ${j(318)} ${j(260)} ${j(360)} T400 ${j(346)} V400 H0Z" fill="${hsl(120 + hue, 45, 36)}"/>`;
    const cx = j(200);
    const cy = j(150);
    s += `<path d="M${cx - 9} ${j(244)} L${cx - 62} ${cy + 26} M${cx + 9} ${j(244)} L${cx + 62} ${cy + 26}" stroke="#4a3626" stroke-width="2"/>`;
    s += `<path d="M${cx} ${cy - 78} C${cx + 96} ${cy - 78} ${cx + 96} ${cy + 40} ${cx + 16} ${cy + 86} H${cx - 16} C${cx - 96} ${cy + 40} ${cx - 96} ${cy - 78} ${cx} ${cy - 78}Z" fill="${hsl(8 + hue, 80, 56)}"/>`;
    if (detail > 1) s += `<path d="M${cx} ${cy - 78} C${cx + 40} ${cy - 60} ${cx + 40} ${cy + 40} ${cx + 8} ${cy + 86} H${cx - 8} C${cx - 40} ${cy + 40} ${cx - 40} ${cy - 60} ${cx} ${cy - 78}Z" fill="${hsl(44, 95, 62)}"/>`;
    if (detail > 2) s += `<path d="M${cx} ${cy - 78} V${cy + 86}" stroke="${hsl(8 + hue, 80, 46)}" stroke-width="10"/>`;
    s += `<rect x="${j(184)}" y="${j(244)}" width="32" height="24" rx="${detail > 1 ? 4 : 0}" fill="${hsl(28, 45, 38)}"/>`;
    if (detail > 2) s += `<path d="M184 252 h32 M184 260 h32" stroke="${hsl(28, 45, 28)}" stroke-width="2"/>`;
    return frame(s);
  },
};

/** One drawing per model per prompt. */
export function entries() {
  const list = [];
  for (const prompt of prompts) {
    for (const model of models) {
      const by = credits.find((c) => c.model === model.id && c.prompt === prompt.id);
      list.push({
        prompt: prompt.id,
        model: model.id,
        svg: draw[prompt.id](pen(model, prompt)),
        source: by ? 'community' : 'house',
        credit: by ? { platform: by.platform, handle: by.handle, userId: by.userId ?? null } : null,
        post: by?.post ?? null,
      });
    }
  }
  return list;
}

/** Drawings waiting for review, to exercise `pending`, `approve` and `reject`. */
export function pending() {
  const wobbly = { ...models[4], id: 'pending-a', skill: 1000 };
  return [
    { prompt: 'lighthouse', model: 'lyra-mini', modelClaim: null, svg: draw.lighthouse(pen(wobbly, prompts[0])), credit: { platform: 'x', handle: 'kernel_kai', userId: null } },
    { prompt: 'balloon', model: null, modelClaim: 'Pulsar-XL (preview)', svg: draw.balloon(pen({ ...wobbly, id: 'pending-b' }, prompts[5])), credit: null },
  ];
}

/**
 * Votes as a crowd would cast them if each model's true strength were its
 * `skill`. `total` votes are spread across the established models; a model
 * with a `votes` cap only plays that many.
 */
export function simulateVotes(liveEntries, total = 2600, seed = 20261115) {
  const rand = mulberry32(seed);
  const pickFrom = (list) => list[Math.floor(rand() * list.length)];
  const played = new Map(models.map((m) => [m.id, 0]));
  const votes = [];
  while (votes.length < total) {
    const prompt = pickFrom(prompts);
    const open = models.filter((m) => m.votes === undefined || played.get(m.id) < m.votes);
    const a = pickFrom(open);
    const b = pickFrom(open.filter((m) => m !== a));
    const roll = rand();
    let outcome;
    if (roll < 0.07) outcome = 'tie';
    else if (roll < 0.11) outcome = 'both_bad';
    else outcome = rand() < winProbability(a.skill, b.skill) ? 'left' : 'right';
    const entry = (m) => liveEntries.find((e) => e.prompt === prompt.id && e.model === m.id).id;
    const [left, right, flipped] = rand() < 0.5 ? [a, b, false] : [b, a, true];
    if (flipped && outcome === 'left') outcome = 'right';
    else if (flipped && outcome === 'right') outcome = 'left';
    played.set(a.id, played.get(a.id) + 1);
    played.set(b.id, played.get(b.id) + 1);
    votes.push({
      prompt: prompt.id,
      leftEntry: entry(left),
      rightEntry: entry(right),
      leftModel: left.id,
      rightModel: right.id,
      outcome,
      thinkMs: Math.round(2500 + rand() * 9000),
    });
  }
  return votes;
}

/**
 * Judgments by criterion for some of those votes: about one vote in three
 * comes with a few. Each made-up model is a little better or worse than its
 * rating at each criterion, so the leaderboard's criteria chart has a shape.
 * `criteria` is bench.config.mjs's list; motion is left out, since none of
 * these drawings move. Answers with { vote: index into `votes`, criterion, outcome }.
 */
export function simulateCriteria(votes, criteria, seed = 20261205) {
  const rand = mulberry32(seed);
  const asked = criteria.filter((c) => !c.when);
  const skill = new Map(models.map((m) => [m.id, m.skill]));
  const lean = (model, criterion) => ((hash(`${model}/${criterion}`) % 1000) / 1000 - 0.5) * 220;
  const judged = [];
  votes.forEach((vote, index) => {
    if (rand() > 0.34) return;
    for (const c of asked) {
      if (rand() > 0.55) continue;
      const left = skill.get(vote.leftModel) + lean(vote.leftModel, c.id);
      const right = skill.get(vote.rightModel) + lean(vote.rightModel, c.id);
      const outcome = rand() < 0.12 ? 'tie' : rand() < winProbability(left, right) ? 'left' : 'right';
      judged.push({ vote: index, criterion: c.id, outcome });
    }
  });
  return judged;
}
