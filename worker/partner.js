// Partners (/partners): the key a partner's script sends with, what they say
// about a set of drawings, and the email about a decision on their application.
//
// Pure functions, no database: the same file runs under `node --test`.

import { prompts } from '../bench.config.mjs';

const hex = (bytes) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');

/** A new partner key: `vbp_` and 160 random bits. Shown once; only its hash is kept. */
export const newPartnerKey = () => `vbp_${hex(crypto.getRandomValues(new Uint8Array(20)))}`;

/** The key from an `Authorization: Bearer` header, or null if there isn't one that could be ours. */
export function readPartnerKey(header) {
  const match = /^Bearer\s+(vbp_[0-9a-f]{40})\s*$/i.exec(String(header ?? ''));
  return match ? match[1].toLowerCase() : null;
}

export async function hashPartnerKey(key) {
  return hex(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`vb-partner:${key}`))));
}

export class SetupError extends Error {
  constructor(field, message) {
    super(message);
    this.field = field;
  }
}

// A few lines of someone's own words: line breaks and tabs are fine, other
// control characters and the bidirectional overrides are not.
const UNPRINTABLE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/;

function text(value, field, { max, required, label }) {
  const value_ = typeof value === 'string' ? value.replace(/\r\n?/g, '\n').trim() : value == null ? '' : null;
  if (value_ === null) throw new SetupError(field, `${label} has to be text.`);
  if (UNPRINTABLE.test(value_)) throw new SetupError(field, `${label} has characters in it we can’t keep. Use plain text.`);
  if (required && !value_) throw new SetupError(field, `Fill in ${label.toLowerCase()}.`);
  if (value_.length > max) throw new SetupError(field, `Keep ${label.toLowerCase()} to ${max.toLocaleString('en-US')} characters.`);
  return value_;
}

/** What a set of drawings says about itself, besides its model. */
export const SET_FIELDS = [
  { field: 'effort', label: 'The reasoning setting', max: 30, required: false },
  { field: 'madeWith', label: 'What it was made with', max: 200, required: false },
  { field: 'notes', label: 'The notes', max: 2000, required: false },
];

/**
 * Checks what a partner said about a set of drawings: the model and, if
 * they like, its reasoning setting (the form doesn't ask: the rules set it
 * to the model's highest) and what they ran it with. `models` are
 * the rows of the models table. Throws SetupError naming the field at
 * fault; answers with what to store.
 */
export function readSet(data, { models }) {
  const model = models.find((m) => m.id === data?.model);
  if (!model || !model.active) throw new SetupError('model', 'Choose one of the models on the list.');
  const said = {};
  for (const spec of SET_FIELDS) said[spec.field] = text(data[spec.field], spec.field, spec);
  const { effort, ...rest } = said;
  const params = Object.fromEntries(Object.entries(rest).filter(([, value]) => value));
  return { model: model.id, effort, params };
}

/**
 * The reasoning setting as the site labels drawings: lower case, and only
 * if it is a plain word like "max" or "xhigh". Anything longer stays in the
 * setup but isn't put on the drawing.
 */
export function effortLabel(effort) {
  const label = String(effort ?? '').trim().toLowerCase();
  return /^[a-z0-9][a-z0-9 ._-]{0,19}$/.test(label) ? label : null;
}

// What a partner may send about one run. The log is theirs to give, so it
// is kept as it came, up to a size the request can carry.
export const MAX_LOG_CHARS = 250_000;

/** The optional facts about one drawing's run, checked. Throws SetupError. */
export function readRun(data) {
  const run = {};
  if (data.ranAt != null) {
    const at = Date.parse(data.ranAt);
    if (typeof data.ranAt !== 'string' || Number.isNaN(at) || at > Date.now() + 86_400_000) throw new SetupError('ranAt', 'Give when it ran as an ISO date and time.');
    run.ranAt = new Date(at).toISOString();
  }
  for (const field of ['durationSeconds', 'tokens']) {
    if (data[field] == null) continue;
    if (typeof data[field] !== 'number' || !Number.isFinite(data[field]) || data[field] < 0 || data[field] > 1e9) {
      throw new SetupError(field, `${field} has to be a number.`);
    }
    run[field] = data[field];
  }
  if (data.log != null) {
    if (typeof data.log !== 'string') throw new SetupError('log', 'The log has to be text.');
    if (data.log.length > MAX_LOG_CHARS) throw new SetupError('log', `Keep the log to ${MAX_LOG_CHARS.toLocaleString('en-US')} characters, or leave it out.`);
    if (data.log.trim()) run.log = data.log;
  }
  return run;
}

/**
 * The email telling an applicant what was decided. `partner` is their row
 * (name, credit_platform, credit_handle); `link` is /partners on this site,
 * where they sign in and send drawings.
 */
export function partnerNotice({ status, link, partner = {} }) {
  if (status === 'approved') {
    const handle = !partner.credit_handle
      ? null
      : partner.credit_platform === 'discord'
        ? `${partner.credit_handle} on Discord`
        : `@${partner.credit_handle} on X`;
    const first = String(partner.name ?? '').trim().split(/\s+/)[0];
    return {
      subject: 'Welcome aboard: you’re a VectorBench partner',
      text: `Hi${first ? ` ${first}` : ''},

You're in: we've accepted you as a VectorBench partner. Thank you for joining us. The SVGs you've sent are next in line for review.

HOW TO SEND SVGS

Everything happens on one page:

${link}

1. Copy the instructions there and paste them into your agent, running the model you want to generate SVGs with. It downloads our ${prompts.length} prompts, generates an SVG for each one and zips them.
2. Sign in on that page the same way you did before, choose the model, and drop the zip in.
3. Press Send.

A model goes into the arena once its whole set of ${prompts.length} SVGs is in and we've looked through it.

WHAT YOU GET

- Your work in the arena, credited. Every SVG you send carries your handle${handle ? ` (we have ${handle}; reply if you'd like another)` : ''}: when voters reveal which models they were judging, it's shown under the SVG.
- A showcase on X. We feature some of the best contributions on our official account, @VectorBench (https://x.com/VectorBench), and every post credits your handle.
- It stays your work. Nothing changes hands.

If anything is unclear, just reply.

VectorBench`,
    };
  }
  return {
    subject: 'Your SVGs for VectorBench',
    text: `Hi,

Thank you for sending SVGs to VectorBench. We aren’t able to take you on as a partner at the moment.

That isn’t a judgment of you or your work: we take only a few partners. If you think we’ve missed something, reply to this email.

VectorBench`,
  };
}
