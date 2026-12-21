// The benchmark itself: what the models are asked to draw, and which models
// are asked. `npm run generate` reads this; so do the site's pages and the
// partner kit, so partners give a model the same words we do.

/**
 * The whole request a model receives for one prompt. Nothing else is sent:
 * no system prompt, so a producer pasting it into a chat app asks exactly
 * what we ask. It's the same for every model and every prompt. It asks for
 * the model's best, says how the drawing will be judged and shown, and warns
 * that a cut-off answer counts as nothing, which is fair to all and spares
 * the models that think longest at their top setting.
 *
 * In use for drawings made from 18 November 2026, when animation was first
 * welcomed for subjects that move. Drawings made from 16 November were
 * asked with `secondInstruction`, and before then with `firstInstruction`;
 * their logs record the exact words.
 */
export const instruction = (prompt) => `Draw this as an SVG: ${prompt}

This drawing is your entry in VectorBench, a blind contest between AI models. People will see it next to another model's drawing of the same subject, without being told which model made which, and vote for the better one. Make it as good as you possibly can. Go all out.

What wins votes:
- It shows exactly what was asked. Every part of the request is there and correct: the subject, what it is doing, and any number, time, words or arrangement the request names.
- It is beautifully made: a strong composition that fills the frame, a setting that suits the subject, a deliberate colour palette, and depth, light and shadow, with gradients and texture where they help.
- It holds up when looked at closely: true proportions, anatomy and mechanics, and fine detail that rewards a second look.

How it will be shown:
- In a square frame, anywhere from a phone thumbnail to most of a screen. Give it a square viewBox (for example 0 0 1024 1024) and make it read well at every size.
- In a browser's <img> tag: no scripts or links, and nothing loaded from outside the file. Draw with vector shapes only, not embedded bitmaps. For any words, use a generic font family such as sans-serif or serif.
- Animation is welcome where the subject has motion of its own: wings beating, water rippling, smoke rising, light pulsing, something turning. SVG animation plays in the <img> tag: SMIL elements such as <animate> and <animateTransform>, or CSS animation in a <style> element. Make it a smooth, seamless loop, animate transforms and opacity rather than filters so it plays smoothly on a phone, and keep every moment a complete picture, the first included. A subject with no motion of its own is better left still.

Everything you write, including any thinking before the answer, has to fit within your output limit, and an SVG that gets cut off counts as no drawing. Leave room to write the whole file.

Reply with only the SVG code, from <svg to </svg>.`;

/** The request from 16 to 18 November 2026: drawings were asked to be still. */
export const secondInstruction = (prompt) => `Draw this as an SVG: ${prompt}

This drawing is your entry in VectorBench, a blind contest between AI models. People will see it next to another model's drawing of the same subject, without being told which model made which, and vote for the better one. Make it as good as you possibly can. Go all out.

What wins votes:
- It shows exactly what was asked. Every part of the request is there and correct: the subject, what it is doing, and any number, time, words or arrangement the request names.
- It is beautifully made: a strong composition that fills the frame, a setting that suits the subject, a deliberate colour palette, and depth, light and shadow, with gradients and texture where they help.
- It holds up when looked at closely: true proportions, anatomy and mechanics, and fine detail that rewards a second look.

How it will be shown:
- In a square frame, anywhere from a phone thumbnail to most of a screen. Give it a square viewBox (for example 0 0 1024 1024) and make it read well at every size.
- As a still image in a browser's <img> tag: no scripts, animation or links, and nothing loaded from outside the file. Draw with vector shapes only, not embedded bitmaps. For any words, use a generic font family such as sans-serif or serif.

Everything you write, including any thinking before the answer, has to fit within your output limit, and an SVG that gets cut off counts as no drawing. Leave room to write the whole file.

Reply with only the SVG code, from <svg to </svg>.`;

/** The request as it read until 16 November 2026. */
export const firstInstruction = (prompt) => `Create an SVG of the following: ${prompt}\n\nReply with only the SVG code.`;

// Room for the answer plus the reasoning the model does first, which at
// maximum effort can run past 30K tokens for one drawing. Each model gets
// the most its API allows, up to this; an answer that runs into its cap is
// logged as cut off.
export const maxOutputTokens = 128000;

