// The vote page: deals a pair of drawings, takes one vote, then shows which
// model drew each. States, kept on <main data-state>:
//   loading -> ready -> sending -> revealed -> loading ...
//   and empty / finished / failed when there is nothing to deal.
// Under the answers, the pair can also be judged one criterion at a time
// (A or B; a line left alone says neither). That is optional and open before the vote as well as after.

import { ApiError, api } from './api.js';
import { earnPass } from './check.js';
import { showCredit } from './credit.js';
import { markPrerelease, prereleaseNote } from './tip.js';
import { showPost } from './xcard.js';

// The same keys Voxelbench uses, so nobody has to relearn them.
const VOTE_KEYS = {
  ArrowLeft: 'left', a: 'left',
  ArrowRight: 'right', b: 'right', d: 'right',
  ArrowUp: 'tie', w: 'tie',
  ArrowDown: 'both_bad', s: 'both_bad',
};
// Passing on a pair you can't call is better for the ranking than a guess.
const SKIP_KEY = 'Escape';
const LETTER = { left: 'A', right: 'B' };
// What each plate's tag says once you've judged it; no tag means none.
const VERDICTS = {
  left: { left: 'Your pick' },
  right: { right: 'Your pick' },
  tie: { left: 'Good', right: 'Good' },
  both_bad: { left: 'Bad', right: 'Bad' },
};
const OTHER = { left: 'right', right: 'left' };

