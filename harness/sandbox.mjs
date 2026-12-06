// One container per drawing: no network, the same image for every model
// (harness/Dockerfile). A command runs in a fresh shell in /work; whatever
// `view` left in the spool comes back with it as images.

import { execFile } from 'node:child_process';

export const IMAGE = 'vectorbench-sandbox:7';
const WORK = '/work';
const MAX_BUFFER = 256 * 1024 * 1024;

function docker(args, { input, timeoutMs = 60_000 } = {}) {
  return new Promise((resolve) => {
    const child = execFile('docker', args, { maxBuffer: MAX_BUFFER, timeout: timeoutMs, encoding: 'utf8' }, (error, stdout, stderr) => {
      resolve({ code: error ? (typeof error.code === 'number' ? error.code : -1) : 0, stdout, stderr, killed: Boolean(error?.killed) });
    });
    if (input !== undefined) child.stdin.end(input);
  });
}

/** The image's id, for the log: the tag can be rebuilt, the id can't. */
export async function imageId(image = IMAGE) {
  const { code, stdout } = await docker(['image', 'inspect', '--format', '{{.Id}}', image]);
  return code === 0 ? stdout.trim() : null;
}

/**
 * Starts a sandbox. `commandSeconds` is how long one command may run.
 * Returns { run(command), read(path), close() }.
 */
export async function openSandbox({ image = IMAGE, commandSeconds = 120 } = {}) {
  // --init: a real PID 1 that reaps exited processes. Under plain `sleep` every
  // browser a command started stayed in the process table as a zombie, and
  // enough of them would reach the --pids-limit and stop the sandbox forking.
  const started = await docker(['run', '-d', '--rm', '--init', '--network', 'none', '--memory', '4g', '--cpus', '2', '--pids-limit', '512', '-w', WORK, image, 'sleep', '6h']);
  if (started.code !== 0) throw new Error(`couldn't start the sandbox: ${started.stderr.trim()}`);
  return sandboxFor(started.stdout.trim(), { image, commandSeconds });
}

/** The same handle for a sandbox that is already running (by container id). */
export function sandboxFor(id, { image = IMAGE, commandSeconds = 120 } = {}) {
  return {
    id,
    image,
    commandSeconds,

    /**
     * Runs one command as the model wrote it. Returns
     *   { code, output, timedOut, images: [{ mime, data }], submitted }
     * `output` is stdout and stderr together, in the order they were written.
     */
    async run(command) {
      // `timeout` inside the container, so the command itself is stopped,
      // not just our wait for it.
      const done = await docker(
        ['exec', '-w', WORK, '-e', 'PAGER=cat', '-e', 'MANPAGER=cat', '-e', 'LESS=-R', id, 'timeout', '-k', '5', `${commandSeconds}s`, 'bash', '-lc', `exec 2>&1\n${command}`],
        { timeoutMs: (commandSeconds + 30) * 1000 },
      );
      const timedOut = done.code === 124 || done.code === 137 || done.killed;
      const collected = await docker(['exec', id, 'python3', '/opt/vb/tools.py', 'collect']);
      let extra = { images: [], submitted: false };
      try {
        extra = JSON.parse(collected.stdout);
      } catch {}
      return { code: done.code, output: done.stdout + done.stderr, timedOut, images: extra.images, submitted: extra.submitted };
    },

    /**
     * Makes `path` lead to /work, for an agent that names another working
     * folder to the model: what the model saves there lands in /work.
     */
    async alias(path) {
      if (!path.startsWith('/') || path === WORK) return;
      const done = await docker(['exec', id, 'bash', '-c', 'mkdir -p "$(dirname "$1")" && ln -sfn /work "$1"', 'alias', path]);
      if (done.code !== 0) throw new Error(`couldn't link ${path} to /work: ${done.stderr.trim()}`);
    },

    /** A file's text, or null if it isn't there. */
    async read(path) {
      const done = await docker(['exec', '-w', WORK, id, 'cat', path]);
      return done.code === 0 ? done.stdout : null;
    },

    async close() {
      await docker(['rm', '-f', id]);
    },
  };
}
