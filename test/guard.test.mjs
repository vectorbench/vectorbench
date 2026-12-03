// What keeps a script out of the ranking (worker/guard.js): how an address is
// counted, the voter pass, and the call to the bot check.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PASS_MS, addressKeys, passIsValid, passedTurnstile, signPass } from '../worker/guard.js';

/* Addresses ---------------------------------------------------------------- */

test('an IPv4 address is counted as itself, in its /24', () => {
  assert.deepEqual(addressKeys('192.0.2.7'), { address: '192.0.2.7', network: '192.0.2.0/24' });
  assert.deepEqual(addressKeys(' 192.0.2.7 '), addressKeys('192.0.2.7'));
  // Neighbors are separate addresses in one network.
  assert.notEqual(addressKeys('192.0.2.8').address, addressKeys('192.0.2.7').address);
  assert.equal(addressKeys('192.0.2.8').network, addressKeys('192.0.2.7').network);
  assert.notEqual(addressKeys('192.0.3.7').network, addressKeys('192.0.2.7').network);
});

test('an IPv6 address is counted as its /64, in its /48', () => {
  const home = addressKeys('2001:db8:1:2::1');
  assert.deepEqual(home, { address: '2001:db8:1:2::/64', network: '2001:db8:1::/48' });
  // Any address the same line can hand itself is the same visitor.
  assert.deepEqual(addressKeys('2001:db8:1:2:aaaa:bbbb:cccc:dddd'), home);
  assert.deepEqual(addressKeys('2001:db8:1:2:ffff:ffff:ffff:ffff'), home);
  // The next /64 along is someone else on the same network.
  const neighbor = addressKeys('2001:db8:1:3::1');
  assert.notEqual(neighbor.address, home.address);
  assert.equal(neighbor.network, home.network);
  assert.notEqual(addressKeys('2001:db8:2:2::1').network, home.network);
});

test('however an IPv6 address is written, it is counted the same', () => {
  const full = addressKeys('2001:0db8:0000:0000:0000:0000:0000:0001');
  assert.deepEqual(full, { address: '2001:db8:0:0::/64', network: '2001:db8:0::/48' });
  for (const written of ['2001:db8::1', '2001:DB8::1', '2001:db8:0:0:0:0:0:1', '2001:db8:0:0::1', '2001:0DB8:0000:0000:0000:0000:0000:0001', '2001:db8::']) {
    assert.deepEqual(addressKeys(written), full, written);
  }
  const loopback = addressKeys('::1');
  assert.deepEqual(loopback, { address: '0:0:0:0::/64', network: '0:0:0::/48' });
  assert.deepEqual(addressKeys('0:0:0:0:0:0:0:1'), loopback);
  assert.deepEqual(addressKeys('0000:0000:0000:0000:0000:0000:0000:0001'), loopback);
  assert.deepEqual(addressKeys('::'), loopback);
});

test('an IPv4 address wrapped in IPv6 is counted as the IPv4 address', () => {
  assert.deepEqual(addressKeys('::ffff:192.0.2.7'), addressKeys('192.0.2.7'));
  assert.deepEqual(addressKeys('::FFFF:192.0.2.7'), addressKeys('192.0.2.7'));
});

test('an IPv6 address that ends in dotted IPv4 is read as the same address in hex', () => {
  assert.deepEqual(addressKeys('64:ff9b::192.0.2.1'), addressKeys('64:ff9b::c000:201'));
  assert.deepEqual(addressKeys('64:ff9b::192.0.2.1'), { address: '64:ff9b:0:0::/64', network: '64:ff9b:0::/48' });
  assert.deepEqual(addressKeys('2001:db8:1:2:3:4:192.0.2.1'), addressKeys('2001:db8:1:2::1'));
});

test('a zone id is not part of the address', () => {
  assert.deepEqual(addressKeys('fe80::1%eth0'), addressKeys('fe80::1'));
  assert.deepEqual(addressKeys('fe80::1%eth0'), { address: 'fe80:0:0:0::/64', network: 'fe80:0:0::/48' });
});