export function mountArena() {
  const root = document.querySelector('main.arena');
  const prompt = document.getElementById('prompt');
  const status = document.getElementById('status');
  const next = document.getElementById('next');
  const images = { left: root.querySelector('.plate[data-side="left"] img'), right: root.querySelector('.plate[data-side="right"] img') };
  const identities = { left: root.querySelector('.identity[data-side="left"]'), right: root.querySelector('.identity[data-side="right"]') };
  const verdicts = { left: root.querySelector('.plate[data-side="left"] .verdict'), right: root.querySelector('.plate[data-side="right"] .verdict') };
  const codes = { left: root.querySelector('.plate[data-side="left"] .plate-code'), right: root.querySelector('.plate[data-side="right"] .plate-code') };
  const codeSwitches = { left: root.querySelector('[data-code="left"]'), right: root.querySelector('[data-code="right"]') };
  const texts = new Map(); // drawing URL -> its SVG code
  const shareButtons = { left: root.querySelector('[data-share="left"]'), right: root.querySelector('[data-share="right"]') };
  let shares = null; // each side's share link, once revealed
  const ballot = document.getElementById('ballot');
  const after = document.getElementById('after');
  const votes = [...ballot.querySelectorAll('button')];

  const loupe = document.getElementById('loupe');
  const loupeImage = document.getElementById('loupe-image');
  const loupeName = document.getElementById('loupe-name');
  const loupeFlip = document.getElementById('loupe-flip');

  const judge = document.getElementById('judge');
  const judgeNote = document.getElementById('judge-note');
  const judgeRows = [...judge.querySelectorAll('.judge-row')];
  const judgeButtons = [...judge.querySelectorAll('.judge-pick')];
  const judgeUndo = document.getElementById('judge-undo');
  const JUDGE_NOTE = judgeNote.textContent;
  let picks = {}; // criterion -> 'left' | 'right', for the pair on screen
  // The criteria this pair can be judged on. Until the first pair is dealt,
  // the ones the page shows anyway (scripts/pages.mjs).
  let offered = judgeRows.filter((row) => !row.hidden).map((row) => row.dataset.criterion);
  let stored = {}; // the picks the server has for it
  let judged = null; // the matchup those belong to, once its vote is in
  let saving = 0;

  const checkBox = document.getElementById('check');
  let matchup = null;
  let pass = null; // the bot check, while one is running
  let names = null; // model names, once revealed
  let failures = 0;
  let loupeSide = 'left';

  const state = () => root.dataset.state;
  function setState(value) {
    root.dataset.state = value;
    for (const button of votes) button.disabled = value !== 'ready';
    ballot.hidden = !['loading', 'ready', 'sending'].includes(value);
    after.hidden = value !== 'revealed';
    judge.hidden = !['loading', 'ready', 'sending', 'revealed'].includes(value);
    for (const button of judgeButtons) button.disabled = !['ready', 'revealed'].includes(value);
    if (['empty', 'finished', 'failed'].includes(value)) unfit();
  }

  /** Tags each plate with how it was judged; no outcome clears them. */
  function mark(outcome) {
    if (outcome) root.dataset.outcome = outcome;
    else delete root.dataset.outcome;
    for (const side of ['left', 'right']) {
      const text = VERDICTS[outcome]?.[side];
      verdicts[side].hidden = !text;
      if (text) verdicts[side].querySelector('.verdict-text').textContent = text;
    }
  }

  /* Judging by criterion --------------------------------------------------- */

  /** Every criterion the pair can be judged on is back on the page, unanswered. */
  function openJudge() {
    picks = {};
    for (const row of judgeRows) {
      delete row.dataset.pick;
      row.hidden = !offered.includes(row.dataset.criterion);
    }
    judgeUndo.hidden = true;
    judgeNote.textContent = JUDGE_NOTE;
  }

  /** A new pair: nothing picked, and only the criteria it can be judged on. */
  function resetJudge(criteria = []) {
    offered = criteria;
    stored = {};
    judged = null;
    openJudge();
  }

  /** What has changed since the server last heard: a pick taken back goes as null. */
  function unsaved() {
    const changes = {};
    for (const id of new Set([...Object.keys(picks), ...Object.keys(stored)])) {
      if (picks[id] !== stored[id]) changes[id] = picks[id] ?? null;
    }
    return changes;
  }

  /** Sends the picks made or changed since the vote. Nothing is sent before it: they go in with the vote. */
  async function saveJudge({ leaving = false } = {}) {
    clearTimeout(saving);
    const changes = unsaved();
    if (!judged || !Object.keys(changes).length) return;
    const body = JSON.stringify({ matchup: judged, picks: changes });
    stored = { ...picks };
    try {
      const response = await fetch('/api/criteria', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body, keepalive: true });
      if (!leaving) judgeNote.textContent = response.ok ? 'Saved with your vote.' : 'That one didn’t save. Your vote is in.';
    } catch {
      if (!leaving) judgeNote.textContent = 'That one didn’t save. Your vote is in.';
    }
  }

  const GONE_MS = 200; // how long an answered line takes to fade (src/styles.css)
  const saveSoon = () => {
    if (!judged) return;
    clearTimeout(saving);
    saving = setTimeout(saveJudge, 500);
  };
  judgeUndo.addEventListener('click', () => {
    openJudge();
    saveSoon(); // answers already sent are taken back
  });
  judge.addEventListener('click', (event) => {
    const button = event.target.closest?.('.judge-pick');
    if (!button || button.disabled) return;
    const row = button.closest('.judge-row');
    if (row.dataset.pick) return;
    picks[row.dataset.criterion] = button.value;
    row.dataset.pick = button.value;
    // An answered line goes, and the ones still open close up behind it.
    setTimeout(() => {
      if (row.dataset.pick) row.hidden = true;
    }, GONE_MS);
    judgeUndo.hidden = false;
    const open = judgeRows.filter((r) => !r.hidden && !r.dataset.pick);
    const count = Object.keys(picks).length;
    judgeNote.textContent = `${open.length ? `${count} answered` : 'All answered'}${judged ? '.' : '. They go in with your vote.'}`;
    // A keyboard pick moves on to the next line; after a click the keys go back to voting.
    if (event.detail === 0) {
      const after = open.find((r) => judgeRows.indexOf(r) > judgeRows.indexOf(row)) ?? open[0];
      (after?.querySelector(`.judge-pick[value="${button.value}"]`) ?? judgeUndo).focus();
    } else button.blur();
    saveSoon();
  });
  addEventListener('pagehide', () => saveJudge({ leaving: true }));

  /* SVG code, once the models are shown --------------------------------- */

  /** Shows a drawing's SVG code in place of the picture, or the picture again. */
  async function showCode(side, on) {
    codes[side].closest('.plate').classList.toggle('is-code', on);
    codes[side].hidden = !on;
    codeSwitches[side].checked = on;
    if (!on) return;
    const url = images[side].src;
    if (!texts.has(url)) {
      codes[side].textContent = 'Loading the code.';
      try {
        // Same address as the picture, so it usually comes from the browser's cache.
        const response = await fetch(url);
        texts.set(url, response.ok ? await response.text() : 'The code didn’t load.');
      } catch {
        texts.set(url, 'The code didn’t load.');
      }
    }
    if (images[side].src === url && codeSwitches[side].checked) codes[side].textContent = texts.get(url);
  }

  /* Sharing a drawing, once its model is shown ---------------------------- */

  const touch = matchMedia('(pointer: coarse)');

  /** Hands the drawing's link to the phone's share sheet, or copies it. */
  async function share(side) {
    const path = shares?.[side];
    if (!path) return;
    const link = new URL(path, location.origin).href;
    const button = shareButtons[side];
    // The preview's pictures (one for X, one for everywhere else) are drawn the
    // first time they are asked for, which can take a few seconds: ask now, so
    // they are ready when the link is pasted. That fills this visitor's nearest
    // Cloudflare location; /api/warm fills the one Discord reads from.
    const code = path.slice(3);
    for (const kind of ['', 'card/']) new Image().src = `/api/share/${kind}${code}.png`;
    fetch('/api/warm', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code }) }).catch(() => {});
    if (touch.matches && navigator.share) {
      // Closing the sheet without sharing rejects; nothing to say about that.
      return navigator.share({ title: names[side], url: link }).catch(() => {});
    }
    try {
      await navigator.clipboard.writeText(link);
      button.textContent = 'Link copied';
      setTimeout(() => (button.textContent = 'Share'), 1800);
    } catch {
      copyByHand(link);
    }
  }
  // Where the clipboard is off limits, the link is shown to be copied by hand.
  const copyByHand = (link) => window.prompt('Copy this link to share the SVG', link);

  /* Fitting the pair to the window ---------------------------------------- */

  // On a desktop the two drawings take all the height between the prompt and
  // the answers, and all the width, each in its own shape (styles.css reads
  // the sizes set here). A phone keeps the CSS layout: two squares side by side.
  const desktop = matchMedia('(min-width: 761px)');
  const bench = root.querySelector('.bench');
  let below = 0; // px from the bottom of the drawings to the bottom of the arena

  function unfit() {
    delete root.dataset.fit;
    for (const name of ['--col', '--row', '--wl', '--hl', '--wr', '--hr']) root.style.removeProperty(name);
  }

  function fit() {
    const shape = (side) => images[side].naturalWidth / images[side].naturalHeight;
    if (!desktop.matches || !(shape('left') > 0) || !(shape('right') > 0)) return unfit();
    const html = document.documentElement;
    const rem = parseFloat(getComputedStyle(html).fontSize);
    const style = getComputedStyle(root);
    const width = root.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
    const gap = parseFloat(getComputedStyle(bench).columnGap) || 0;
    // The prompt above wraps to the width chosen, which moves the drawings,
    // so settle it in a few passes.
    let row = -1;
    for (let pass = 0; pass < 4; pass += 1) {
      const top = bench.getBoundingClientRect().top;
      if (!ballot.hidden) {
        const drawn = root.dataset.fit === undefined ? images.left.closest('.plate').offsetHeight : parseFloat(root.style.getPropertyValue('--row'));
        below = ballot.getBoundingClientRect().bottom - (top + drawn) + parseFloat(style.paddingBottom);
      }
      const roomH = Math.max(9 * rem, html.clientHeight - top - below);
      const roomW = Math.max(8 * rem, (width - gap) / 2);
      const size = {};
      for (const side of ['left', 'right']) {
        const w = Math.floor(Math.min(roomW, roomH * shape(side)));
        size[side] = [w, Math.floor(w / shape(side))];
      }
      const next = Math.max(size.left[1], size.right[1]);
      root.style.setProperty('--col', `${Math.max(size.left[0], size.right[0])}px`);
      root.style.setProperty('--row', `${next}px`);
      root.style.setProperty('--wl', `${size.left[0]}px`);
      root.style.setProperty('--hl', `${size.left[1]}px`);
      root.style.setProperty('--wr', `${size.right[0]}px`);
      root.style.setProperty('--hr', `${size.right[1]}px`);
      root.dataset.fit = '';
      if (Math.abs(next - row) < 1) break;
      row = next;
    }
  }

  let fitting = 0;
  const refit = () => {
    cancelAnimationFrame(fitting);
    fitting = requestAnimationFrame(fit);
  };
  addEventListener('resize', refit);
  desktop.addEventListener('change', refit);
  document.fonts?.ready.then(refit);

  /* Status line ---------------------------------------------------------- */

  function quietButton(label, onClick) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'quiet-button';
    button.textContent = label;
    button.addEventListener('click', onClick);
    return button;
  }

  function say(text, ...actions) {
    status.replaceChildren(text, ...actions.flatMap((a) => [' ', a]));
  }

  /* The bot check -------------------------------------------------------- */

  // Started as soon as the server asks, so it has usually finished by the
  // time the visitor has looked at the pair and made up their mind.
  function startCheck(sitekey) {
    if (!pass) {
      pass = earnPass(checkBox, sitekey).finally(() => {
        pass = null;
      });
      pass.catch(() => {}); // a failure is reported when a vote needs the pass
    }
    return pass;
  }

  async function sendVote(outcome) {
    const ballot = { matchup: matchup.id, outcome, ...(Object.keys(picks).length ? { picks: { ...picks } } : {}) };
    const checking = async (check) => {
      say('Checking you’re not a robot…');
      await check;
      say('');
    };
    if (pass) await checking(pass);
    try {
      return await api('/api/votes', ballot);
    } catch (error) {
      // No pass yet, or it ran out: earn one and send the vote again, once.
      if (error.code !== 'check' || !error.data?.check) throw error;
      await checking(startCheck(error.data.check));
      return api('/api/votes', ballot);
    }
  }

  /* Dealing -------------------------------------------------------------- */

  function loadImage(img, src) {
    return new Promise((resolve, reject) => {
      img.onload = resolve;
      img.onerror = reject;
      img.src = src;
    });
  }

  async function deal() {
    if (state() === 'sending') return;
    saveJudge({ leaving: true });
    // The last pair's lines stay up, unanswered and switched off, while the
    // next pair is dealt: emptying them would close the page up under the
    // answers, and it would jump back down when the new pair's lines came.
    resetJudge(offered);
    setState('loading');
    mark(null);
    names = null;
    shares = null;
    texts.clear();
    for (const side of ['left', 'right']) {
      identities[side].hidden = true;
      showCode(side, false);
    }
    say('');

    try {
      const data = await api('/api/matchup');
      if (!data.matchup) return nothingToDeal(data.reason);
      await Promise.all([loadImage(images.left, data.matchup.left), loadImage(images.right, data.matchup.right)]);
      matchup = data.matchup;
      failures = 0;
      if (data.check) startCheck(data.check);
    } catch (error) {
      if (error instanceof ApiError) {
        setState('failed');
        prompt.textContent = error.code === 'slow_down' ? 'Give it a minute.' : 'The Battle Room didn’t load.';
        return say(error.message, quietButton('Try again', deal));
      }
      // A drawing that won't render: quietly deal a different pair.
      failures += 1;
      if (failures < 3) return deal();
      setState('failed');
      prompt.textContent = 'The SVGs didn’t load.';
      return say('Check your connection, then try again.', quietButton('Try again', deal));
    }

    prompt.textContent = matchup.prompt;
    resetJudge(matchup.criteria);
    fit();
    setState('ready');
  }

  function nothingToDeal(reason) {
    setState(reason === 'finished' ? 'finished' : 'empty');
    if (reason === 'finished') {
      prompt.textContent = 'You’ve judged every pair.';
      say('');
    } else if (reason === 'paused') {
      // Switched off on our side (RUNBOOK.md); nothing the visitor did.
      prompt.textContent = 'Voting is paused.';
      say('We’re working on something. Check back in a little while.');
    } else {
      prompt.textContent = 'No SVGs to compare yet.';
      say('');
    }
    const links = document.createElement('span');
    links.className = 'status-links';
    for (const [href, label] of [['/leaderboard', 'See the leaderboard'], ['/partners', 'Enter a model']]) {
      const a = document.createElement('a');
      a.className = 'home-link';
      a.href = href;
      a.textContent = label;
      links.append(a);
    }
    status.append(links);
  }

  /* Voting --------------------------------------------------------------- */

  async function vote(outcome) {
    if (state() !== 'ready') return;
    setState('sending');
    mark(outcome);
    try {
      const sent = { ...picks };
      const result = await sendVote(outcome);
      // The picks made so far went in with the vote; later ones are sent as they are made.
      stored = sent;
      judged = matchup.id;
      if (Object.keys(sent).length) judgeNote.textContent = 'Saved with your vote.';
      reveal(result);
      if (Object.keys(unsaved()).length) saveJudge();
    } catch (error) {
      mark(null);
      if (error.code === 'expired') {
        say(error.message);
        setState('loading');
        return setTimeout(deal, 1400);
      }
      setState('ready');
      say(error.message, quietButton('Skip this pair', deal));
    }
  }

  function reveal(result) {
    names = { left: result.left.model.name, right: result.right.model.name };
    shares = { left: result.left.share, right: result.right.share };
    mark(result.outcome);
    for (const side of ['left', 'right']) {
      shareButtons[side].textContent = 'Share';
      shareButtons[side].hidden = !shares[side];
      const box = identities[side];
      const model = box.querySelector('.identity-model');
      model.textContent = names[side];
      model.title = names[side]; // the whole name, where a phone cuts it short
      markPrerelease(model, result[side].model.prerelease);
      const note = box.querySelector('.identity-note');
      note.textContent = prereleaseNote();
      note.hidden = !result[side].model.prerelease;
      // A drawing that came from an X post shows the post; its author is the credit.
      showPost(box.querySelector('.identity-post'), result[side].post);
      showCredit(box.querySelector('.identity-credit'), result[side].post ? null : result[side].credit, result[side].signed);
      box.hidden = false;
    }
    setState('revealed');
    say('');
    next.focus({ preventScroll: true });
  }

  /* Enlarged view -------------------------------------------------------- */

  function showInLoupe(side) {
    loupeSide = side;
    loupeImage.src = images[side].src;
    loupeImage.alt = `SVG ${LETTER[side]}, enlarged`;
    loupeName.textContent = names ? `${LETTER[side]}: ${names[side]}` : `SVG ${LETTER[side]}`;
    loupeFlip.textContent = `Show ${LETTER[OTHER[side]]}`;
  }

  for (const button of root.querySelectorAll('[data-enlarge]')) {
    button.addEventListener('click', () => {
      if (!matchup || state() === 'loading') return;
      showInLoupe(button.dataset.enlarge);
      loupe.showModal();
    });
  }
  loupeFlip.addEventListener('click', () => showInLoupe(OTHER[loupeSide]));
  for (const side of ['left', 'right']) codeSwitches[side].addEventListener('change', () => showCode(side, codeSwitches[side].checked));
  for (const side of ['left', 'right']) shareButtons[side].addEventListener('click', () => share(side));
  document.getElementById('loupe-close').addEventListener('click', () => loupe.close());
  loupe.addEventListener('click', (event) => {
    if (event.target === loupe) loupe.close();
  });

  /* Wiring --------------------------------------------------------------- */

  for (const button of votes) {
    // Skip sits with the votes but deals a new pair without casting one.
    // Hovering a vote previews it on the plates (styles.css).
    button.addEventListener('click', () => ('skip' in button.dataset ? state() === 'ready' && deal() : vote(button.dataset.outcome)));
  }
  next.addEventListener('click', deal);

  document.addEventListener('keydown', (event) => {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
    // On a criterion's buttons Enter and Space are theirs; the letter keys still vote.
    const radio = event.target.closest?.('.judge button');
    if (radio ? key.length > 1 || key === ' ' : event.target.closest?.('input, textarea, select')) return;

    if (loupe.open) {
      if (key === 'ArrowLeft' || key === 'ArrowRight') {
        event.preventDefault();
        showInLoupe(OTHER[loupeSide]);
      }
      return;
    }
    if (VOTE_KEYS[key] && state() === 'ready') {
      event.preventDefault();
      return vote(VOTE_KEYS[key]);
    }
    if (key === SKIP_KEY && state() === 'ready') {
      event.preventDefault();
      return deal();
    }
    // Space on a focused button already presses it.
    if ((key === ' ' || key === 'n') && state() === 'revealed' && !(key === ' ' && event.target.closest?.('button, a'))) {
      event.preventDefault();
      deal();
    }
  });

  deal();
}
