// The tool-using harness's own parts: the request it sends, and the loop
// that runs a model's commands. The adapters have their own test files.

import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { instruction, prompts, retiredPrompts, secondInstruction } from '../bench.config.mjs';
import { budgetClock, budgetLine, budgetWatchdog, draw, resultText } from '../harness/loop.mjs';
import { estimate } from '../harness/prices.mjs';
import { cutOff, firstRequest, limits, noCommand, request, secondRequest, tool } from '../harness/request.mjs';
import { IMAGE } from '../harness/sandbox.mjs';
import { ProviderError } from '../src/model-apis.js';

const usage = { input: 100, output: 20, cached: 60, reasoning: 5 };
const reply = (calls, more = {}) => ({ calls, text: '', ended: calls.length ? 'calls' : 'complete', id: 'r', servedModel: 'fake-1', usage, raw: {}, ...more });

/** A model that says what it is scripted to, and keeps what it is told. */
function scripted(turns) {
  const told = [];
  let next = 0;
  return {
    told,
    conversation: {
      ask: async () => {
        const turn = turns[next++];
        if (turn instanceof Error) throw turn;
        return turn ?? reply([]);
      },
      answer: (results) => told.push(results),
      say: (text) => told.push(text),
      close: async () => {},
    },
  };
}

/** A sandbox where `submit` hands in and `view` shows one picture. */
function fakeSandbox() {
  const ran = [];
  return {
    ran,
    run: async (command) => {
      ran.push(command);
      return { code: 0, output: `ran ${command}\n`, timedOut: false, images: command.startsWith('view') ? [{ mime: 'image/png', data: 'AAAA' }] : [], submitted: command === 'submit' };
    },
    read: async () => '<svg xmlns="http://www.w3.org/2000/svg"/>',
  };
}

test('the request repeats the plain request up to how the drawing is shown', () => {
  const plain = instruction('A fox');
  const shared = plain.slice(0, plain.indexOf('Everything you write'));
  assert.ok(shared.includes('How it will be shown:'));
  assert.ok(request('A fox').startsWith(shared), 'the first three blocks are the plain request word for word');
});

test('version 1 of the request is kept word for word, as the logs have it', { skip: 'reads drawings/ from the private repository; the drawings are published as a dataset instead' }, () => {
  const log = JSON.parse(readFileSync(new URL('../drawings/superseded/jellyfish/gpt-6.2-astra.harness-v1.json', import.meta.url), 'utf8'));
  assert.equal(log.harness.version, 1);
  assert.equal(firstRequest('Three jellyfish glowing in deep water'), log.request);
  assert.ok(firstRequest('A fox').startsWith(secondInstruction('A fox').slice(0, secondInstruction('A fox').indexOf('Everything you write'))), 'version 1 shared its first blocks with the plain request of its day');
});

test('version 2 of the request is kept word for word, as the logs have it', { skip: 'reads drawings/ from the private repository; the drawings are published as a dataset instead' }, (t) => {
  const dir = new URL('../drawings/log/', import.meta.url);
  const logs = readdirSync(dir).flatMap((p) => readdirSync(new URL(`${p}/`, dir)).map((f) => new URL(`${p}/${f}`, dir)));
  const v2 = logs.map((f) => JSON.parse(readFileSync(f, 'utf8'))).filter((log) => log.harness?.version === 2 && log.prompt !== 'probe');
  if (!v2.length) return t.skip('no version 2 drawing is in drawings/log yet');
  const text = [...prompts, ...retiredPrompts].find((p) => p.id === v2[0].prompt)?.text;
  assert.equal(secondRequest(text), v2[0].request);
});

test('the request names every command the sandbox installs', () => {
  const dockerfile = readFileSync(new URL('../harness/Dockerfile', import.meta.url), 'utf8');
  const names = dockerfile.match(/for name in ([a-z ]+); do ln -s \/opt\/vb\/tools\.py/)[1].trim().split(/\s+/);
  assert.ok(names.length >= 8);
  const text = request('A fox');
  for (const name of names) assert.ok(text.includes(`\`${name}`), `the request mentions \`${name}\``);
  assert.match(dockerfile, new RegExp(`-t ${IMAGE.replace(/[.:]/g, '\\$&')} `), 'the build command in the Dockerfile makes the image the harness uses');
});

test('the request states the budget it is given and the tool takes a command', () => {
  const text = request('A fox', { ...limits, replies: 7, minutes: 9, commandSeconds: 11 });
  assert.match(text, /You have 7 replies and 9 minutes in all/);
  assert.match(text, /stopped after 11 seconds/);
  assert.deepEqual(tool.parameters.required, ['command']);
});

test('a result shows the exit code, the output and what is used of the budget', () => {
  const text = resultText({ code: 2, output: 'no such file', timedOut: false }, 'reply 3 of 30, minute 4 of 60', limits);
  assert.equal(text, 'exit code 2\nno such file\n[reply 3 of 30, minute 4 of 60]');
  assert.match(resultText({ code: 124, output: '', timedOut: true }, 'x', limits), /^stopped after 120 seconds\n\[x\]$/);
});