// `id` is permanent (it names files and database rows); the text can't change
// once drawings exist for it, or old and new drawings would answer different
// questions. To reword a prompt, retire it and add a new one.
export const prompts = [
  { id: 'pelican-bicycle', text: 'A pelican riding a bicycle' },
  { id: 'lighthouse', text: 'A lighthouse on a rocky headland at night' },
  { id: 'bonsai', text: 'A bonsai tree in a ceramic pot' },
  { id: 'octopus-tea', text: 'An octopus pouring a cup of tea' },
  { id: 'sleeping-fox', text: 'A fox curled up asleep in the snow' },
  { id: 'chess-knight', text: 'A chess knight' },
  { id: 'balloon', text: 'A hot-air balloon drifting over hills' },
  { id: 'skyline', text: 'A city skyline reflected in a river at dusk' },
  { id: 'bakery-logo', text: 'A logo for a bakery called Crumb' },
  { id: 'dragon-tower', text: 'A dragon coiled around a stone tower' },
  // Added 16 November 2026, first asked with the fuller request: things
  // that can be counted or checked, diagrams and lettering, as well as
  // animals, machines and scenes.
  { id: 'hummingbird', text: 'A hummingbird drinking from a red flower' },
  { id: 'chessboard', text: 'A chessboard set up for the start of a game' },
  { id: 'steam-train', text: 'A steam locomotive crossing a stone viaduct' },
  { id: 'jellyfish', text: 'Three jellyfish glowing in deep water' },
  { id: 'treehouse', text: 'A treehouse with a rope ladder in an old oak tree' },
  { id: 'tiger-face', text: 'A tiger’s face, close up' },
  // Added 18 November 2026 by the owner's choice: subjects people already
  // test new models with on X, so a visitor can hold ours against the ones
  // they've seen. The Xbox 360 controller is the most common of them. Real,
  // well-known products, checkable against the real thing: the controllers'
  // stick and button layout and the colors and symbols on their face
  // buttons; the Game Boy's power light, screen and Start/Select; the
  // cube's 3×3 faces, its six colors and the one solved face; the
  // unicorn's single horn and its weight on two hind legs.
  { id: 'xbox-controller', text: 'An Xbox 360 controller, seen from above' },
  { id: 'playstation-controller', text: 'A PlayStation 5 DualSense controller, seen from above' },
  { id: 'game-boy', text: 'An original Nintendo Game Boy, switched on, seen from the front' },
  { id: 'rubiks-cube', text: 'A Rubik’s Cube with one face solved, seen from a corner' },
  { id: 'unicorn', text: 'A unicorn rearing up on its hind legs' },
];

// Taken out on 17 November 2026, by the owner's choice: no new drawings are
// asked for, and `npm run arena -- prompt off <id>` keeps them out of the
// arena. Their drawings and logs stay under drawings/ and their votes stay
// in the record.
export const retiredPrompts = [
  { id: 'road-bike', text: 'A road bicycle seen from the side' },
  { id: 'wall-clock', text: 'A wall clock showing twenty to four' },
  { id: 'subway-map', text: 'A subway map with three lines and one interchange station' },
  { id: 'weather-icons', text: 'A set of four weather icons: sun, cloud, rain and snow' },
  // 17 November 2026, by the owner's choice when the old prompts were redrawn
  // with tools: the less common subjects, and the ones most models drew worst
  // or ran out of room on.
  { id: 'cutaway-house', text: 'An isometric cutaway of a two-story house' },
  { id: 'handshake', text: 'Two hands shaking' },
  { id: 'espresso-machine', text: 'An espresso machine pulling a shot' },
  { id: 'typewriter', text: 'A vintage typewriter' },
  { id: 'moon-guitar', text: 'An astronaut playing a guitar on the moon' },
  // 19 November 2026, by the owner's choice: taken out of the site, the
  // partner kit and the redraw queues.
  { id: 'monarch', text: 'A monarch butterfly with its wings open' },
  { id: 'piano-keys', text: 'Two octaves of a piano keyboard, seen from above' },
  { id: 'tea-flowchart', text: 'A flowchart for making a cup of tea, with one yes/no decision' },
  { id: 'honey-label', text: 'A label for a jar of honey from a farm called Larkspur' },
  // Taken out on the owner's instruction, the same way as the rest: no new
  // drawings are asked for, and the drawings and votes stay in the record.
  { id: 'solar-system', text: 'The eight planets of the solar system in order from the Sun' },
  { id: 'pulsar', text: 'A pulsar in space: a spinning neutron star with its magnetic field lines and a beam of light from each pole' },
];