test('a request with no address is counted as local', () => {
  for (const nothing of [undefined, null, '', '   ']) {
    assert.deepEqual(addressKeys(nothing), { address: 'local', network: 'local' });
  }
});

test('something that is not an address is counted as whatever it says, without an error', () => {
  for (const garbage of [
    'not an address', 'unknown', ':', ':::', '1::2::3', '1:2:3', '1:2:3:4:5:6:7:8:9', '2001:db8::g', '12345::', '::1.2.3',
    '64:ff9b::999.0.2.1', '%', '%eth0', '1.2.3', '1.2.3.4.5', '<script>', 42, {}, [], true,
  ]) {
    let keys;
    assert.doesNotThrow(() => (keys = addressKeys(garbage)), String(garbage));
    assert.equal(typeof keys.address, 'string');
    assert.ok(keys.address.length > 0);
    assert.equal(typeof keys.network, 'string');
  }
  // Two different pieces of nonsense are not one visitor.
  assert.notEqual(addressKeys('not an address').address, addressKeys('unknown').address);
});

/* The voter pass ----------------------------------------------------------- */

const SECRET = 'a-secret';
const VOTER = '0123456789abcdef0123456789abcdef';
const OTHER = 'fedcba9876543210fedcba9876543210';

test('a pass is good for the voter it was signed for', async () => {
  const pass = await signPass(SECRET, VOTER);
  assert.match(pass, /^[0-9a-z]{1,12}\.[0-9a-f]{64}$/);
  assert.equal(await passIsValid(SECRET, VOTER, pass), true);
  // Good to the end of its day.
  assert.equal(await passIsValid(SECRET, VOTER, pass, Date.now() + PASS_MS - 5000), true);
});

test('a pass is no good for another voter, or under another secret', async () => {
  const pass = await signPass(SECRET, VOTER);
  assert.equal(await passIsValid(SECRET, OTHER, pass), false);
  assert.equal(await passIsValid('another-secret', VOTER, pass), false);
  for (const nobody of [undefined, null, '']) assert.equal(await passIsValid(SECRET, nobody, pass), false);
  // Not even a pass that was signed for nobody.
  assert.equal(await passIsValid(SECRET, '', await signPass(SECRET, '')), false);
});

test('a pass runs out', async () => {
  const now = Date.now();
  const pass = await signPass(SECRET, VOTER, now + 1000);
  assert.equal(await passIsValid(SECRET, VOTER, pass, now), true);
  assert.equal(await passIsValid(SECRET, VOTER, pass, now + 999), true);
  assert.equal(await passIsValid(SECRET, VOTER, pass, now + 1000), false);
  assert.equal(await passIsValid(SECRET, VOTER, pass, now + PASS_MS), false);
  assert.equal(await passIsValid(SECRET, VOTER, await signPass(SECRET, VOTER, now - 1)), false);
  // A full-length pass, a moment after its day is up. (The expiry is given,
  // not left to the clock, so the test can't race it.)
  assert.equal(await passIsValid(SECRET, VOTER, await signPass(SECRET, VOTER, now + PASS_MS), now + PASS_MS + 1), false);
});

test('a pass that has been altered is no good', async () => {
  const now = Date.now();
  const pass = await signPass(SECRET, VOTER, now + 60_000);
  const [expires, signature] = pass.split('.');

  // Any one character of the signature.
  for (const at of [0, 31, 63]) {
    const flipped = signature.slice(0, at) + (signature[at] === '0' ? '1' : '0') + signature.slice(at + 1);
    assert.equal(await passIsValid(SECRET, VOTER, `${expires}.${flipped}`, now), false, `signature character ${at}`);
  }
  // A later expiry under the old signature.
  assert.equal(await passIsValid(SECRET, VOTER, `${(now + 120_000).toString(36)}.${signature}`, now), false);
  // One pass's expiry with another's signature.
  const [, laterSignature] = (await signPass(SECRET, VOTER, now + 120_000)).split('.');
  assert.equal(await passIsValid(SECRET, VOTER, `${expires}.${laterSignature}`, now), false);
  // Another voter's signature.
  const [, otherSignature] = (await signPass(SECRET, OTHER, now + 60_000)).split('.');
  assert.equal(await passIsValid(SECRET, VOTER, `${expires}.${otherSignature}`, now), false);
  assert.equal(await passIsValid(SECRET, VOTER, pass, now), true);
});

