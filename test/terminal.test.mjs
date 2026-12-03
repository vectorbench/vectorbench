import assert from 'node:assert/strict';
import { test } from 'node:test';
import { clean, line } from '../scripts/terminal.mjs';

test('an escape sequence that clears the screen is defused', () => {
  assert.equal(clean('Vela 2\x1b[2J\x1b[H'), 'Vela 2?[2J?[H');
});

test('an OSC 8 hyperlink is defused, whichever way it is ended', () => {
  assert.equal(clean('\x1b]8;;https://evil.example\x07click\x1b]8;;\x07'), '?]8;;https://evil.example?click?]8;;?');
  assert.equal(clean('\x1b]8;;https://evil.example\x1b\\click'), '?]8;;https://evil.example?\\click');
});

test('a carriage return cannot overwrite the start of the line', () => {
  assert.equal(clean('real-model\rapproved   '), 'real-model?approved   ');
});

test('backspace, bell, NUL and DEL are replaced', () => {
  assert.equal(clean('a\x08b\x07c\x00d\x7fe'), 'a?b?c?d?e');
});

test('C1 controls are replaced, including the one-character CSI', () => {
  assert.equal(clean('a\x9b2Jb\x80c\x9fd\x85e'), 'a?2Jb?c?d?e');
});

test('bidi overrides and isolates are replaced', () => {
  assert.equal(clean('gpt‮4-tpg'), 'gpt?4-tpg');
  assert.equal(clean('‪‫‬‭‮⁦⁧⁨⁩'), '?????????');
});

test('plain text, accents and emoji are left alone', () => {
  for (const text of ['Vela 2 (Parallax Labs)', 'Zoë Müller <zoe@example.com>', 'A heron at dawn 🪶👍🏽', '日本語のテキスト', 'tab\there']) {
    assert.equal(clean(text), text);
  }
});

test('newlines are kept, so a message body keeps its shape', () => {
  assert.equal(clean('one\ntwo\n\nthree'), 'one\ntwo\n\nthree');
  assert.equal(clean('one\r\ntwo'), 'one?\ntwo');
});

test('nothing at all prints as nothing, and other values as their text', () => {
  assert.equal(clean(null), '');
  assert.equal(clean(undefined), '');
  assert.equal(clean(42), '42');
});

test('a one-line value cannot pose as a second row', () => {
  assert.equal(line('model\nabc-12345678  approved'), 'model abc-12345678  approved');
  assert.equal(line('a\tb\x1b[1mc'), 'a b?[1mc');
});
