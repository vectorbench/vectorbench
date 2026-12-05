// X posts as the source of a drawing: recognizing a post link, and reading
// the post's words and author from X's public embed endpoint. That endpoint
// needs no key, and gives no counts or media: enough for a card that names
// the author and links back, with X's own pages doing the liking and
// reposting.
//
// Pure apart from the fetch passed in: used by the Worker and by Node scripts.

export class PostError extends Error {}

const STATUS = /^https?:\/\/(?:www\.|mobile\.)?(?:x|twitter)\.com\/([A-Za-z0-9_]{1,15})\/status(?:es)?\/(\d{1,20})(?:[/?#].*)?$/i;

/** { handle, id, url } for a link to a post, or null. The url is rebuilt, never passed through. */
export function parsePostUrl(input) {
  const match = String(input ?? '').trim().match(STATUS);
  if (!match) return null;
  return { handle: match[1], id: match[2], url: `https://x.com/${match[1]}/status/${match[2]}` };
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', mdash: '—', ndash: '–', hellip: '…' };

function decode(text) {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, name) => {
    if (name[0] === '#') {
      const code = name[1].toLowerCase() === 'x' ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
    return ENTITIES[name.toLowerCase()] ?? whole;
  });
}

/** The post's text and date out of the embed markup X returns. */
export function readEmbed(html) {
  const body = String(html).match(/<p[^>]*>([\s\S]*?)<\/p>/i)?.[1] ?? '';
  const text = decode(
    body
      .replace(/<br\s*\/?>/gi, '\n')
      // Attached pictures show up as a trailing pic link; the drawing is already on the page.
      .replace(/<a [^>]*>\s*pic\.(?:twitter|x)\.com\/[^<]*<\/a>/gi, '')
      .replace(/<[^>]+>/g, ''),
  ).trim();
  const date = String(html).match(/<a [^>]*>([^<]+)<\/a>\s*<\/blockquote>/i)?.[1] ?? null;
  return { text, date: date ? decode(date) : null };
}

/**
 * Looks a post up on X. Returns { id, url, handle, author, text, date } or
 * throws PostError with a sentence that can be shown to whoever gave the link.
 */
export async function fetchPost(input, fetcher = fetch) {
  const post = parsePostUrl(input);
  if (!post) throw new PostError('That isn’t a link to an X post. It should look like https://x.com/name/status/123.');

  let response;
  try {
    response = await fetcher(`https://publish.x.com/oembed?url=${encodeURIComponent(post.url)}&omit_script=1&dnt=1`, {
      // A slow or redirecting answer is no answer: we only ever ask X itself.
      signal: AbortSignal.timeout(8000),
      redirect: 'manual',
    });
  } catch {
    throw new PostError('Couldn’t reach X to read that post. Try again in a moment.');
  }
  if (response.status === 403 || response.status === 404) {
    throw new PostError('X has no public post at that link. It may have been deleted, or the account is private.');
  }
  if (!response.ok) throw new PostError(`X didn’t answer (${response.status}). Try again in a moment.`);

  const data = await response.json();
  const handle = String(data.author_url ?? '').match(/\/([A-Za-z0-9_]{1,15})\/?$/)?.[1] ?? post.handle;
  return {
    id: post.id,
    url: `https://x.com/${handle}/status/${post.id}`,
    handle,
    author: data.author_name || handle,
    ...readEmbed(data.html),
  };
}
