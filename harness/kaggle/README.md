# VectorBench as Harbor tasks (Kaggle Benchmarks)

Kaggle Benchmarks runs agent benchmarks in [Harbor](https://docs.harborframework.com)
format: a folder per task with `instruction.md`, `task.toml`, `environment/`,
`tests/` and an optional `solution/`. Kaggle's own SVG arenas work this way:
a task asks for an SVG, a verifier with no network checks that it renders,
and passing drawings go to blind human votes. This folder writes
VectorBench's drawing step in that format, so the same prompts can be run on
any Harbor runner. It's a prototype. Nothing here is published to Kaggle.

One task per public prompt in `bench.config.mjs` (21 today). Retired prompts
and held-out prompts are never made into tasks.

| File in each task | What it is |
| --- | --- |
| `instruction.md` | `request(prompt)` from `harness/request.mjs`, word for word: the request every model gets (harness v4). |
| `task.toml` | Harbor schema 1.4. 180 minutes for the agent, the sandbox's 2 CPUs and 4 GB, no network for the sandbox or the verifier, `/work/drawing.svg` kept as the artifact. The reply budget (40) and the 120-second command limit go under `[metadata]`, since only VectorBench's own loop enforces them. |
| `environment/Dockerfile` | `FROM vectorbench-sandbox:7`, the sandbox every model draws in (`harness/Dockerfile`). With `--vendor`, the whole build context goes in instead. |
| `tests/test.sh`, `tests/verify.mjs` | The verifier. It passes a drawing that the site's own check (`worker/svg.js`) accepts and that Chromium draws as something other than a blank square. It writes `reward.txt` (1 or 0), `verdict.json`, and the checked `drawing.svg` and `drawing.png`. Pass or fail is all it decides. Votes decide which drawing is better. |
| `solution/solve.sh` | A placeholder that passes, so a task can be run end to end with no model (`-a oracle`). It doesn't draw the prompt. |

## Run it

```bash
node harness/kaggle/build.mjs                       # 21 tasks in harness/kaggle/out/tasks/
node harness/kaggle/run-local.mjs pelican-bicycle   # one trial in Docker, with the placeholder
node harness/kaggle/run-local.mjs --all --model gpt-6.3-astra   # replay a model's live drawings
node harness/kaggle/run-local.mjs chess-knight --empty           # no drawing: reward 0
VB_DOCKER=1 node --test test/kaggle-harbor.test.mjs              # the tests, with the Docker trial
```

`run-local.mjs` does what a Harbor trial does, without Harbor. It starts the
task's environment with no network, lets an "agent" leave `/work/drawing.svg`,
copies that out as the artifact, and verifies it in a fresh container with no
network. It needs Docker and the sandbox image (`docker build --network host
--build-context site=worker -t vectorbench-sandbox:7 harness/`). Results go to
`harness/kaggle/out/runs/<task>/`. No model is called.

With Harbor installed (`uv tool install harbor`, not done here), these should
give 21 passes and 21 fails:

```bash
harbor run -p harness/kaggle/out/tasks -a oracle
harbor run -p harness/kaggle/out/tasks -a nop
```

## Publish

Two public Kaggle datasets come first. Anyone with the account's API token
can make them, and they need no approval from Kaggle. Neither ranks
anything: the ranking is made only by blind votes at vectorbench.ai, and both
descriptions say so.

| Dataset | What it holds | Licence |
| --- | --- | --- |
| `vectorbench/vectorbench-harbor-tasks` | The 21 tasks, each carrying the sandbox's build context (`--vendor`), so Kaggle or any Harbor runner can build it without our image. | CC BY 4.0 (prompts); scripts are Apache-2.0 |
| `vectorbench/vectorbench-drawings` | The open SVG release that `npm run export:public` builds, the same one as on Hugging Face. | CC0 |

Once, with an account:

1. Make a Kaggle account (username `vectorbench`), then generate a token at
   https://www.kaggle.com/settings/api ("Generate New Token").
2. Put the token where the CLI looks for it: `KAGGLE_API_TOKEN` in the
   environment, or the file `~/.kaggle/access_token` (`chmod 600`).
3. Install the CLI with `uv tool install kaggle`, then check the token with
   `kaggle datasets list --mine`.

Then, each time:

```bash
npm run export:public                      # a fresh drawings release (optional; it reads the live database, read only)
node harness/kaggle/publish.mjs            # writes harness/kaggle/out/kaggle/{harbor-tasks,drawings}/ with dataset-metadata.json
kaggle datasets create -p harness/kaggle/out/kaggle/harbor-tasks -r tar --public
kaggle datasets create -p harness/kaggle/out/kaggle/drawings -r tar --public
```

Before it says "Ready", `publish.mjs` runs the public export's own scan
(`scripts/export-public.mjs`) over every file in both folders. The scan looks
for the held-out prompts, key shapes and other secrets, private email
addresses and home paths. Vendored files are checked under their public names,
so the export's reasoned exceptions apply to them too. Any finding empties
both folders and fails the run. In the public repository, which has neither
the export tooling nor held-out prompts, it says it didn't scan.

`-r tar` uploads the subfolders. The CLI's default (`skip`) would leave them
out. To publish as another account or an organisation, use `publish.mjs
--owner <slug>`. To update a dataset later:
`kaggle datasets version -p <same folder> -m "<what changed>" -r tar`.

To check the uploaded tasks as they are, run them locally. The first run
builds the sandbox image from the vendored context, which takes a few minutes
unless Docker has the layers cached. The tasks carry today's
`worker/svg.js`, so their check is the one the site applies now. The
`vectorbench-sandbox:7` image has the copy from when it was built, so the two
images differ in that one file.

```bash
node harness/kaggle/run-local.mjs chess-knight --tasks harness/kaggle/out/kaggle/harbor-tasks
```

**A hosted benchmark on Kaggle** (tasks run by Kaggle against every model,
on a public leaderboard) is early access. Kaggle has to accept it through the
Benchmark Hosting Inquiry form
(https://services.google.com/fb/forms/kaggleharborbenchmarkeapinterestform/).
Kaggle's build page shows that hosting indexes a Harbor task folder uploaded
with `kaggle datasets create`, which is the first dataset above. There are no
public CLI commands for that step yet. Kaggle supplies them with access.

## What's left before Kaggle runs them

1. **Access to hosting** (above).
2. **The agent: the big one.** For drawings that can share a ranking with the
   arena's, a model has to get exactly what `harness/loop.mjs` gives it: one
   `bash` tool, the pictures `view`, `zoom`, `compare` and `frames` make
   handed back as images (the sandbox's `collect` command gathers them after
   each command), 40 replies, and the budget line after every result.
   Harbor's built-in agents don't do this. terminus-2 is text-only, so a
   model would read "[image attached]" with nothing attached. claude-code and
   codex use their own tools and need network to their APIs. So the port is
   a Harbor custom agent (`BaseAgent`, run with `-a module:Class`) that runs
   the loop outside the box and calls `environment.exec`, with model calls
   through Kaggle's model proxy. Running a stock agent instead would be a new
   harness version, and its drawings would start a new pool.
3. **Each model at its highest setting.** That's `--effort` or the agent's own
   setting, plus an output cap that leaves room for reasoning. Kaggle has
   published a 500k output-token cap per case for a hosted benchmark.
4. **The SVGs coming back.** A Harbor trial keeps
   `artifacts/work/drawing.svg` and `verifier/drawing.svg`. An importer from
   those, with the run's provenance, into the arena's drawings isn't written yet.