test('long output is cut to its start and end', () => {
  const text = resultText({ code: 0, output: 'a'.repeat(6000) + 'b'.repeat(6000), timedOut: false }, 'x', limits);
  assert.ok(text.length < 10_400);
  assert.match(text, /2000 characters left out/);
  assert.ok(text.includes('a'.repeat(5000)) && text.includes('b'.repeat(5000)));
});

test('the budget line counts minutes from the start and stops at the limit', () => {
  assert.equal(budgetLine(3, 0, limits, 4.5 * 60000), `reply 3 of ${limits.replies}, minute 4 of ${limits.minutes}`);
  assert.equal(budgetLine(limits.replies, 0, limits, 999 * 60000), `reply ${limits.replies} of ${limits.replies}, minute ${limits.minutes} of ${limits.minutes}`);
});

test('a run ends when the drawing is submitted, and later calls in that reply are not run', async () => {
  const { conversation, told } = scripted([
    reply([{ id: 'a', command: 'view drawing.svg' }]),
    reply([{ id: 'b', command: 'submit' }, { id: 'c', command: 'echo too late' }]),
  ]);
  const sandbox = fakeSandbox();
  const result = await draw({ conversation, sandbox, limits });
  assert.equal(result.exit, 'submitted');
  assert.equal(result.replies, 2);
  assert.equal(result.looks, 1);
  assert.deepEqual(sandbox.ran, ['view drawing.svg', 'submit']);
  assert.equal(told.length, 1, 'nothing is sent back after the submit');
  assert.deepEqual(told[0][0].images, [{ mime: 'image/png', data: 'AAAA' }]);
  assert.match(told[0][0].text, new RegExp(`\\[reply 1 of ${limits.replies}, minute 0 of ${limits.minutes}\\]$`));
  assert.deepEqual(result.usage, { input: 200, output: 40, cached: 120, reasoning: 10, cost: null });
  assert.equal(result.transcript.at(-1).results[1].text, 'Not run: the drawing was already submitted.');
  assert.equal(result.svg, '<svg xmlns="http://www.w3.org/2000/svg"/>');
});

test('a run ends when its replies are spent, keeping the file as it stands', async () => {
  const { conversation } = scripted(Array.from({ length: 5 }, (_, i) => reply([{ id: `c${i}`, command: 'true' }])));
  const result = await draw({ conversation, sandbox: fakeSandbox(), limits: { ...limits, replies: 3 } });
  assert.equal(result.exit, 'replies');
  assert.equal(result.replies, 3);
  assert.ok(result.svg);
});

test('a run ends when its time is spent', async () => {
  const { conversation } = scripted([reply([{ id: 'a', command: 'true' }])]);
  const result = await draw({ conversation, sandbox: fakeSandbox(), limits: { ...limits, minutes: 0 } });
  assert.equal(result.exit, 'time');
  assert.equal(result.replies, 0);
});

test('a reply with no command is told so, and three in a row end the run', async () => {
  const { conversation, told } = scripted([reply([]), reply([], { ended: 'truncated' }), reply([{ id: 'a', command: 'true' }]), reply([]), reply([]), reply([])]);
  const result = await draw({ conversation, sandbox: fakeSandbox(), limits });
  assert.equal(result.exit, 'no-commands');
  assert.equal(result.replies, 6);
  assert.deepEqual(told.filter((t) => typeof t === 'string'), [noCommand, cutOff, noCommand, noCommand]);
});

test('a call that could not be read is answered with the reason, not run', async () => {
  const { conversation, told } = scripted([reply([{ id: 'a', error: 'The arguments were not JSON.' }, { id: 'b', command: 'submit' }])]);
  const sandbox = fakeSandbox();
  const result = await draw({ conversation, sandbox, limits });
  assert.deepEqual(sandbox.ran, ['submit']);
  assert.match(result.transcript.at(-1).results[0].text, new RegExp(`^The arguments were not JSON\\.\\n\\[reply 1 of ${limits.replies}`));
  assert.equal(told.length, 0);
});

test('a refusal ends the run', async () => {
  const { conversation } = scripted([reply([], { ended: 'refused' })]);
  assert.equal((await draw({ conversation, sandbox: fakeSandbox(), limits })).exit, 'refused');
});

test('a dropped reply is asked for again; a fatal error or a third failure is not', async () => {
  const dropped = () => new ProviderError('the connection dropped');
  const twice = scripted([dropped(), dropped(), reply([{ id: 'a', command: 'submit' }])]);
  assert.equal((await draw({ conversation: twice.conversation, sandbox: fakeSandbox(), limits })).exit, 'submitted');

  const thrice = scripted([dropped(), dropped(), dropped()]);
  await assert.rejects(draw({ conversation: thrice.conversation, sandbox: fakeSandbox(), limits }), ProviderError);

  const fatal = scripted([new ProviderError('bad key', { fatal: true }), reply([{ id: 'a', command: 'submit' }])]);
  await assert.rejects(draw({ conversation: fatal.conversation, sandbox: fakeSandbox(), limits }), /bad key/);
});

