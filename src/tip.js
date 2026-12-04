// A short note on an element with `data-tip`, such as the one on a stealth
// model's code name: shown while the pointer is over it or it has focus, and
// toggled by a tap. One floating box serves the whole page, so a name cut
// short with overflow: hidden can still show its note in full.

// A model that isn't out yet goes up as a stealth model: under a code name we
// give it, such as "Cherry", with no maker named (models.prerelease).
export const PRERELEASE = 'A code name for a model that isn’t out yet';

/** The line under a stealth model's code name. */
export function prereleaseNote() {
  return 'Stealth test model';
}

/** Marks `node` (a model's name) when it is a stealth model's code name, or clears the mark. */
export function markPrerelease(node, prerelease) {
  const focusable = node.tagName === 'A' || node.tagName === 'BUTTON';
  if (prerelease) {
    node.setAttribute('data-tip', PRERELEASE);
    node.setAttribute('aria-description', PRERELEASE);
    if (!focusable) node.setAttribute('tabindex', '0');
  } else if (node.hasAttribute?.('data-tip')) {
    node.removeAttribute('data-tip');
    node.removeAttribute('aria-description');
    if (!focusable) node.removeAttribute('tabindex');
  }
}

let box = null;
let owner = null;

function show(node) {
  if (!box) {
    box = document.createElement('div');
    box.className = 'tip-box';
    box.setAttribute('role', 'tooltip');
    box.hidden = true;
    document.body.append(box);
  }
  owner = node;
  box.textContent = node.dataset.tip;
  box.hidden = false;
  const at = node.getBoundingClientRect();
  const width = box.offsetWidth;
  const left = Math.min(Math.max(8, at.left + Math.min(at.width, 160) / 2 - width / 2), document.documentElement.clientWidth - width - 8);
  const above = at.top - box.offsetHeight - 8;
  box.style.left = `${left + scrollX}px`;
  box.style.top = `${(above > 4 ? above : at.bottom + 8) + scrollY}px`;
}

function hide() {
  owner = null;
  if (box) box.hidden = true;
}

const tipped = (target) => (target instanceof Element ? target.closest('[data-tip]') : null);

export function installTips() {
  document.addEventListener('pointerover', (event) => {
    if (event.pointerType !== 'mouse') return;
    const node = tipped(event.target);
    if (node && node !== owner) show(node);
    else if (!node && owner) hide();
  });
  document.addEventListener('focusin', (event) => {
    const node = tipped(event.target);
    if (node) show(node);
  });
  document.addEventListener('focusout', (event) => {
    if (tipped(event.target) === owner) hide();
  });
  // A tap shows the note; a second tap, or one anywhere else, puts it away.
  // A tap on a linked name still follows the link.
  document.addEventListener('click', (event) => {
    const node = tipped(event.target);
    if (!node) return hide();
    if (node.tagName === 'A') return;
    if (owner === node && event.pointerType !== 'mouse') hide();
    else show(node);
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') hide();
  });
  addEventListener('scroll', () => owner && show(owner), { passive: true });
  addEventListener('resize', () => owner && show(owner));
}