// `id`, `name` and `provider` are what the leaderboard shows. `via` picks the
// adapter in scripts/providers.mjs and `model` is the id that API expects.
//
// Every model runs at the highest reasoning setting its API offers
// (`effort`), because the leaderboard compares each model at its best,
// unless that setting can't finish a drawing: Opus 5.5 at max ran past the
// 128K output cap on most prompts, so it is asked at xhigh (16 Nov 2026; its
// cut-off max answers are kept in drawings/superseded/). Sonnet 5.5 followed
// the same day: at max it was cut off on 12 of the first 20 prompts and on
// every one of the 8 new prompts it reached, so it too is asked at xhigh, and
// its cut-off answers are kept the same way. The site shows each drawing's
// effort next to the model's name.
//
// The lineup is the frontier: every public model whose score at that
// setting is within FRONTIER_MARGIN points of the leader's on the
// Artificial Analysis Intelligence Index. Recheck the index monthly and
// when a model launches; models that fall out stay on the leaderboard
// with the drawings they have, they just aren't asked for new ones. A model
// switched off with `arena -- model off` is not shown anywhere.
// Scores below are from the live v5.0.1 leaderboard on 16 November 2026
// (leader: Claude Fable 5.2 at 64.6, so the cutoff is 54.6). Nothing has
// entered the margin since the 14 November snapshot.
//
// Beyond the frontier, the owner added the strongest model from each US lab
// that has a public API (16 Nov 2026): Claude Sonnet 5.5, Gemini 4 Hydrogen,
// Grok 4.7 and Meta's Muse Spark 1.3. They are asked the same way, at their
// own highest setting.
//
// The same day the rule was widened to every lab: the strongest model from
// each lab not yet in the lineup, if a stranger can call it through a public
// API and it scores at least as high as the weakest model already here
// (Grok 4.7, 35.5). That added Moonshot's Kimi K3.1 Pro and Alibaba's Qwen4
// Max, which was released that day. Both were taken out again on 30 November
// 2026 (retiredModels).
// Taken out of the lineup on 17 November 2026 by the owner's choice: they
// drew too far below the rest to be worth a place in the benchmark (Grok 4.7
// was one of them until 6 December 2026; see `models`). No new
// drawings are asked for, and `npm run arena -- model off <id>` takes them off
// the site entirely (leaderboard and model pages too). Their drawings, logs
// and votes stay in the record.
export const retiredModels = [
  // Meta has no public API of its own; OpenRouter passes `reasoning.effort` on.
  { id: 'muse-spark-1-3', name: 'Muse Spark 1.3', provider: 'Meta', via: 'openrouter', model: 'meta/muse-spark-1.3', effort: 'max' }, // 37 on 14 Nov; since marked deprecated by the index and unscored
  // Taken out on 30 November 2026, by the owner's choice: off the arena and
  // the site (`arena -- model off`). Their drawings (harness v1), logs and
  // votes stay in the record, and src/model-apis.js keeps the OpenRouter
  // presets held to each maker's endpoint.
  // Moonshot `reasoning_effort`: low | high | max. The weights are open, so
  // OpenRouter is held to Moonshot's own endpoint (see the preset).
  { id: 'kimi-k3-1-pro', name: 'Kimi K3.1 Pro', provider: 'Moonshot AI', via: 'openrouter-moonshot', model: 'moonshotai/kimi-k3.1-pro', effort: 'max' }, // 46.5 (16 Nov 2026)
  // Alibaba `reasoning_effort`: low | high | xhigh (max is read as xhigh).
  // Held to Alibaba's endpoint too: a reseller appeared on OpenRouter the
  // day it launched. Its first 28 drawings were asked through plain
  // OpenRouter and each was served by Alibaba (checked by response id).
  { id: 'qwen4-max', name: 'Qwen4 Max', provider: 'Alibaba', via: 'openrouter-alibaba', model: 'qwen/qwen4-max', effort: 'xhigh' }, // 42.9 (16 Nov 2026)
];

// Being drawn (harness v3, on the ChatGPT plan through Codex) before they
// join the lineup, by the owner's choice on 30 November 2026: what is left of
// each week's Codex usage once GPT-6.2 Astra and the Sols reach 80% of it,
// GPT-6 Luna first (it joined `models` the same day, once its 23 were drawn),
// then GPT-6.1 Terra (it joined `models` on 1 December 2026, once the week's
// share was used). scripts/harness.mjs draws these as well as `models`;
// nothing on the site names them until they move there.
export const upcomingModels = [];

