// List prices in dollars per million tokens, for the summary line and the
// log when a provider doesn't report what a run cost (OpenRouter does). An
// estimate: cached input is taken at a tenth of the input price, and
// Anthropic's surcharge for writing to its cache is left out. Prices as
// LiteLLM listed them on 16 November 2026; Claude Haiku 5.5 from Anthropic's
// list and the GPT-6.1 and 6.2 models from OpenAI's (credits at 25 to the
// dollar), 18 November 2026; GPT-6 Luna from the Codex rate card, 30 November.
const PRICES = {
  'claude-fable-5-2': { input: 8, output: 40 },
  'claude-opus-5-5': { input: 4, output: 20 },
  'claude-sonnet-5-5': { input: 2, output: 10 },
  'claude-haiku-5-5': { input: 0.1, output: 0.5 },
  'gemini-4-carbon': { input: 2, output: 10 },
  'gemini-4-hydrogen': { input: 1.5, output: 7.5 },
  // The reseller's base rate for it (19 Dec 2026): Google had published no price yet.
  'gemini-helium': { input: 1.5, output: 7.5 },
  'gpt-6-astra': { input: 10, output: 50 },
  'gpt-6.1-sol': { input: 2, output: 10 },
  'gpt-6.1-terra': { input: 1, output: 5 },
  'gpt-6-luna': { input: 0.1, output: 0.5 },
  'gpt-6.2-sol': { input: 2, output: 10 },
  'gpt-6.2-astra': { input: 8, output: 40 },
  'grok-4-7': { input: 2, output: 6 },
};

/** Dollars for `usage` ({ input, output, cached }, input including cached), or null if the model's price isn't known. */
export function estimate(modelId, usage) {
  const price = PRICES[modelId];
  if (!price) return null;
  const fresh = Math.max(0, usage.input - usage.cached);
  return Math.round(((fresh * price.input + usage.cached * price.input * 0.1 + usage.output * price.output) / 1e6) * 10000) / 10000;
}
