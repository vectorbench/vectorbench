// One adapter per kind of API, each turning the harness's conversation into
// that API's requests: the provider's own address, effort field and output
// cap, as bench.config.mjs and src/model-apis.js give them for plain runs.
//
// Every adapter exports `open(options)` and returns a conversation.
//
// options:
//   url, headers            where to ask and the key's headers (from the preset)
//   model, effort, maxOutputTokens
//   extraBody               the preset's own fields, merged into every request
//   background, stream, asMessages, statusUrl   the preset's options for its style
//   text                    the request (harness/request.mjs), the first user message
//   tool                    { name, description, parameters } (JSON Schema): the one tool
//
// conversation:
//   ask()            sends what is pending and returns the model's reply:
//                      { calls, text, ended, id, servedModel, usage, raw }
//                    calls: one per tool call, in order: { id, command }, or
//                      { id, error } when the arguments can't be read (the
//                      loop answers that call with the error).
//                    ended: 'calls' (it called the tool), 'complete' (it
//                      stopped without), 'refused', or 'truncated' (it hit
//                      its output cap).
//                    usage: { input, output, cached, reasoning, cost? } in
//                      tokens; `input` includes `cached`; leave `cost` out
//                      unless the provider reports dollars.
//                    raw: the provider's reply as received, for the record.
//                    A failed request throws ProviderError and changes
//                    nothing: ask() can be called again.
//   answer(results)  the results of the last reply's calls, one per call in
//                    order: { id, text, images: [{ mime, data }] } (data is
//                    base64). The model must receive the images as images.
//   say(text)        a plain user message (after a reply with no tool call).
//   close()          async; deletes anything the provider stored. Never throws.
//
// Every request is streamed or run in the background: a connection that
// carries nothing for about a minute is closed on the way, and a top-effort
// reply can think for many minutes.

import { authHeaders, merge, presets } from '../../src/model-apis.js';
import * as chat from './chat.mjs';
import * as interactions from './interactions.mjs';
import * as messages from './messages.mjs';
import * as responses from './responses.mjs';

const styles = { chat, interactions, messages, responses };

// Routes only the harness uses, not in src/model-apis.js `presets`. Used with
// scripts/harness.mjs --via <id>, and only for the models each was checked
// for (VIA_CHECKED).
//
// The public copy has none.
const harnessPresets = [];
export const VIA_CHECKED = {};
/** What a route charges against the maker's list price. */
export const PRICE_RATIO = {};
const allPresets = [...presets, ...harnessPresets];

/** The environment variable that holds the key for each adapter in bench.config.mjs. */
export const KEYS = { anthropic: 'ANTHROPIC_API_KEY', openai: 'OPENAI_API_KEY', gemini: 'GEMINI_API_KEY', xai: 'XAI_API_KEY', openrouter: 'OPENROUTER_API_KEY' };
export const keyOf = (model) => KEYS[model.via] ?? KEYS[model.via.split('-')[0]];

/** Opens a conversation with a model from bench.config.mjs. */
export function open(model, { effort = model.effort, maxOutputTokens, text, tool, extraBody, key = process.env[keyOf(model)] }) {
  const preset = allPresets.find((p) => p.id === model.via);
  if (!preset || !styles[preset.style]) throw new Error(`The harness has no adapter for "${model.via}".`);
  const { style, auth, label, id, via, effortIn, ...options } = preset;
  // A Gemini model behind a chat gateway takes its thinking level in Google's own field, not `reasoning_effort`.
  if (effortIn === 'google' && effort) options.extraBody = merge(options.extraBody ?? {}, { extra_body: { google: { thinking_config: { thinking_level: effort } } } });
  // A caller's fields go over the preset's, merged the way the adapters merge them into the request.
  if (extraBody) options.extraBody = merge(options.extraBody ?? {}, extraBody);
  return {
    route: { via: model.via, style, url: preset.url },
    ...styles[style].open({ ...options, headers: authHeaders(auth, key, style), model: model.model, effort: effortIn ? undefined : effort, maxOutputTokens, text, tool }),
  };
}

/** Which API style a model is asked in: responses, messages, chat or interactions. */
open.styleOf = (model) => allPresets.find((p) => p.id === model.via)?.style;
