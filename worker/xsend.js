// Posting to X as @VectorBench: Grok Bot's posts, and the drafts it held that
// the owner sends from /dash (worker/bot.js, worker/dash.js).
//
// X's API v2 with OAuth 1.0a user context: four secrets, none of which
// expire, so there is no token to refresh and nothing to store.
//
//   X_API_KEY, X_API_SECRET          the app's consumer key and secret
//   X_ACCESS_TOKEN, X_ACCESS_SECRET  the access token for the @VectorBench account
//
// Pure apart from the fetch passed in.

const API = 'https://api.x.com';
const encoder = new TextEncoder();

export class XError extends Error {}

export const xKeys = (env) =>
  env.X_API_KEY && env.X_API_SECRET && env.X_ACCESS_TOKEN && env.X_ACCESS_SECRET
    ? { key: env.X_API_KEY, secret: env.X_API_SECRET, token: env.X_ACCESS_TOKEN, tokenSecret: env.X_ACCESS_SECRET }
    : null;

/* Counting ----------------------------------------------------------------- */

export const POST_LIMIT = 280;

/**
 * A post's length as X counts it: every link is 23, Latin text and common
 * punctuation 1 a character, everything else (emoji, CJK) 2. Also runs in the
 * dashboard page, so it uses nothing from outside itself.
 */
export function weightedLength(text) {
  let length = 0;
  const rest = String(text ?? '')
    .normalize('NFC')
    .replace(/https?:\/\/[^\s]+|\b[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:com|ai|org|net|io|dev|co|app|gg)(?:\/[^\s]*)?/gi, () => ((length += 23), ''));
  for (const char of rest) {
    const c = char.codePointAt(0);
    length += c <= 0x10ff || (c >= 0x2000 && c <= 0x200d) || (c >= 0x2010 && c <= 0x201f) || (c >= 0x2032 && c <= 0x2037) ? 1 : 2;
  }
  return length;
}

/* Signing ------------------------------------------------------------------ */

const percent = (value) => encodeURIComponent(value).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

/**
 * The Authorization header for one request. Only the address's own query
 * parameters are signed with the oauth ones: a JSON or multipart body isn't
 * part of an OAuth 1.0a signature.
 */
export async function oauthHeader(keys, method, address, { nonce = crypto.randomUUID().replace(/-/g, ''), timestamp = Math.floor(Date.now() / 1000) } = {}) {
  const url = new URL(address);
  const oauth = {
    oauth_consumer_key: keys.key,
    oauth_nonce: nonce,
    oauth_signature_method: 'HMAC-SHA1',
    oauth_timestamp: String(timestamp),
    oauth_token: keys.token,
    oauth_version: '1.0',
  };
  const signed = [...Object.entries(oauth), ...url.searchParams.entries()]
    .map(([k, v]) => [percent(k), percent(v)])
    .sort((a, b) => (a[0] === b[0] ? (a[1] < b[1] ? -1 : 1) : a[0] < b[0] ? -1 : 1))
    .map((pair) => pair.join('='))
    .join('&');
  const base = [method.toUpperCase(), percent(url.origin + url.pathname), percent(signed)].join('&');
  const key = await crypto.subtle.importKey('raw', encoder.encode(`${percent(keys.secret)}&${percent(keys.tokenSecret)}`), { name: 'HMAC', hash: 'SHA-1' }, false, ['sign']);
  const signature = btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode(base)))));
  return `OAuth ${Object.entries({ ...oauth, oauth_signature: signature })
    .map(([k, v]) => `${percent(k)}="${percent(v)}"`)
    .join(', ')}`;
}

/* Calls -------------------------------------------------------------------- */

async function call(keys, method, path, body, fetcher) {
  const address = API + path;
  const headers = { Authorization: await oauthHeader(keys, method, address) };
  // A FormData body sets its own multipart type, boundary included.
  if (body !== undefined && !(body instanceof FormData)) headers['Content-Type'] = 'application/json';
  let response;
  try {
    response = await fetcher(address, { method, headers, body: body === undefined || body instanceof FormData ? body : JSON.stringify(body), signal: AbortSignal.timeout(30000) });
  } catch {
    throw new XError('Couldn’t reach X. Nothing was posted.');
  }
  const text = await response.text();
  let data = null;
  try {
    data = JSON.parse(text);
  } catch {}
  if (!response.ok) {
    const said = data?.detail || data?.errors?.[0]?.message || data?.errors?.[0]?.detail || data?.title || text.slice(0, 200) || 'no reason given';
    throw new XError(`X refused it (${response.status}): ${said}`);
  }
  return data;
}

/** Uploads one picture; returns the media id a post attaches it by. */
export async function uploadImage(keys, { bytes, type, name }, fetcher = fetch) {
  const form = new FormData();
  form.append('media', new Blob([bytes], { type }), name || 'image');
  form.append('media_category', type === 'image/gif' ? 'tweet_gif' : 'tweet_image');
  const data = await call(keys, 'POST', '/2/media/upload', form, fetcher);
  const id = data?.data?.id ?? data?.media_id_string;
  if (!id) throw new XError('X took the picture but gave no id for it.');
  return String(id);
}

