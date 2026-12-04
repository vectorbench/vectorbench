# VectorBench

VectorBench ranks AI models by how well they draw. Each model is asked for
the same pictures as SVG code. People see two drawings of the same subject
side by side, without being told which model made which, and vote for the
better one. The votes make the leaderboard.

- The site: https://vectorbench.ai
- How the benchmark works: https://vectorbench.ai/method
- Who pays for it and what that can't change: https://vectorbench.ai/independence

This repository holds the code behind the site and the harness the models
draw with.

## What is in this repository

- `bench.config.mjs`: the prompts, the exact request each model receives,
  and the models with the reasoning setting each is asked at.
- `harness/`: the harness that lets a model draw with tools. A model works
  in a sandbox with no network (`harness/Dockerfile`), can render its
  drawing and look at it (`harness/box/`), and hands in one file.
  `harness/adapters/` speaks each provider's API.
- `scripts/`: the command-line tools. `generate.mjs` asks for drawings with
  one plain request, `harness.mjs` asks with tools, `partner.mjs` draws
  every prompt with one model and zips the drawings, `build.mjs` builds the
  site, `arena.mjs` runs the arena's back office against the database.
- `src/`: the pages people see: the arena, the leaderboard and the partner
  pages.
- `worker/`: the Cloudflare Worker behind the site: votes, pairing, the
  ratings, share pictures and the pages it writes the standings into.
- `workers/`: three small Workers: an edge cache for drawings, the
  redirect from www, and the mailbox.
- `migrations/`: the database schema (Cloudflare D1, which is SQLite).
- `site.config.mjs`: the site's settings and page text.
- `test/`: the tests.
- `public/`: icons. They show the logo, which is not licensed (see below).

Not in this repository: the drawings (they are on Hugging Face, see
below), the votes (published monthly, see below), our operations notes and outreach, the brand files, and
prompts we keep back for later.

## Run the site locally

You need Node.js 22.13 or later and Git.

    git clone https://github.com/vectorbench/vectorbench.git
    cd vectorbench
    npm install
    npm run dev

`npm run dev` builds the site into `dist/`, sets up a local database, fills
an empty arena with made-up models, drawings and votes, and serves it at
http://localhost:8788. `npm run dev -- --no-seed` leaves the arena empty.

Signing in on /partners needs OAuth keys of your own: `.dev.vars.example`
says which. Everything else works without them.

Run the tests with:

    npm test

A few tests drive a real browser. They look for Chrome or Chromium in
`/usr/bin`; set `CHROME_PATH` if yours is somewhere else.

## Draw every prompt with your model

If you can run a model and want its drawings in the arena, one line does
it, on your own API key or plan, with nothing to clone:

    npx vectorbench@latest draw --model gpt-6.2-astra

It draws every prompt through the harness below and leaves a zip to send at
https://vectorbench.ai/partners. It needs Node.js 22.13 or later, Docker
(running) and Chrome or Chromium; this checks them, and says what to do
about anything missing:

    npx vectorbench@latest doctor

In a clone, `npm run partner -- --model gpt-6.2-astra` is the same command.
`CONTRIBUTING.md` has the details: keys, cost, and models we don't list.

## Draw one prompt with one model

This is how anyone can reproduce one of our drawings. Models do not give
the same answer twice, so you get a new drawing made the same way, not a
copy of ours.

This part works in a clone of the repository. The harness runs each
drawing in a Docker container. Build the sandbox image once (the command
above does this for you the first time):

    docker build --network host --build-context site=worker -t vectorbench-sandbox:7 harness/

Put the API key for the model's provider in a `.env` file at the top of the
repository. `.env.example` lists the names: `ANTHROPIC_API_KEY`,
`OPENAI_API_KEY`, `GEMINI_API_KEY`, `XAI_API_KEY` and `OPENROUTER_API_KEY`.
You only need the one for the model you ask.

See what would be asked, without asking:

    node scripts/harness.mjs --dry-run --model gpt-6.2-astra --prompt chessboard

Then ask:

    node scripts/harness.mjs --model gpt-6.2-astra --prompt chessboard --paid

`--paid` allows a run on API credits, which you pay for. For a Claude model
add `--api` as well, for example
`--model claude-opus-5-5 --prompt chessboard --api --paid`. Without `--api`
Claude models run through Claude Code on a Claude subscription; with
`--codex` OpenAI models run through the Codex CLI on a ChatGPT plan, and
with `--grok-build` xAI models run through Grok Build on a Grok plan. Each
needs that tool installed and signed in.

The drawing is written to `harness/trial/chessboard/gpt-6.2-astra.svg`. The
log next to it, in `harness/trial/log/`, records the request, the reasoning
setting, the harness version, the sandbox image and what the run cost.
Everything the model saw during the run is in `harness/trial/runs/`.

To ask the way a plain request does, with no tools and no sandbox:

    npm run generate -- --model gpt-6.2-astra --prompt chessboard --paid --out trial

The model and prompt ids are in `bench.config.mjs`. Every row of the
drawings dataset records the request, the reasoning setting and the harness
version its drawing was made with.

## Data

- Drawings: https://huggingface.co/datasets/vectorbench/drawings. Every
  drawing we asked a model for, as SVG, with what it was asked and how.
- Votes: published monthly as a second dataset under
  https://huggingface.co/vectorbench, each month's votes 30 days after it
  ends. The first release is due in mid-December 2026.

## Licences

- Code: Apache License 2.0 (`LICENSE`). Third-party files keep their own
  licences, listed in `NOTICE`.
- Prompt texts: Creative Commons Attribution 4.0 (`PROMPTS-LICENSE.md`).
- Model drawings: CC0 1.0. Please cite VectorBench when you use them.
- The VectorBench name and logo are not licensed. If you run your own copy
  of the site, give it your own name and icons.

## How to cite

    @misc{vectorbench,
      title        = {VectorBench: AI models ranked by blind votes on their SVG drawings},
      author       = {VectorBench},
      year         = {2026},
      howpublished = {\url{https://vectorbench.ai}}
    }

## Support

Companies can sponsor VectorBench: https://vectorbench.ai/sponsors. Sponsors never decide which models are
drawn or how they rank. https://vectorbench.ai/independence says how that
is kept apart.

## Contact

admin@vectorbench.ai. Please report security problems there too, not in a
public issue.

See `CONTRIBUTING.md` to send a change.
