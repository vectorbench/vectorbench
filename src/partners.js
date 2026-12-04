// The partners page (worker/index.js, /api/partners/*).
//
// /partners: copy the instructions for an agent; sign in with Discord or
// Google; then one form: who to credit, the model, and the zip of drawings
// the agent made, sent one request per drawing. The first send records the
// credit (the "application" we decide on); the drawings wait for review. A
// partner key, for sending from a script, is offered once approved.

import { api, count } from './api.js';
import { unzip } from './unzip.js';

const PROVIDER_NAMES = { google: 'Google', discord: 'Discord' };
// Set as someone leaves to sign in, so the page can take them back to the form.
const SIGNING_IN = 'vb-partners-signin';

const $ = (id) => document.getElementById(id);

const fail = (box, text) => {
  box.textContent = text;
  box.hidden = !text;
};

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

// Storage can be switched off, or throw in a private window.
const session = {
  get(name) {
    try {
      return sessionStorage.getItem(name) ?? '';
    } catch {
      return '';
    }
  },
  set(name, value) {
    try {
      if (value) sessionStorage.setItem(name, value);
      else sessionStorage.removeItem(name);
    } catch {}
  },
};

/** Copies `text`, saying so on the button; without a clipboard, selects `from` to copy by hand. */
async function copy(button, text, from) {
  try {
    await navigator.clipboard.writeText(text);
    button.textContent = 'Copied';
    setTimeout(() => (button.textContent = 'Copy'), 2000);
  } catch {
    getSelection().selectAllChildren(from);
  }
}

const MAX_SVG_BYTES = 200 * 1024;
const RESULT_WORDS = { ready: 'Ready', sending: 'Sending', sent: 'Sent', duplicate: 'Already sent', refused: 'Refused' };

