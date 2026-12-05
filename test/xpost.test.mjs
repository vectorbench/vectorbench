import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PostError, fetchPost, parsePostUrl, readEmbed } from '../worker/xpost.js';

test('recognizes post links and nothing else', () => {
  assert.deepEqual(parsePostUrl('https://x.com/jack/status/20'), { handle: 'jack', id: '20', url: 'https://x.com/jack/status/20' });
  assert.equal(parsePostUrl(' https://twitter.com/Some_One/status/1790000000000000000?s=20 ').url, 'https://x.com/Some_One/status/1790000000000000000');
  assert.equal(parsePostUrl('https://mobile.twitter.com/a/statuses/5/photo/1').id, '5');
  for (const bad of ['https://x.com/jack', 'https://x.com.evil.example/jack/status/20', 'https://evil.example/?https://x.com/jack/status/20', 'javascript:alert(1)', '', null]) {
    assert.equal(parsePostUrl(bad), null, String(bad));
  }
});

test('reads text and date out of the embed markup', () => {
  const html =
    '<blockquote class="twitter-tweet"><p lang="en" dir="ltr">Opus drew this &amp; it&#39;s great<br>one shot <a href="https://t.co/x">example.com/svg</a> <a href="https://t.co/y">pic.twitter.com/AbC123</a></p>&mdash; Bea (@bezier_bea) <a href="https://x.com/bezier_bea/status/1?ref_src=twsrc%5Etfw">November 12, 2026</a></blockquote>';
  assert.deepEqual(readEmbed(html), { text: "Opus drew this & it's great\none shot example.com/svg", date: 'November 12, 2026' });
});

test('fetches a post through the embed endpoint', async () => {
  let asked;
  const post = await fetchPost('https://twitter.com/JACK/status/20?s=1', async (url) => {
    asked = url;
    return Response.json({
      author_name: 'jack',
      author_url: 'https://x.com/jack',
      html: '<blockquote><p lang="en" dir="ltr">just setting up my twttr</p>&mdash; jack (@jack) <a href="https://x.com/jack/status/20">March 21, 2006</a></blockquote>',
    });
  });
  assert.equal(asked, 'https://publish.x.com/oembed?url=https%3A%2F%2Fx.com%2FJACK%2Fstatus%2F20&omit_script=1&dnt=1');
  assert.deepEqual(post, { id: '20', url: 'https://x.com/jack/status/20', handle: 'jack', author: 'jack', text: 'just setting up my twttr', date: 'March 21, 2006' });
});

test('a missing post and a non-post link are explained', async () => {
  await assert.rejects(fetchPost('https://x.com/a/status/1', async () => new Response('', { status: 404 })), /no public post/);
  await assert.rejects(fetchPost('https://example.com/'), PostError);
});
