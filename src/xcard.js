// The card under a drawing that came from X: who posted it, what they wrote,
// and reply / repost / like. The post's words were copied from X once
// (worker/xpost.js); the three actions hand over to X's own pages, which is
// how a site without the visitor's X login can make them work.
//
// Built with DOM calls only: every string in a post is someone's input.

const NS = 'http://www.w3.org/2000/svg';

const X_MARK = 'M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z';

// label, X's page for the action, and a line drawing of it.
const ACTIONS = [
  ['Reply', (id) => `https://x.com/intent/post?in_reply_to=${id}`, 'M4.5 11.4a7.4 7.4 0 0 1 7.4-7.4h.4a7.4 7.4 0 0 1 3.2 14.1L11.6 20v-1.2A7.4 7.4 0 0 1 4.5 11.4Z'],
  ['Repost', (id) => `https://x.com/intent/retweet?tweet_id=${id}`, 'M6.5 16.5v-7a2 2 0 0 1 2-2h8m0 0-2.6-2.6m2.6 2.6-2.6 2.6m3.6-2.6v7a2 2 0 0 1-2 2h-8m0 0 2.6 2.6m-2.6-2.6 2.6-2.6'],
  ['Like', (id) => `https://x.com/intent/like?tweet_id=${id}`, 'M12 19.8s-7.3-4.4-7.3-9.8a4.1 4.1 0 0 1 7.3-2.6A4.1 4.1 0 0 1 19.3 10c0 5.4-7.3 9.8-7.3 9.8Z'],
];

function icon(d, filled = false) {
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  if (filled) svg.setAttribute('class', 'xpost-mark');
  const path = document.createElementNS(NS, 'path');
  path.setAttribute('d', d);
  svg.append(path);
  return svg;
}

function link(className, href, ...children) {
  const a = document.createElement('a');
  a.className = className;
  a.href = href;
  a.target = '_blank';
  a.rel = 'noopener nofollow ugc';
  a.append(...children);
  return a;
}

/**
 * @param {{ id: string, url: string, author: string, handle: string, text: string, date: string | null, checked?: boolean, sample?: boolean }} post
 * @param {{ onSample?: () => void }} [options] called instead of opening X when the post is a sample
 */
export function postCard(post, { onSample } = {}) {
  const card = document.createElement('article');
  card.className = 'xpost';
  card.setAttribute('aria-label', `Post by ${post.author} on X`);

  const handle = document.createElement('span');
  handle.textContent = `@${post.handle}`;
  const head = document.createElement('header');
  head.className = 'xpost-head';
  head.append(icon(X_MARK, true), link('xpost-author', `https://x.com/${post.handle}`, post.author, handle));
  if (post.date) head.append(link('xpost-date', post.url, post.date));

  const text = document.createElement('p');
  text.className = 'xpost-text';
  text.textContent = post.text;

  const actions = document.createElement('div');
  actions.className = 'xpost-actions';
  for (const [label, target, drawing] of ACTIONS) {
    const action = link('xpost-action', target(post.id), icon(drawing), label);
    action.dataset.action = label.toLowerCase();
    action.addEventListener('click', (event) => {
      if (post.sample) {
        event.preventDefault();
        return onSample?.();
      }
      // A small window over the page, like X's own share buttons; if the
      // browser blocks it, the link opens in a new tab as written.
      if (window.open(action.href, 'vectorbench-x', 'popup,width=600,height=720')) event.preventDefault();
    });
    actions.append(action);
  }

  card.append(head, text, actions);
  if (post.checked) {
    const checked = document.createElement('p');
    checked.className = 'xpost-checked';
    checked.append(icon('M5 12.5l4.2 4.2L19 7'), 'The SVG above was rendered from its code and matches this post’s picture.');
    card.append(checked);
  }
  return card;
}

/** Puts the post's card in `target`, or empties and hides it. */
export function showPost(target, post, options) {
  target.replaceChildren();
  target.hidden = !post;
  if (post) target.append(postCard(post, options));
}