export async function mountPartners() {
  const root = document.querySelector('main.partners');
  const error = $('partner-error');
  const desk = $('desk');
  const handle = desk.elements.creditHandle;

  let me = null;
  let application = null;

  $('prompt-copy').addEventListener('click', ({ currentTarget }) => copy(currentTarget, $('partner-prompt').textContent, $('partner-prompt')));

  /** Shows one part: signin, status (sending is off for them), or the desk. */
  function show(state) {
    root.dataset.state = state;
    $('partner-signin').hidden = state !== 'signin';
    $('partner-who').hidden = state === 'signin' || state === 'loading';
    $('partner-status').hidden = state !== 'status';
    desk.hidden = state !== 'desk';
    $('script').hidden = state !== 'desk' || application?.status !== 'approved';
  }

  function showSignIn(providers) {
    let offered = 0;
    for (const provider of Object.keys(PROVIDER_NAMES)) {
      $(`partner-${provider}`).hidden = !providers[provider];
      if (providers[provider]) offered += 1;
    }
    $('partner-none').hidden = offered > 0;
    show('signin');
  }

  for (const provider of Object.keys(PROVIDER_NAMES)) {
    $(`partner-${provider}`).addEventListener('click', () => session.set(SIGNING_IN, '1'));
  }

  /* Who to credit ------------------------------------------------------------ */

  const platform = () => desk.elements.creditPlatform.value;
  // Someone signed in with Discord is credited as that account.
  const ownDiscord = () => platform() === 'discord' && me.provider === 'discord';
  // Once we've decided on someone their credit is settled.
  const settled = () => Boolean(application) && application.status !== 'pending';

  function syncCredit() {
    const own = ownDiscord();
    $('partner-handle-field').hidden = own;
    $('partner-own-discord').hidden = !own;
    if (own) $('partner-own-discord').textContent = `Your SVGs will be credited to ${me.discordHandle} on Discord.`;
    $('partner-handle-label').textContent = platform() === 'x' ? 'X handle' : 'Discord username';
    handle.placeholder = platform() === 'x' ? 'vectorbench' : 'vector.bench';
  }

  function fillCredit() {
    desk.elements.creditPlatform.value = application?.creditPlatform ?? (me.provider === 'discord' ? 'discord' : 'x');
    handle.value = application && !(application.creditPlatform === 'discord' && me.provider === 'discord') ? application.creditHandle : '';
    for (const control of [...desk.elements.creditPlatform, handle]) control.disabled = settled();
    syncCredit();
  }

  for (const radio of desk.elements.creditPlatform) radio.addEventListener('change', syncCredit);

  /** Records who to credit, the first time and whenever it changes before we've decided. Throws what the server said. */
  async function saveCredit() {
    if (settled()) return;
    const credit = { creditPlatform: platform(), creditHandle: ownDiscord() ? '' : handle.value.trim() };
    const same = application && application.creditPlatform === credit.creditPlatform && (ownDiscord() || application.creditHandle === credit.creditHandle.replace(/^@/, ''));
    if (same) return;
    application = (await api('/api/partners/apply', { ...credit, setup: application?.setup ?? '', links: application?.links ?? '' })).application;
  }

  /** Sending is off for them: declined, or suspended. */
  function showStatus() {
    const title = $('partner-status-title');
    const text = $('partner-status-text');
    $('partner-contact').hidden = application.status !== 'suspended';
    if (application.status === 'suspended') {
      title.textContent = 'On hold';
      text.textContent = 'Sending is switched off for you for now. Email us if you’d like to talk about it.';
    } else {
      title.textContent = 'Not this time';
      text.textContent = 'Thank you for sending SVGs. We aren’t able to take you on as a partner at the moment.';
    }
    show('status');
  }

  $('partner-signout').addEventListener('click', async () => {
    try {
      await api('/api/auth/signout', {});
    } catch {}
    load();
  });

  /* The desk: sending drawings ------------------------------------------------ */

  const modelBox = desk.elements.model;
  const sendError = $('send-error');
  let mine = null; // /api/partners/me
  let rows = []; // one per drawing chosen
  let sending = false;
  let stopped = false;

  const sentFor = (model) => new Set((mine.sent.find((set) => set.model === model)?.drawings ?? []).map((d) => d.prompt));

  /** "12 of 27 sent for GPT-6 Astra", under the Send button. */
  function drawSent() {
    const lines = mine.sent
      .map((set) => [mine.models.find((m) => m.id === set.model)?.name ?? set.model, set.drawings])
      .map(([name, drawings]) => {
        const live = drawings.filter((d) => d.status === 'live').length;
        return `${name}: ${count(drawings.length)} of ${count(mine.prompts.length)} sent${live ? `, ${count(live)} live` : ''}`;
      });
    $('sent-so-far').hidden = !lines.length;
    $('sent-so-far').textContent = lines.length ? `So far: ${lines.join('; ')}.` : '';
  }

  async function openDesk() {
    try {
      mine = await api('/api/partners/me');
    } catch (problem) {
      if (problem.status === 401) return load();
      fail(error, problem.message);
      return show('loading');
    }
    const chosen = modelBox.value;
    modelBox.replaceChildren(
      el('option', '', 'Choose the model'),
      ...mine.models.map((model) => {
        const option = el('option', '', model.name);
        option.value = model.id;
        return option;
      }),
    );
    modelBox.firstChild.value = '';
    modelBox.value = mine.models.some((m) => m.id === chosen) ? chosen : '';
    fillCredit();
    drawSent();
    drawRows();
    show('desk');
  }

  /**
   * Turns what was chosen (zips, SVG files) into one row per prompt. A
   * drawing is matched to its prompt by its file name, whatever folder it is
   * in; anything that can't be matched is listed, not sent.
   */
  async function choose(files) {
    if (sending) return;
    fail(sendError, '');
    const found = [];
    const unmatched = [];
    for (const file of files) {
      if (/\.zip$/i.test(file.name)) {
        try {
          for (const inside of await unzip(file)) found.push({ name: inside.name, size: inside.size, text: () => inside.text() });
        } catch (problem) {
          unmatched.push([file.name, problem.message]);
        }
      } else {
        found.push({ name: file.webkitRelativePath || file.name, size: file.size, text: () => file.text() });
      }
    }
    const ids = new Map(mine.prompts.map((prompt) => [prompt.id, prompt]));
    const byPrompt = new Map();
    // What `vectorbench draw` adds for each drawing made on GitHub: the record of its run, and GitHub's signature.
    const proofs = new Map();
    for (const file of found) {
      const base = file.name.split('/').pop();
      if (base.startsWith('.') || file.name.startsWith('__MACOSX/')) continue; // what a Mac adds to a zip
      const part = /(?:^|\/)(?:runs\/([^/]+)\.json|attestations\/([^/]+)\.sigstore\.json)$/.exec(file.name);
      if (part) {
        const id = (part[1] ?? part[2]).toLowerCase();
        proofs.set(id, { ...proofs.get(id), [part[1] ? 'record' : 'bundle']: file });
        continue;
      }
      const svg = /^(?:\d+[-_])?(.+)\.svg$/i.exec(base);
      if (!svg) {
        if (!/\.(txt|log|json|jsonl|md|csv)$/i.test(base)) unmatched.push([file.name, 'not an .svg']);
        continue;
      }
      const prompt = ids.get(svg[1].toLowerCase());
      if (!prompt) unmatched.push([file.name, 'no prompt has this name']);
      else if (byPrompt.has(prompt.id)) unmatched.push([file.name, 'a second SVG for this prompt']);
      else if (file.size > MAX_SVG_BYTES) unmatched.push([file.name, 'over 200 KB']);
      else byPrompt.set(prompt.id, { prompt, file, result: 'ready', message: '', final: false });
    }
    for (const [id, row] of byPrompt) {
      const proof = proofs.get(id);
      if (proof?.record && proof.bundle) row.proof = proof;
    }
    // In the order of the prompts.
    rows = mine.prompts.map((prompt) => byPrompt.get(prompt.id)).filter(Boolean);
    // A signed run says which model it asked: choose it, so it needn't be picked by hand.
    const first = rows.find((row) => row.proof);
    if (first) {
      try {
        const asked = JSON.parse(await first.proof.record.text()).model?.id;
        if ([...modelBox.options].some((option) => option.value === asked && !option.disabled)) modelBox.value = asked;
      } catch {}
    }
    $('upload-unmatched').hidden = !unmatched.length;
    $('upload-unmatched-list').replaceChildren(
      ...unmatched.map(([name, why]) => {
        const item = el('li');
        item.append(el('code', '', name), ` ${why}`);
        return item;
      }),
    );
    const missing = mine.prompts.length - rows.length;
    $('upload-summary').textContent = !rows.length
      ? 'No SVGs found in that. Each SVG has to be named after its prompt.'
      : missing
        ? `${count(rows.length)} of ${count(mine.prompts.length)} prompts found. You can send these now and the rest later.`
        : `All ${count(rows.length)} prompts found.`;
    matchRows();
  }

  /** Before sending: prompts already in for the chosen model are marked, not sent. */
  function matchRows() {
    const taken = modelBox.value ? sentFor(modelBox.value) : new Set();
    for (const row of rows) {
      if (row.final) continue;
      const already = taken.has(row.prompt.id);
      row.result = already ? 'duplicate' : 'ready';
      row.message = already ? 'Already sent for this model. The first answer stands.' : '';
    }
    drawRows();
  }

  function drawRows() {
    const list = $('upload-list');
    list.hidden = !rows.length;
    list.replaceChildren(
      ...rows.map((row) => {
        const item = el('li', 'upload-row');
        item.dataset.result = row.result;
        const what = el('div', 'upload-what');
        const files = el('p', 'upload-files');
        files.append(el('code', '', row.file.name.split('/').pop()));
        if (row.proof) files.append(' ', el('span', 'upload-signed', 'Signed on GitHub'));
        what.append(files, el('p', 'upload-prompt', row.prompt.text));
        item.append(what, el('p', 'upload-result', RESULT_WORDS[row.result]));
        if (row.message) item.append(el('p', 'upload-message', row.message));
        return item;
      }),
    );
    const waiting = rows.filter((row) => row.result === 'ready').length;
    const go = $('send-go');
    go.disabled = !waiting || sending;
    go.textContent = waiting ? `Send ${count(waiting)} ${waiting === 1 ? 'SVG' : 'SVGs'}` : 'Send';
    $('send-stop').hidden = !sending;
  }

  const picker = $('send-files');
  picker.addEventListener('change', async () => {
    await choose([...picker.files]);
    picker.value = ''; // so choosing the same file again still counts
  });
  const drop = $('send-drop');
  for (const type of ['dragenter', 'dragover']) {
    drop.addEventListener(type, (event) => {
      event.preventDefault();
      drop.dataset.over = '';
    });
  }
  for (const type of ['dragleave', 'drop']) drop.addEventListener(type, () => delete drop.dataset.over);
  drop.addEventListener('drop', (event) => {
    event.preventDefault();
    choose([...event.dataTransfer.files]);
  });
  modelBox.addEventListener('change', matchRows);

  $('send-stop').addEventListener('click', () => {
    stopped = true;
    $('send-stop').disabled = true;
  });

  desk.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (sending) return;
    fail(sendError, '');
    const about = { model: modelBox.value, madeWith: desk.elements.madeWith.value.trim(), openData: desk.elements.openData.checked };
    if (!about.model) {
      fail(sendError, 'Choose the model that made these SVGs.');
      return modelBox.focus();
    }
    if (!settled() && !ownDiscord() && !handle.value.trim()) {
      fail(sendError, platform() === 'x' ? 'Enter the X handle to credit your SVGs to.' : 'Enter the Discord username to credit your SVGs to.');
      return handle.focus();
    }
    $('send-go').disabled = true;
    try {
      await saveCredit();
    } catch (problem) {
      if (problem.status === 401) return load();
      if (problem.code === 'decided' && problem.data?.application) application = problem.data.application;
      else {
        fail(sendError, problem.message);
        drawRows();
        return problem.code === 'credit' ? handle.focus() : undefined;
      }
      if (!['approved', 'pending'].includes(application.status)) return showStatus();
    }
    sending = true;
    stopped = false;
    for (const control of [modelBox, desk.elements.madeWith, picker, handle, ...desk.elements.creditPlatform]) control.disabled = true;
    $('send-stop').disabled = false;
    $('upload-summary').textContent = '';
    drawRows();

    let halt = '';
    let signedOut = false;
    let sentNow = 0;
    for (const row of rows) {
      if (stopped) break;
      if (row.result !== 'ready') continue;
      row.result = 'sending';
      drawRows();
      try {
        // With its record and signature, the site reads the model and the reasoning setting from the run itself.
        const proof = row.proof ? { record: await row.proof.record.text(), attestation: JSON.parse(await row.proof.bundle.text()) } : {};
        await api('/api/partners/drawings', { ...about, ...proof, prompt: row.prompt.id, svg: await row.file.text() });
        Object.assign(row, { result: 'sent', message: 'Waiting for review.', final: true });
        sentNow += 1;
      } catch (problem) {
        // Signed out, the day's limit is reached, or there's no connection:
        // the rest would fail the same way, so they wait.
        if (problem.status === 401 || problem.status === 403 || problem.code === 'slow_down' || problem.status === 0) {
          row.result = 'ready';
          halt = problem.message;
          signedOut = problem.status === 401 || problem.status === 403;
          break;
        }
        // The model or the setting was refused: nothing was wrong with this drawing.
        if (['model', 'madeWith'].includes(problem.code)) {
          row.result = 'ready';
          halt = problem.message;
          break;
        }
        Object.assign(row, { result: problem.code === 'duplicate' ? 'duplicate' : 'refused', message: problem.message, final: true });
      } finally {
        drawRows();
      }
    }

    sending = false;
    for (const control of [modelBox, desk.elements.madeWith, picker]) control.disabled = false;
    fillCredit();
    for (const row of rows) if (row.result === 'sending') row.result = 'ready';
    const tally = (result) => rows.filter((row) => row.result === result).length;
    const parts = [
      tally('sent') && `${count(tally('sent'))} sent`,
      tally('duplicate') && `${count(tally('duplicate'))} already in`,
      tally('refused') && `${count(tally('refused'))} refused`,
      tally('ready') && `${count(tally('ready'))} not sent yet`,
    ].filter(Boolean);
    const thanks = sentNow && application?.status === 'pending' ? ' Thanks. We look through every set ourselves, and your SVGs go live once we have.' : '';
    $('upload-summary').textContent = parts.length ? `${parts.join(', ')}.${thanks}` : '';
    fail(sendError, halt);
    drawRows();
    if (signedOut) return load();
    // The counts, from the server's own record.
    try {
      mine = await api('/api/partners/me');
      drawSent();
    } catch {}
  });

  /* A key, for sending from a script ---------------------------------------- */

  $('partner-get').addEventListener('click', async ({ currentTarget }) => {
    fail($('partner-key-error'), '');
    currentTarget.disabled = true;
    try {
      const { key } = await api('/api/partners/key', {});
      $('partner-key').textContent = key;
      $('partner-key-box').hidden = false;
      $('partner-copy').textContent = 'Copy';
      currentTarget.textContent = 'Get a new partner key';
    } catch (problem) {
      if (problem.status === 401) return load();
      fail($('partner-key-error'), problem.message);
    } finally {
      currentTarget.disabled = false;
    }
  });

  $('partner-copy').addEventListener('click', ({ currentTarget }) => copy(currentTarget, $('partner-key').textContent, $('partner-key')));

  /* Loading ---------------------------------------------------------------- */

  async function load() {
    try {
      const state = await api('/api/partners/apply');
      me = state.me;
      application = state.application;
      if (!me) return showSignIn(state.providers);
      const address = me.email && me.name && me.name !== me.email ? ` (${me.email})` : '';
      $('partner-me').textContent = `Signed in with ${PROVIDER_NAMES[me.provider]} as ${me.name ?? me.email ?? me.discordHandle ?? 'you'}${address}.`;
      if (application && !['approved', 'pending'].includes(application.status)) return showStatus();
      await openDesk();
    } catch (problem) {
      fail(error, problem.message);
      show('loading');
    }
  }

  // A sign-in that didn't finish comes back with this in the address.
  const failed = location.hash === '#signin-failed';
  if (failed) {
    history.replaceState(null, '', location.pathname);
    fail(error, 'Signing in didn’t work, and nothing was saved. Try again, or use the other way to sign in.');
  }
  await load();
  // Back from signing in: take them to where they left.
  if (failed || session.get(SIGNING_IN)) {
    session.set(SIGNING_IN, '');
    $('send').scrollIntoView();
  }
}
