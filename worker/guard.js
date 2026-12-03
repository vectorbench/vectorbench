// What stands between the ranking and a script: how a visitor's address is
// counted, the pass a browser earns by clearing the bot check, and the bot
// check itself. Pure functions; worker/index.js decides when to use them.

/* Addresses ---------------------------------------------------------------- */

/** An IPv6 address as its eight groups, or null if it isn't one. */
function groupsOf(text) {
  let ip = text.split('%')[0];
  // A trailing IPv4 part (64:ff9b::192.0.2.1) is the last two groups.
  const dotted = ip.match(/^(.*:)(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
  if (dotted) {
    const [a, b, c, d] = dotted.slice(2).map(Number);
    if ([a, b, c, d].some((n) => n > 255)) return null;
    ip = `${dotted[1]}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const halves = ip.split('::');
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(':') : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const missing = 8 - head.length - tail.length;
  if (halves.length === 2 ? missing < 1 : missing !== 0) return null;
  const groups = [...head, ...Array(halves.length === 2 ? missing : 0).fill('0'), ...tail];
  if (groups.length !== 8 || groups.some((g) => !/^[0-9a-f]{1,4}$/.test(g))) return null;
  return groups.map((g) => parseInt(g, 16).toString(16));
}

/**
 * What a visitor's address is counted as.
 *
 * `address` is the unit the limits apply to. For IPv4 that is the address.
 * For IPv6 it is the /64: one home or phone line is handed a whole /64, so
 * counting single addresses would let one machine be 18 quintillion visitors.
 *
 * `network` is the neighbourhood (IPv4 /24, IPv6 /48), kept with each vote
 * so `npm run arena -- audit` can see a burst spread over nearby addresses.
 */
export function addressKeys(ip) {
  const text = String(ip ?? '').trim().toLowerCase();
  if (!text) return { address: 'local', network: 'local' };
  const mapped = text.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  const v4 = mapped ? mapped[1] : /^\d+\.\d+\.\d+\.\d+$/.test(text) ? text : null;
  if (v4) return { address: v4, network: `${v4.split('.').slice(0, 3).join('.')}.0/24` };
  const groups = groupsOf(text);
  if (!groups) return { address: text, network: text };
  // An IPv4 address written the long way (::ffff:c000:207) is still IPv4.
  if (groups.slice(0, 5).every((g) => g === '0') && groups[5] === 'ffff') {
    const [high, low] = [parseInt(groups[6], 16), parseInt(groups[7], 16)];
    return addressKeys(`${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`);
  }
  return { address: `${groups.slice(0, 4).join(':')}::/64`, network: `${groups.slice(0, 3).join(':')}::/48` };
}

/* The voter pass ----------------------------------------------------------- */

// A browser clears the bot check once and is handed a pass for its voter ID;
// votes are then taken on the pass, so the check isn't run for every vote.
export const PASS_MS = 24 * 60 * 60 * 1000;

const encoder = new TextEncoder();
const hex = (bytes) => Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, '0')).join('');
const unhex = (text) => new Uint8Array(text.match(/../g).map((pair) => parseInt(pair, 16)));

// The pass is signed with the bot check's own secret, so there is one secret
// to look after; the prefix keeps the signature from meaning anything else.
const passKey = (secret) => crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
const passText = (voter, expires) => encoder.encode(`vb-pass:v1:${voter}:${expires}`);

/** A pass for one voter ID, good until `expires`. */
export async function signPass(secret, voter, expires = Date.now() + PASS_MS) {
  const signature = await crypto.subtle.sign('HMAC', await passKey(secret), passText(voter, expires));
  return `${expires.toString(36)}.${hex(signature)}`;
}

/** Whether `pass` is one we signed for this voter and hasn't run out. */
export async function passIsValid(secret, voter, pass, now = Date.now()) {
  const match = /^([0-9a-z]{1,12})\.([0-9a-f]{64})$/.exec(String(pass ?? ''));
  if (!match || !voter) return false;
  const expires = parseInt(match[1], 36);
  if (!(expires > now) || expires > now + PASS_MS + 60_000) return false;
  return crypto.subtle.verify('HMAC', await passKey(secret), unhex(match[2]), passText(voter, expires));
}

/* The bot check ------------------------------------------------------------ */

const SITEVERIFY = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';

/**
 * Asks Cloudflare Turnstile whether `token` is a challenge passed just now,
 * on this site (`hostname`), for this purpose (`action`). Anything short of
 * a clear yes is a no, including Turnstile not answering.
 *
 * With `testKeys` (staging only), a yes from Cloudflare's always-pass test
 * secret counts too. Those answers name example.com and no action, and only
 * a test secret can produce them; staging uses one so an automated browser,
 * which real Turnstile always refuses, can still vote there.
 */
export async function passedTurnstile({ secret, token, ip, action, hostname, testKeys = false }) {
  if (typeof token !== 'string' || !token || token.length > 2048) return false;
  let result;
  try {
    const response = await fetch(SITEVERIFY, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      signal: AbortSignal.timeout(10_000),
      body: new URLSearchParams({ secret, response: token, ...(ip ? { remoteip: ip } : {}) }),
    });
    if (!response.ok) throw new Error(`siteverify answered ${response.status}`);
    result = await response.json();
  } catch (error) {
    console.error('Turnstile check failed to complete:', error);
    return false;
  }
  const passed = result?.success === true
    && ((result.action === action && result.hostname === hostname)
      || (testKeys && result.metadata?.result_with_testing_key === true));
  // What Turnstile said, for `wrangler tail` when real people are turned away.
  if (!passed) console.warn('Turnstile refused:', JSON.stringify({ success: result?.success, codes: result?.['error-codes'], action: result?.action, hostname: result?.hostname, expected: { action, hostname } }));
  return passed;
}
