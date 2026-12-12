// Notifications on the owner's phone: Web Push from /dash.
//
// X's API on our plan refuses replies under posts that don't name us, so the
// reply drafts Grok Bot holds go out only when the owner posts them by hand.
// They are worth something for about 3 hours, so each one is pushed to the
// devices the owner turned on in /dash ("Notify this device"); tapping it
// opens X's composer with the reply filled in (the one-tap link, /x/post/…).
//
// Nothing outside Cloudflare is involved but the browsers' own push services.
// The VAPID key pair is made by the Worker on first use and kept in `meta`
// (key 'vapid_jwk'), so there is no secret to set. Payloads are encrypted
// for the device as RFC 8291 says (aes128gcm); the push service sees nothing.
//
//   GET  /api/dash/push/key          the public key a browser subscribes with
//   POST /api/dash/push/subscribe    { endpoint, keys: { p256dh, auth } }: this device gets notifications
//   POST /api/dash/push/unsubscribe  { endpoint }: it no longer does
//   POST /api/dash/push/test         a test notification to every device

const SUBJECT = 'mailto:admin@vectorbench.ai';
const enc = new TextEncoder();

export const b64url = (bytes) =>
  btoa(String.fromCharCode(...new Uint8Array(bytes)))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');

export function unb64url(text) {
  const s = String(text).replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(s + '='.repeat((4 - (s.length % 4)) % 4));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

const concat = (...parts) => {
  const bytes = parts.map((p) => (p instanceof Uint8Array ? p : new Uint8Array(p)));
  const out = new Uint8Array(bytes.reduce((n, p) => n + p.byteLength, 0));
  let at = 0;
  for (const p of bytes) {
    out.set(p, at);
    at += p.byteLength;
  }
  return out;
};

/* The server's key pair ----------------------------------------------------------- */

/** The VAPID private key (JWK), made and kept the first time it is asked for. */
async function vapidJwk(env) {
  const row = await env.DB.prepare(`SELECT value FROM meta WHERE key = 'vapid_jwk'`).first();
  if (row) return JSON.parse(row.value);
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const jwk = await crypto.subtle.exportKey('jwk', pair.privateKey);
  // Two first requests at once keep whichever was written first.
  await env.DB.prepare(`INSERT OR IGNORE INTO meta (key, value) VALUES ('vapid_jwk', ?)`).bind(JSON.stringify({ kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y, d: jwk.d })).run();
  return JSON.parse((await env.DB.prepare(`SELECT value FROM meta WHERE key = 'vapid_jwk'`).first()).value);
}

/** The public key, as the uncompressed point browsers take as applicationServerKey (base64url). */
export async function publicKey(env) {
  const jwk = await vapidJwk(env);
  return b64url(concat([4], unb64url(jwk.x), unb64url(jwk.y)));
}

async function vapidHeader(env, endpoint) {
  const jwk = await vapidJwk(env);
  const key = await crypto.subtle.importKey('jwk', { ...jwk, ext: true }, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const part = (o) => b64url(enc.encode(JSON.stringify(o)));
  const unsigned = `${part({ typ: 'JWT', alg: 'ES256' })}.${part({ aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: SUBJECT })}`;
  // WebCrypto signs ECDSA as r || s, which is what a JWS wants.
  const signature = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, enc.encode(unsigned));
  return `vapid t=${unsigned}.${b64url(signature)}, k=${await publicKey(env)}`;
}

/* Encrypting for a device (RFC 8291, RFC 8188) ----------------------------------- */

async function hkdf(salt, ikm, info, bytes) {
  const key = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, key, bytes * 8));
}

/** The body of a push message carrying `payload` to the device that gave `keys`. */
export async function encrypt(keys, payload) {
  const device = unb64url(keys.p256dh);
  const auth = unb64url(keys.auth);
  const mine = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const minePublic = new Uint8Array(await crypto.subtle.exportKey('raw', mine.publicKey));
  const theirs = await crypto.subtle.importKey('raw', device, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: theirs }, mine.privateKey, 256));
  const ikm = await hkdf(auth, shared, concat(enc.encode('WebPush: info\0'), device, minePublic), 32);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const cek = await hkdf(salt, ikm, enc.encode('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdf(salt, ikm, enc.encode('Content-Encoding: nonce\0'), 12);
  const aes = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt']);
  // One record: the payload and the last-record delimiter.
  const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, aes, concat(enc.encode(payload), [2])));
  const header = new Uint8Array(21);
  header.set(salt);
  new DataView(header.buffer).setUint32(16, 4096);
  header[20] = minePublic.byteLength;
  return concat(header, minePublic, sealed);
}

/* Devices ------------------------------------------------------------------------- */

const PUSH_HOSTS = /^https:\/\/(?:[a-z0-9-]+\.)*(?:googleapis\.com|mozilla\.com|mozaws\.net|push\.apple\.com|notify\.windows\.com)\//;

export async function subscribe(env, body, agent) {
  const endpoint = String(body?.endpoint ?? '');
  const p256dh = String(body?.keys?.p256dh ?? '');
  const auth = String(body?.keys?.auth ?? '');
  if (!PUSH_HOSTS.test(endpoint) || endpoint.length > 1000) throw new Error('That isn’t a browser push address.');
  if (unb64url(p256dh).byteLength !== 65 || unb64url(auth).byteLength !== 16) throw new Error('The subscription’s keys are missing.');
  await env.DB.prepare(
    `INSERT INTO push_devices (endpoint, p256dh, auth, agent, created_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (endpoint) DO UPDATE SET p256dh = excluded.p256dh, auth = excluded.auth, agent = excluded.agent`,
  )
    .bind(endpoint, p256dh, auth, String(agent ?? '').slice(0, 200), new Date().toISOString())
    .run();
}

export async function unsubscribe(env, body) {
  await env.DB.prepare(`DELETE FROM push_devices WHERE endpoint = ?`).bind(String(body?.endpoint ?? '')).run();
}

export async function deviceCount(env) {
  return (await env.DB.prepare(`SELECT COUNT(*) AS n FROM push_devices`).first()).n;
}

/**
 * Sends { title, body, url, tag } to every device the owner turned on. A
 * device its push service says is gone is forgotten. Returns how many took it.
 * `hours` is how long the push service may hold it for a device that's off.
 */
export async function notifyOwner(env, fetcher, message, hours = 3) {
  const { results } = await env.DB.prepare(`SELECT endpoint, p256dh, auth FROM push_devices`).all();
  let took = 0;
  for (const device of results) {
    try {
      const response = await fetcher(device.endpoint, {
        method: 'POST',
        headers: {
          Authorization: await vapidHeader(env, device.endpoint),
          'Content-Encoding': 'aes128gcm',
          'Content-Type': 'application/octet-stream',
          TTL: String(Math.round(hours * 3600)),
          Urgency: 'high',
          ...(message.tag ? { Topic: String(message.tag).replace(/[^A-Za-z0-9_-]/g, '').slice(0, 32) } : {}),
        },
        body: await encrypt(device, JSON.stringify(message)),
        signal: AbortSignal.timeout(10000),
      });
      if (response.status === 404 || response.status === 410) await unsubscribe(env, device);
      else if (response.ok) took++;
      else console.error(`push to ${new URL(device.endpoint).host} answered ${response.status}`);
    } catch (error) {
      console.error('push failed:', error?.message ?? error);
    }
  }
  return took;
}