test('a pass cannot be good for longer than a day, even one we signed', async () => {
  const now = Date.now();
  assert.equal(await passIsValid(SECRET, VOTER, await signPass(SECRET, VOTER, now + PASS_MS), now), true);
  assert.equal(await passIsValid(SECRET, VOTER, await signPass(SECRET, VOTER, now + 2 * PASS_MS), now), false);
  assert.equal(await passIsValid(SECRET, VOTER, await signPass(SECRET, VOTER, now + 365 * PASS_MS), now), false);
});

test('something that is not a pass is refused, without an error', async () => {
  const pass = await signPass(SECRET, VOTER);
  const [expires, signature] = pass.split('.');
  for (const junk of [
    undefined, null, '', ' ', '.', 'pass', 'zz.zz', 42, {}, [], true,
    expires, signature, `${expires}.`, `.${signature}`, `${expires}.${signature.slice(1)}`, `${expires}.${signature}0`,
    `${expires}.${signature.toUpperCase()}`, `${expires}.${'g'.repeat(64)}`, `${expires}.${signature}.${signature}`,
    ` ${pass}`, `${pass}\n`, `-${pass}`, `${'z'.repeat(13)}.${signature}`, `${'z'.repeat(12)}.${signature}`, 'x'.repeat(100_000),
  ]) {
    assert.equal(await passIsValid(SECRET, VOTER, junk), false, String(junk).slice(0, 80));
  }
});

/* The bot check ------------------------------------------------------------ */

const SITEVERIFY = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
const ASK = { secret: 'turnstile-secret', token: 'a-token', ip: '192.0.2.7', action: 'vote', hostname: 'vectorbench.ai' };
const YES = { success: true, action: 'vote', hostname: 'vectorbench.ai' };

/** Turnstile answering every question with `answer` (a function may throw). */
function turnstile(t, answer) {
  // A check that fails to complete is logged; keep that out of the test output.
  t.mock.method(console, 'error', () => {});
  return t.mock.method(globalThis, 'fetch', async () => (typeof answer === 'function' ? answer() : Response.json(answer)));
}

test('a token Turnstile vouches for, for this action on this site, passes', async (t) => {
  const fetched = turnstile(t, YES);
  assert.equal(await passedTurnstile(ASK), true);
  assert.equal(fetched.mock.callCount(), 1);
});

test('the bot check is asked with the secret, the token and the visitor’s address, form-encoded', async (t) => {
  const fetched = turnstile(t, YES);
  await passedTurnstile(ASK);
  const [url, init] = fetched.mock.calls[0].arguments;
  assert.equal(String(url), SITEVERIFY);
  assert.equal(init.method, 'POST');
  assert.equal(new Headers(init.headers).get('Content-Type'), 'application/x-www-form-urlencoded');
  assert.ok(init.body instanceof URLSearchParams);
  assert.deepEqual(Object.fromEntries(init.body), { secret: 'turnstile-secret', response: 'a-token', remoteip: '192.0.2.7' });
  assert.ok(init.signal instanceof AbortSignal);

  // With no address to give, none is sent.
  await passedTurnstile({ ...ASK, ip: null });
  assert.deepEqual(Object.fromEntries(fetched.mock.calls[1].arguments[1].body), { secret: 'turnstile-secret', response: 'a-token' });
});

test('a token Turnstile does not vouch for fails', async (t) => {
  for (const answer of [
    { ...YES, success: false, 'error-codes': ['invalid-input-response'] },
    { ...YES, success: 'true' },
    { ...YES, success: 1 },
    { action: 'vote', hostname: 'vectorbench.ai' },
    {},
    null,
    [],
    'yes',
  ]) {
    const fetched = turnstile(t, answer);
    assert.equal(await passedTurnstile(ASK), false, JSON.stringify(answer));
    assert.equal(fetched.mock.callCount(), 1);
    t.mock.restoreAll();
  }
});

