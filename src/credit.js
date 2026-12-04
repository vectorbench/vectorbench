// The line under a submitted drawing: who sent it in, linked to their X or
// Discord. Built with DOM calls only, since the handle is someone's input.

const NS = 'http://www.w3.org/2000/svg';

const GLYPHS = {
  x: 'M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z',
  discord:
    'M20.317 4.3698a19.7913 19.7913 0 00-4.8851-1.5152.0741.0741 0 00-.0785.0371c-.211.3753-.4447.8648-.6083 1.2495-1.8447-.2762-3.68-.2762-5.4868 0-.1636-.3933-.4058-.8742-.6177-1.2495a.077.077 0 00-.0785-.037 19.7363 19.7363 0 00-4.8852 1.515.0699.0699 0 00-.0321.0277C.5334 9.0458-.319 13.5799.0992 18.0578a.0824.0824 0 00.0312.0561c2.0528 1.5076 4.0413 2.4228 5.9929 3.0294a.0777.0777 0 00.0842-.0276c.4616-.6304.8731-1.2952 1.226-1.9942a.076.076 0 00-.0416-.1057c-.6528-.2476-1.2743-.5495-1.8722-.8923a.077.077 0 01-.0076-.1277c.1258-.0943.2517-.1923.3718-.2914a.0743.0743 0 01.0776-.0105c3.9278 1.7933 8.18 1.7933 12.0614 0a.0739.0739 0 01.0785.0095c.1202.099.246.1981.3728.2924a.077.077 0 01-.0066.1276 12.2986 12.2986 0 01-1.873.8914.0766.0766 0 00-.0407.1067c.3604.698.7719 1.3628 1.225 1.9932a.076.076 0 00.0842.0286c1.961-.6067 3.9495-1.5219 6.0023-3.0294a.077.077 0 00.0313-.0552c.5004-5.177-.8382-9.6739-3.5485-13.6604a.061.061 0 00-.0312-.0286zM8.02 15.3312c-1.1825 0-2.1569-1.0857-2.1569-2.419 0-1.3332.9555-2.4189 2.157-2.4189 1.2108 0 2.1757 1.0952 2.1568 2.419 0 1.3332-.9555 2.4189-2.1569 2.4189zm7.9748 0c-1.1825 0-2.1569-1.0857-2.1569-2.419 0-1.3332.9554-2.4189 2.1569-2.4189 1.2108 0 2.1757 1.0952 2.1568 2.419 0 1.3332-.946 2.4189-2.1568 2.4189Z',
};

const PLATFORM = { x: 'X', discord: 'Discord' };

/**
 * The handle with its platform mark: a link when there is a profile to link
 * to. `credit` is what the API returns: { platform, handle, url, also? },
 * where url is null for a Discord name we can't link and `also` is a second
 * credit of the same shape.
 */
export function creditLink(credit) {
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(NS, 'path');
  path.setAttribute('d', GLYPHS[credit.platform]);
  svg.append(path);

  const name = credit.platform === 'x' ? `@${credit.handle}` : credit.handle;
  const who = document.createElement(credit.url ? 'a' : 'span');
  who.className = 'credit-who';
  if (credit.url) {
    who.href = credit.url;
    who.target = '_blank';
    who.rel = 'noopener nofollow ugc';
  }
  const label = document.createElement('span');
  label.className = 'visually-hidden';
  label.textContent = ` on ${PLATFORM[credit.platform]}`;
  who.append(svg, name, label);
  return who;
}

/**
 * Fills `target` with "Submitted by <handle>", or hides it when there is no
 * credit. `signed` is the address of the run on GitHub that made and signed
 * the drawing, when it has one: the model named is the one that run asked.
 */
export function showCredit(target, credit, signed = null) {
  target.replaceChildren();
  target.hidden = !credit;
  if (credit) target.append('Submitted by ', creditLink(credit));
  // Someone credited in two places, such as X and Discord.
  if (credit?.also) target.append(' and ', creditLink(credit.also));
  if (credit && typeof signed === 'string' && signed.startsWith('https://github.com/')) {
    const run = document.createElement('a');
    run.className = 'credit-signed';
    run.href = signed;
    run.target = '_blank';
    run.rel = 'noopener nofollow';
    run.textContent = 'Signed run';
    run.title = 'Made on GitHub by VectorBench’s own workflow, which signed the drawing with the model and reasoning setting it asked for.';
    target.append(' · ', run);
  }
}