test('a cost is worked out from list prices, with cached input at a tenth', () => {
  assert.equal(estimate('claude-sonnet-5-5', { input: 1_000_000, output: 100_000, cached: 500_000 }), 2.1);
  assert.equal(estimate('some-model-without-a-price', usage), null);
});

test('animation is welcome where the subject moves, in the plain request and with tools alike', () => {
  for (const text of [instruction('A fox'), request('A fox')]) {
    assert.match(text, /Animation is welcome where the subject has motion of its own/);
    assert.doesNotMatch(text, /no scripts, animation or links/);
  }
  assert.match(secondInstruction('A fox'), /As a still image in a browser's <img> tag: no scripts, animation or links/, 'the 16 to 18 November words are kept as they were');
  assert.match(request('A fox'), /`frames drawing\.svg`/);
});

test('version 4 gives three hours, and versions 1 to 3 had one', async () => {
  const { HARNESS, firstLimits, thirdLimits } = await import('../harness/request.mjs');
  assert.equal(HARNESS.version, 4);
  assert.equal(limits.minutes, 180);
  assert.equal(thirdLimits.minutes, 60);
  assert.equal(firstLimits.minutes, 60);
  assert.match(request('A fox'), /You have 40 replies and 180 minutes in all/);
  assert.match(secondRequest('A fox'), /You have 40 replies and 60 minutes in all/);
});

test('the budget clock leaves out the machine asleep, retried requests and rate-limit waits', () => {
  let wall = 1_000_000;
  let mono = 0;
  // Real mode is what spots a suspend: wall time runs on while the monotonic clock stands still.
  const clock = budgetClock({ now: () => wall, monotonic: () => mono });
  wall += 5 * 60000;
  mono += 5 * 60000;
  assert.equal(clock.elapsed(), 5 * 60000);
  clock.add('retry', 60000);
  assert.equal(clock.elapsed(), 4 * 60000);
  const resume = clock.pause('limit');
  wall += 10 * 60000;
  mono += 10 * 60000;
  assert.equal(clock.elapsed(), 4 * 60000, 'an open pause holds the clock');
  resume();
  resume();
  wall += 60000;
  mono += 60000;
  assert.equal(clock.elapsed(), 5 * 60000);
  assert.deepEqual(clock.pausedSeconds(), { retry: 60, limit: 600 });
  assert.equal(clock.wallSeconds(), 16 * 60);
});

test('the budget clock spots a suspend when the wall clock runs ahead of the monotonic one', () => {
  const realNow = Date.now;
  let wall = realNow();
  let mono = 0;
  Date.now = () => wall;
  try {
    const clock = budgetClock({ monotonic: () => mono, ticker: false });
    wall += 14 * 60000;
    mono += 14 * 60000;
    wall += 10 * 3600_000; // asleep: only the wall clock moves
    assert.equal(Math.round(clock.elapsed() / 60000), 14);
    assert.deepEqual(clock.pausedSeconds(), { suspended: 36000 });
    clock.stop();
  } finally {
    Date.now = realNow;
  }
});

test('a stand-in clock is the monotonic one too: a jump in it is time spent', () => {
  let now = 0;
  const clock = budgetClock({ now: () => now });
  now = 61 * 60000;
  assert.equal(clock.elapsed(), 61 * 60000);
  assert.equal(clock.pausedSeconds(), null);
});

test('the watchdog waits out paused time before it fires', async () => {
  let now = 0;
  const clock = budgetClock({ now: () => now });
  let fired = 0;
  const resume = clock.pause('retry');
  now = 10;
  const cancel = budgetWatchdog(clock, 5, () => (fired += 1));
  await new Promise((done) => setTimeout(done, 120));
  assert.equal(fired, 0, 'all ten were paused');
  resume();
  now = 16;
  await new Promise((done) => setTimeout(done, 120));
  cancel();
  assert.equal(fired, 1, 'six counted since the pause ended');
  budgetWatchdog(clock, 5, () => (fired += 1));
  assert.equal(fired, 2, 'already over: it fires at once');
});

test('a reply lost to a dropped connection is asked again and its time not counted', async () => {
  let now = 0;
  let asks = 0;
  const conversation = {
    async ask() {
      asks += 1;
      now += 10 * 60000;
      if (asks === 1) throw new ProviderError('connection reset');
      return { calls: [{ id: 'a', command: 'submit' }], text: '', ended: 'calls', usage: {} };
    },
    answer() {},
    say() {},
  };
  const clock = budgetClock({ now: () => now });
  const result = await draw({ conversation, sandbox: fakeSandbox(), limits, clock });
  assert.equal(result.exit, 'submitted');
  assert.equal(result.seconds, 600);
  assert.deepEqual(result.pausedSeconds, { retry: 600 });
  assert.equal(result.wallSeconds, 1200);
});