test('a token earned for another action, or on another site, fails', async (t) => {
  for (const answer of [
    { ...YES, action: 'submit' },
    { ...YES, action: 'Vote' },
    { ...YES, action: '' },
    { success: true, hostname: 'vectorbench.ai' }, // no action at all
    { ...YES, hostname: 'example.com' },
    { ...YES, hostname: 'www.vectorbench.ai' },
    { ...YES, hostname: 'vectorbench.ai.example.com' },
    { success: true, action: 'vote' }, // no hostname at all
  ]) {
    turnstile(t, answer);
    assert.equal(await passedTurnstile(ASK), false, JSON.stringify(answer));
    t.mock.restoreAll();
  }
  // The same answers pass when they are what was asked for.
  turnstile(t, { ...YES, action: 'submit' });
  assert.equal(await passedTurnstile({ ...ASK, action: 'submit' }), true);
});

test('a yes from Cloudflare’s test secret counts on staging only', async (t) => {
  // What siteverify answers for the always-pass test secret.
  const TEST = { success: true, 'error-codes': [], hostname: 'example.com', metadata: { result_with_testing_key: true } };
  turnstile(t, TEST);
  assert.equal(await passedTurnstile(ASK), false);
  assert.equal(await passedTurnstile({ ...ASK, testKeys: true }), true);
  t.mock.restoreAll();
  for (const answer of [
    { ...TEST, success: false },
    { ...TEST, metadata: { result_with_testing_key: 'true' } },
    { ...TEST, metadata: {} },
    { success: true, hostname: 'example.com' },
  ]) {
    turnstile(t, answer);
    assert.equal(await passedTurnstile({ ...ASK, testKeys: true }), false, JSON.stringify(answer));
    t.mock.restoreAll();
  }
  // Real answers are judged as before.
  turnstile(t, YES);
  assert.equal(await passedTurnstile({ ...ASK, testKeys: true }), true);
  turnstile(t, { ...YES, hostname: 'example.com' });
  assert.equal(await passedTurnstile({ ...ASK, testKeys: true }), false);
});

test('when Turnstile cannot be asked, or does not answer sensibly, the token fails', async (t) => {
  const answers = {
    'an error status': () => Response.json(YES, { status: 500 }),
    'a refusal': () => Response.json(YES, { status: 403 }),
    'no connection': () => {
      throw new TypeError('fetch failed');
    },
    'a timeout': () => {
      throw new DOMException('The operation timed out.', 'TimeoutError');
    },
    'a page instead of JSON': () => new Response('<html>Bad gateway</html>', { headers: { 'Content-Type': 'text/html' } }),
    'an empty answer': () => new Response(''),
  };
  for (const [what, answer] of Object.entries(answers)) {
    const fetched = turnstile(t, answer);
    assert.equal(await passedTurnstile(ASK), false, what);
    assert.equal(fetched.mock.callCount(), 1, what);
    t.mock.restoreAll();
  }
});

test('a missing, empty or oversized token fails without Turnstile being asked', async (t) => {
  const fetched = turnstile(t, YES);
  for (const token of [undefined, null, '', 0, 42, true, {}, ['a-token'], 'x'.repeat(2049)]) {
    assert.equal(await passedTurnstile({ ...ASK, token }), false, String(token).slice(0, 40));
  }
  assert.equal(fetched.mock.callCount(), 0);
  // The longest token that is still asked about.
  assert.equal(await passedTurnstile({ ...ASK, token: 'x'.repeat(2048) }), true);
  assert.equal(fetched.mock.callCount(), 1);
});

test('an IPv4 address written as IPv6 the long way is counted as that IPv4 address', () => {
  assert.deepEqual(addressKeys('::ffff:c000:207'), addressKeys('192.0.2.7'));
  assert.deepEqual(addressKeys('0:0:0:0:0:ffff:192.0.2.7'), addressKeys('192.0.2.7'));
});