/**
 * Uploads one video (an animated drawing's MP4) by X's chunked flow:
 * initialize, append in 4 MB segments, finalize, then wait while X processes
 * it. Returns the media id a post attaches it by.
 */
export async function uploadVideo(keys, { bytes, type }, fetcher = fetch, sleep = (ms) => new Promise((done) => setTimeout(done, ms))) {
  const data = new Uint8Array(bytes);
  const started = await call(keys, 'POST', '/2/media/upload/initialize', { media_type: type || 'video/mp4', total_bytes: data.byteLength, media_category: 'tweet_video' }, fetcher);
  const id = started?.data?.id;
  if (!id) throw new XError('X didn’t start the video upload.');
  const SEGMENT = 4 * 1024 * 1024;
  for (let at = 0, index = 0; at < data.byteLength; at += SEGMENT, index++) {
    const form = new FormData();
    form.append('segment_index', String(index));
    form.append('media', new Blob([data.subarray(at, at + SEGMENT)], { type: 'application/octet-stream' }), 'chunk');
    await call(keys, 'POST', `/2/media/upload/${encodeURIComponent(id)}/append`, form, fetcher);
  }
  let info = (await call(keys, 'POST', `/2/media/upload/${encodeURIComponent(id)}/finalize`, undefined, fetcher))?.data?.processing_info;
  for (let checks = 0; info && info.state !== 'succeeded'; checks++) {
    if (info.state === 'failed') throw new XError(`X couldn’t process the video: ${info.error?.message || 'no reason given'}.`);
    if (checks >= 60) throw new XError('X was still processing the video after several minutes. Nothing was posted.');
    await sleep(Math.min(10, Math.max(1, Number(info.check_after_secs) || 2)) * 1000);
    info = (await call(keys, 'GET', `/2/media/upload?command=STATUS&media_id=${encodeURIComponent(id)}`, undefined, fetcher))?.data?.processing_info;
  }
  return String(id);
}

/** The account the keys act for: { id, username }. */
export async function getMe(keys, fetcher = fetch) {
  const data = await call(keys, 'GET', '/2/users/me', undefined, fetcher);
  if (!data?.data?.id) throw new XError('X didn’t say which account the keys belong to.');
  return { id: String(data.data.id), username: String(data.data.username ?? '') };
}

/** Reposts someone's post as the account `userId` (X's own repost, no words added). */
export async function repostPost(keys, userId, postId, fetcher = fetch) {
  const data = await call(keys, 'POST', `/2/users/${encodeURIComponent(userId)}/retweets`, { tweet_id: String(postId) }, fetcher);
  if (data?.data?.retweeted !== true) throw new XError('X didn’t confirm the repost.');
}

/** An account by its handle: { id, username }. */
export async function getUser(keys, handle, fetcher = fetch) {
  const data = await call(keys, 'GET', `/2/users/by/username/${encodeURIComponent(handle)}`, undefined, fetcher);
  if (!data?.data?.id) throw new XError(`X has no account @${handle}.`);
  return { id: String(data.data.id), username: String(data.data.username ?? handle) };
}

/** Follows `targetId` as the account `userId`: 'following', or 'pending' when the account approves its followers. */
export async function followUser(keys, userId, targetId, fetcher = fetch) {
  const data = await call(keys, 'POST', `/2/users/${encodeURIComponent(userId)}/following`, { target_user_id: String(targetId) }, fetcher);
  if (data?.data?.following === true) return 'following';
  if (data?.data?.pending_follow === true) return 'pending';
  throw new XError('X didn’t confirm the follow.');
}

/**
 * X's own composer with a held draft filled in, for the owner to post by hand:
 * a reply opens as a reply, and a quote carries the quoted post's link, which
 * X shows as a quote. X's API on a pay-per-use plan refuses both unless the
 * other post mentions us. Also runs in the dashboard page, so it uses nothing
 * from outside itself.
 */
export function intentUrl(post) {
  const params = new URLSearchParams({ text: String(post.text ?? '').trim() });
  if (post.reply_to) params.set('in_reply_to', String(post.reply_to));
  else if (post.quote && post.source_url) params.set('url', String(post.source_url));
  return 'https://x.com/intent/post?' + params.toString();
}

/** Creates the post; returns { id, url }. */
export async function createPost(keys, { text, mediaIds = [], quoteId = null, replyTo = null, handle = 'VectorBench' }, fetcher = fetch) {
  const body = { text };
  if (mediaIds.length) body.media = { media_ids: mediaIds };
  if (quoteId) body.quote_tweet_id = quoteId;
  if (replyTo) body.reply = { in_reply_to_tweet_id: String(replyTo) };
  const data = await call(keys, 'POST', '/2/tweets', body, fetcher);
  const id = data?.data?.id;
  if (!id) throw new XError('X answered without a post id. Check the account before sending again.');
  return { id: String(id), url: `https://x.com/${handle}/status/${id}` };
}
