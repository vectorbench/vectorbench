// Signing in with Google or Discord: the two providers, and the signed
// cookies that carry a sign-in. Applying to be a partner (/partners) needs
// one.
//
// Nothing here touches the database, and no provider token is kept: a token
// is used once, to ask who signed in, and dropped.

const encoder = new TextEncoder();
const hex = (bytes) => Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, '0')).join('');
const unhex = (text) => new Uint8Array(text.match(/../g).map((pair) => parseInt(pair, 16)));

const base64url = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unbase64url = (text) => Uint8Array.from(atob(text.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));

/** 32 random bytes, for a state value or a PKCE verifier. */
export const randomToken = () => base64url(crypto.getRandomValues(new Uint8Array(32)));

/** The S256 challenge that goes with a PKCE verifier. */
export async function pkceChallenge(verifier) {
  return base64url(await crypto.subtle.digest('SHA-256', encoder.encode(verifier)));
}

/* Signed cookies ----------------------------------------------------------- */

export const SESSION_MS = 7 * 24 * 60 * 60 * 1000;
export const STATE_MS = 10 * 60 * 1000;

// Each kind of cookie is signed with a key of its own, derived from the one
// secret by HMAC over a label. A voter pass (worker/guard.js), a sign-in in
// progress and a finished sign-in can never stand in for one another. The
// prefix still says "apply", from when signing in was only for /apply:
// changing it would sign everyone out.
async function keyFor(secret, label) {
  const root = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const derived = await crypto.subtle.sign('HMAC', root, encoder.encode(`vb-apply:v1:${label}`));
  return crypto.subtle.importKey('raw', derived, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
}

/** `data` as a cookie value that can't be altered, good for `ms`. */
export async function seal(secret, label, data, ms, now = Date.now()) {
  const payload = base64url(encoder.encode(JSON.stringify({ ...data, exp: now + ms })));
  return `${payload}.${hex(await crypto.subtle.sign('HMAC', await keyFor(secret, label), encoder.encode(payload)))}`;
}

/** What seal() was given, or null if the value isn't ours, was changed or has run out. */
export async function unseal(secret, label, value, now = Date.now()) {
  const match = /^([A-Za-z0-9_-]{1,3000})\.([0-9a-f]{64})$/.exec(String(value ?? ''));
  if (!match) return null;
  if (!(await crypto.subtle.verify('HMAC', await keyFor(secret, label), unhex(match[2]), encoder.encode(match[1])))) return null;
  try {
    const data = JSON.parse(new TextDecoder().decode(unbase64url(match[1])));
    return data && typeof data === 'object' && data.exp > now ? data : null;
  } catch {
    return null;
  }
}

/* Providers ---------------------------------------------------------------- */

const words = (value, max) => (typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : null);

export const PROVIDERS = {
  google: {
    authorize: 'https://accounts.google.com/o/oauth2/v2/auth',
    token: 'https://oauth2.googleapis.com/token',
    userinfo: 'https://openidconnect.googleapis.com/v1/userinfo',
    scope: 'openid email profile',
    keys: (env) => ({ id: env.GOOGLE_CLIENT_ID, secret: env.GOOGLE_CLIENT_SECRET }),
    who: (user) => ({
      subject: words(user.sub, 64),
      email: words(user.email, 254),
      emailVerified: user.email_verified === true || user.email_verified === 'true',
      name: words(user.name, 80),
      discordHandle: null,
    }),
  },
  discord: {
    authorize: 'https://discord.com/oauth2/authorize',
    token: 'https://discord.com/api/oauth2/token',
    userinfo: 'https://discord.com/api/users/@me',
    scope: 'identify email',
    keys: (env) => ({ id: env.DISCORD_CLIENT_ID, secret: env.DISCORD_CLIENT_SECRET }),
    who: (user) => {
      const username = words(user.username, 40);
      // Names from before 2023 still carry four digits after a #.
      const old = typeof user.discriminator === 'string' && /^\d{4}$/.test(user.discriminator) && user.discriminator !== '0000';
      return {
        subject: words(user.id, 64),
        email: words(user.email, 254),
        emailVerified: user.verified === true,
        name: words(user.global_name, 80) ?? username,
        discordHandle: username && old ? `${username}#${user.discriminator}` : username,
      };
    },
  },
};

/** Whether a provider's keys are set, so its button can be offered. */
export const available = (env, provider) => {
  const keys = PROVIDERS[provider]?.keys(env);
  return Boolean(keys?.id && keys.secret);
};

/** Where to send a browser to sign in. */
export function authorizeUrl(provider, { clientId, redirectUri, state, challenge }) {
  const url = new URL(PROVIDERS[provider].authorize);
  url.search = new URLSearchParams({
    response_type: 'code',
    client_id: clientId,
    redirect_uri: redirectUri,
    scope: PROVIDERS[provider].scope,
    state,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    ...(provider === 'discord' ? { prompt: 'none' } : {}),
  });
  return url.href;
}

/**
 * Trades the code a provider sent back for who signed in. Throws if any
 * step fails or the answer has no id in it. The access token goes no
 * further than this function.
 */
export async function identify(provider, { clientId, clientSecret, code, verifier, redirectUri }) {
  const config = PROVIDERS[provider];
  const traded = await fetch(config.token, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    signal: AbortSignal.timeout(10_000),
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      redirect_uri: redirectUri,
      client_id: clientId,
      client_secret: clientSecret,
      code_verifier: verifier,
    }),
  });
  if (!traded.ok) throw new Error(`${provider} token exchange answered ${traded.status}`);
  const token = (await traded.json())?.access_token;
  if (typeof token !== 'string' || !token) throw new Error(`${provider} sent no access token`);

  const asked = await fetch(config.userinfo, {
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
    signal: AbortSignal.timeout(10_000),
  });
  if (!asked.ok) throw new Error(`${provider} userinfo answered ${asked.status}`);
  const who = config.who((await asked.json()) ?? {});
  if (!who.subject) throw new Error(`${provider} sent no user id`);
  return { provider, ...who };
}