export const FRONTIER_MARGIN = 10;
export const models = [
  // Anthropic `output_config.effort`: low | medium | high | xhigh | max.
  { id: 'claude-fable-5-2', name: 'Claude Fable 5.2', provider: 'Anthropic', via: 'anthropic', model: 'claude-fable-5-2', effort: 'max' }, // 64.6
  { id: 'claude-opus-5-5', name: 'Claude Opus 5.5', provider: 'Anthropic', via: 'anthropic', model: 'claude-opus-5-5', effort: 'xhigh' }, // 59.1

  // Google `thinking_level`: Carbon goes up to high (only Hydrogen has xhigh).
  // Output is capped at 64K tokens on Gemini 4.
  { id: 'gemini-4-carbon', name: 'Gemini 4 Carbon', provider: 'Google', via: 'gemini', model: 'gemini-4-carbon', effort: 'high', maxOutputTokens: 65536 }, // 60.0

  // OpenAI `reasoning.effort`: low | medium | high | xhigh | max.
  { id: 'gpt-6-astra', name: 'GPT-6 Astra', provider: 'OpenAI', via: 'openai', model: 'gpt-6-astra', effort: 'max' }, // 56.9
  { id: 'gpt-6.1-sol', name: 'GPT-6.1 Sol', provider: 'OpenAI', via: 'openai', model: 'gpt-6.1-sol', effort: 'max' }, // 54.6
  // Added by the owner on 18 November 2026, the day they reached the API
  // (both take effort max).
  { id: 'gpt-6.2-sol', name: 'GPT-6.2 Sol', provider: 'OpenAI', via: 'openai', model: 'gpt-6.2-sol', effort: 'max' },
  { id: 'gpt-6.2-astra', name: 'GPT-6.2 Astra', provider: 'OpenAI', via: 'openai', model: 'gpt-6.2-astra', effort: 'max' },
  // Added by the owner on 11 December 2026, the day it reached the API and
  // Codex (effort max). Its first drawing was asked on the API, on his word;
  // the rest are drawn through Codex on the ChatGPT plan.
  { id: 'gpt-6.3-astra', name: 'GPT-6.3 Astra', provider: 'OpenAI', via: 'openai', model: 'gpt-6.3-astra', effort: 'max' },
  // Added by the owner on 20 December 2026, two days after its release: 55 at
  // xhigh on the Artificial Analysis Intelligence Index v5.1 (18 Dec), level
  // with Claude Opus 5.5. Its API takes `thinking_level` max, which thought
  // about as long as xhigh in our tests. Its 21 harness-v4 drawings were asked
  // on the owner's word through a paid reseller of the makers' APIs (its
  // route is in harness/adapters, Chat Completions): the one exception to
  // drawing on plans only. A new prompt draws it only on his word.
  { id: 'gemini-helium', name: 'Gemini Helium', provider: 'Google', via: 'gemini', model: 'gemini-helium', effort: 'max', maxOutputTokens: 65536 },

  // Added by name, outside the margin.
  { id: 'claude-sonnet-5-5', name: 'Claude Sonnet 5.5', provider: 'Anthropic', via: 'anthropic', model: 'claude-sonnet-5-5', effort: 'xhigh' }, // 54.5
  { id: 'gemini-4-hydrogen', name: 'Gemini 4 Hydrogen', provider: 'Google', via: 'gemini', model: 'gemini-4-hydrogen', effort: 'xhigh', maxOutputTokens: 65536 }, // 53.9


  // Added by the owner on 18 November 2026, outside the margin: Anthropic's
  // current Haiku. It draws with tools from the start, with harness version
  // 2, which the rest of the lineup moves to next, through Claude Code on the
  // Claude subscription like the other Claude models.
  { id: 'claude-haiku-5-5', name: 'Claude Haiku 5.5', provider: 'Anthropic', via: 'anthropic', model: 'claude-haiku-5-5', effort: 'max' }, // 36.5

  // Added by the owner on 30 November 2026. Drawn with harness version 3 from
  // the start, through Codex on the ChatGPT plan, like the other GPT models.
  { id: 'gpt-6-luna', name: 'GPT-6 Luna', provider: 'OpenAI', via: 'openai', model: 'gpt-6-luna', effort: 'max' },

  // First added on 18 November 2026 and taken out the same day; its 27
  // harness-v2 drawings and their votes stay in the record, retired. Joined
  // again from 30 November 2026 onward by the owner's choice, drawn on harness
  // v3 through Codex on the ChatGPT plan at max; its v3 drawings go live as
  // each week's Codex share is used.
  { id: 'gpt-6.1-terra', name: 'GPT-6.1 Terra', provider: 'OpenAI', via: 'openai', model: 'gpt-6.1-terra', effort: 'max' }, // 51.3

  // Taken out on 17 November 2026 for its plain-request drawings, and back by
  // the owner's choice on 6 December 2026, drawn with harness version 3 on
  // the Grok plan through Grok Build (`--grok-build`), like the GPT models
  // through Codex. Its earlier drawings stay retired.
  // xAI `reasoning.effort`: low | medium | high | xhigh (max is refused).
  { id: 'grok-4-7', name: 'Grok 4.7', provider: 'xAI', via: 'xai', model: 'grok-4.7', effort: 'xhigh' }, // 35.5
];

