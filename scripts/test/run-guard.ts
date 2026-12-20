/**
 * Preloaded by every `bunfig.*.toml`: a bare `bun test` (no `swept.sh` around it) gets what `swept.sh` gives a run, a
 * temporary root of its own and a watcher that ends whatever the run leaves when it is killed (`leak-watch.ts`).
 *
 * The root becomes this process's `TMPDIR`, so every browser profile, tmux socket and test home is made under it and
 * every child started with this process's environment names it. Under `swept.sh`, and in a `bun test` a test starts, `TMPDIR`
 * already is a run root and nothing is done.
 *
 * GAP: `Bun.spawn` with no `env` hands a child the environment this process STARTED with, so such a child, started by a
 * bare `bun test` that is then killed, is known only by a tmux socket or browser profile under the root. Under `swept.sh` every
 * child is known.
 */
import { accessSync, constants, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { RUN_ROOT, watchRun } from './leak-watch.ts';

const writable = (folder: string): boolean => {
  try {
    accessSync(folder, constants.W_OK);
    return true;
  } catch {
    return false;
  }
};

if (!RUN_ROOT.test(process.env.TMPDIR ?? '')) {
  // Where swept.sh puts one: a short path, because a socket path has a limit of about a hundred bytes.
  const base = process.env.FY_TEST_TMP_BASE || (writable('/tmp') ? '/tmp' : tmpdir());
  const root = mkdtempSync(`${base.replace(/\/+$/u, '')}/fyt.`);
  watchRun(root, process.pid, 'keep');
  process.env.TMPDIR = root;
}
