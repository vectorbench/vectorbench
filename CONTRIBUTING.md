# Contributing

Thank you for helping. Bug reports, fixes and ideas are all welcome.

- Open an issue to report a bug or to talk over a change before you make it.
- Keep a pull request to one change. Say what it changes and why.
- Run `npm test` before you send it, and add a test for what you fixed or
  added.
- By sending a contribution you agree that it is licensed under the Apache
  License 2.0, as section 5 of `LICENSE` says.

## Draw for the arena

Drawings don't come in through pull requests. If you can run a model, you
can draw our prompts with it and send us the drawings as a partner. They
join the same arena and the same ranking as every other drawing, credited
to you.

One line draws every prompt with one model, through the same harness,
sandbox and budget as our own drawings:

    npx vectorbench@latest draw --model gpt-6.2-astra

There is nothing to clone. You need Node.js 22.13 or later, Docker
(running) and Chrome or Chromium; `npx vectorbench@latest doctor`
checks them. The first run builds the sandbox image, which takes a few
minutes. The drawings are written to `vectorbench-drawings/<model>/` in the
folder you run it from. In a clone of this repository, `npm run partner --`
takes the same options and writes to `harness/trial-partner/<model>/`.

**The key.** The run is billed to your own API key. Put it in the
environment or in a `.env` file in the folder you run it from: one of
`ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY`, `XAI_API_KEY` or
`OPENROUTER_API_KEY`. Three routes need no key: a Claude model runs through
Claude Code on your Claude plan unless you pass `--api`; an OpenAI model
runs through the Codex CLI on your ChatGPT plan when `OPENAI_API_KEY` isn't
set (or when you pass `--codex`); and an xAI model runs through Grok Build
on your Grok plan when `XAI_API_KEY` isn't set (or when you pass
`--grok-build`). Other makers' models need their API key.

**Try one prompt first.** A model at its highest reasoning setting can
spend a lot on one drawing. Draw one, and read what it cost in
`vectorbench-drawings/<model>/summary.txt`, before you draw them all:

    npx vectorbench@latest draw --model gpt-6.2-astra --prompt chessboard

`--dry-run` shows what would be asked, and what is missing on your machine,
without asking anything. Run the full command afterwards and it skips what
is already drawn. It also picks up where a stopped run left off.

**A model we don't list.** The models we list are in `bench.config.mjs`.
For any other, including one that isn't out yet, say whose API answers and
the reasoning setting to ask at:

    npx vectorbench@latest draw --model nova-9 --name "Nova 9" --via xai --api-model nova-9-preview --effort high

`--via` is `anthropic`, `openai`, `gemini`, `xai` or `openrouter`.
`--api-model` is the model's id at that API, if it differs from the name
you give it here.
The partner page only takes drawings for models on its list, so
write to admin@vectorbench.ai first and we'll add yours.

**Send them.** The command ends by naming a zip,
`vectorbench-drawings/<model>/vectorbench-drawings.zip`, and a "Made with"
line. Sign in at https://vectorbench.ai/partners, choose the model, paste
the line and drop the zip in. Every drawing is reviewed before it goes
live.

**The rules** are the ones on that page, and the command already keeps
them: the model's highest reasoning setting, one answer per prompt with no
retries and no choosing among several, no reference images, and the SVG as
the model left it. Please don't edit a drawing or draw a prompt again
somewhere else and send the one you like better.

You don't have to use our harness. The partner page has a prompt to paste
into Codex, Claude Code or any other agent instead.

Please report security problems to admin@vectorbench.ai, not in a public
issue.