// A guest in the arena since 19 November 2026, by the owner's choice: Gemini 4
// Neon, drawn in Antigravity by @long_longVN on X, who sent nine of the first
// prompts' drawings (drawings/community/long_longVN/, added with `npm run
// arena -- import`). They meet every other model's drawings in the one pool,
// and the site shows them as "Gemini 4 Neon" with the credit. We don't ask it
// for drawings ourselves, so it is not in `models`.

// Outside the margin and not added (live leaderboard, 16 Nov 2026): Gemini 4
// Argon (50.4), Muse Wonder Full (50.1; no public price or endpoint), Muse
// Wonder (43.6; Meta is already represented, by a weaker model), Muse Ember
// (36.0). Claude Haiku 5.5 (36.5) was added by the owner on 18 November 2026,
// and GPT-6.1 Terra (51.3) added and retired the same day.
// Labs whose strongest model falls short of Grok 4.7's 35.5: Tencent (Hy4,
// 34.6), DeepSeek (V4.1 Flash 1017, 32.6), Z AI (GLM-5.3, 31.7), Thinking
// Machines (Inkling 2 Small, 30.6), Xiaomi (MiMo-V2.6-Pro, 29.9),
// InclusionAI (Ling 3.1 Flash, 29.6), MiniMax (M3.1 Flash, 29.1), StepFun
// (Step 5 Preview, 28.5), Mistral (Large 4, 26.1). Amazon's Nova and
// Microsoft's Phi models have no score on the index.

// What a voter can judge a pair on, one at a time, beside their vote (the
// Battle Room's "Which is better at each?"), and what the leaderboard's
// criteria chart is drawn from. Each is a quality a voter can see and that
// the sandbox gives a model a tool or a library to get right, so the chart
// shows which models use them well: placing parts from measurements in code
// (construction), 3D meshes drawn by vb3d with hidden surfaces removed (form),
// shading computed from the lights (light), coloraide's perceptual color
// (color), generated repetition and noise (texture), `view` at thumbnail size
// and `zoom` close up (scale), `check`, `zoom` and pathops (finish), and
// `frames` with timing worked out in code (motion). Whether a drawing shows
// what was asked is left to the vote itself.
//
// `id` is stored with each judgment, so renaming one takes a migration (as
// migrations/0033_criterion_color.sql did). `when: 'animated'` is only asked
// when at least one of the two SVGs moves. Until 6 December 2026 the list was
// request, accuracy, composition, color, light, detail, finish and motion.
export const criteria = [
  { id: 'construction', name: 'Precise construction', short: 'Construction', hint: 'Measured, not eyeballed: matching parts match, repeated parts line up, and parts that join really meet.' },
  { id: 'form', name: 'Solid form', short: 'Form', hint: 'Things have volume and one consistent perspective, and nearer parts hide the ones behind.' },
  { id: 'light', name: 'Light and shadow', short: 'Light', hint: 'Shading, highlights and cast shadows all agree on where the light comes from.' },
  { id: 'color', name: 'Color', short: 'Color', hint: 'A palette that hangs together, with smooth gradients and no muddy or banded blends.' },
  { id: 'texture', name: 'Texture and pattern', short: 'Texture', hint: 'Repeated parts such as scales, leaves or bricks each vary a little, and surface grain follows the form.' },
  { id: 'scale', name: 'Holds up at any size', short: 'Any size', hint: 'Clear as a thumbnail, and still crisp and detailed when you enlarge it.' },
  { id: 'finish', name: 'Clean geometry', short: 'Finish', hint: 'No stray shapes, gaps, bad overlaps or clipped parts, and any lettering is crisp.' },
  { id: 'motion', name: 'Motion', short: 'Motion', hint: 'Parts move on their own timing, not in lockstep, and the loop joins without a jump.', when: 'animated' },
];
