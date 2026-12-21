import { mkdtemp, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseDaemonRun } from '../../lib/address.ts';
import { RunRecordDaemonHealth } from '../daemon/health.ts';
import { readDaemonRunDocument } from '../daemon/run-file.ts';

/** Every probe home starts with this, so the next update can tell a leftover from anything else in the temporary folder. */
export const PROBE_HOME_PREFIX = 'fy-update-probe-';
/** A probe lasts seconds; a home older than this belongs to an update that died. */
const LEFTOVER_AFTER_MS = 10 * 60_000;

/**
 * Removes the probe homes an earlier update left behind (it was killed during its probe), older than {@link LEFTOVER_AFTER_MS}.
 * It touches only names that start with {@link PROBE_HOME_PREFIX} and never a live probe's own folder (that one is new).
 */
export async function sweepProbeHomes(
  directory: string = tmpdir(),
  nowMs: number = Date.now(),
): Promise<readonly string[]> {
  const swept: string[] = [];
  let names: string[];
  try {
    names = await readdir(directory);
  } catch {
    return swept;
  }
  for (const name of names.filter(found => found.startsWith(PROBE_HOME_PREFIX))) {
    const path = join(directory, name);
    try {
      if (nowMs - (await stat(path)).mtimeMs < LEFTOVER_AFTER_MS) continue;
      await rm(path, { recursive: true, force: true });
      swept.push(name);
    } catch {
      // Gone already, or not ours to remove: the next update tries again.
    }
  }
  return swept;
}

/**
 * Runs while the updater lives, apart from it (own session, so a Ctrl-C on the updater's group does not take it too). When the
 * updater is gone it stops the probe (only while that pid still runs the probe's own executable) and removes the probe's home.
 */
const PARENT_DEATH_GUARD = `parent=$1; child=$2; exe=$3; root=$4
while kill -0 "$parent" 2>/dev/null; do sleep 1; done
case "$(ps -p "$child" -o args= 2>/dev/null)" in
  *"$exe"*) kill -TERM "$child" 2>/dev/null; sleep 2; kill -KILL "$child" 2>/dev/null ;;
esac
case "$root" in */${PROBE_HOME_PREFIX}*) rm -rf "$root" ;; esac`;

/** A serving check of the new executable, with no access to the owner's home, service or listener. */
export async function verifyIsolatedDaemon(
  path: string,
  version: string,
  timeoutMs: number,
  searchPath: string,
): Promise<void> {
  await sweepProbeHomes();
  const root = await mkdtemp(join(tmpdir(), PROBE_HOME_PREFIX));
  const home = join(root, 'state');
  let child: ReturnType<typeof Bun.spawn> | undefined;
  let guard: ReturnType<typeof Bun.spawn> | undefined;
  try {
    child = Bun.spawn([path, '--host', '127.0.0.1', '--port', '0'], {
      cwd: root,
      env: {
        PATH: searchPath,
        HOME: root,
        TMPDIR: root,
        XDG_CONFIG_HOME: join(root, 'config'),
        XDG_STATE_HOME: join(root, 'data'),
        XDG_RUNTIME_DIR: join(root, 'run'),
        FY_HOME: home,
        FY_MODEL_CATALOG: 'off',
        FY_LOCAL_MODELS: 'off',
        FY_RELAY_DIRECTORY_ORIGIN: 'off',
        FY_UPDATE_CHECK: 'off',
      },
      stdin: 'ignore',
      stdout: 'ignore',
      stderr: 'ignore',
    });
    const pid = child.pid;
    // An updater killed from outside cannot run the `finally` below: this guard is what stops the probe and removes its home then.
    guard = Bun.spawn(
      ['sh', '-c', PARENT_DEATH_GUARD, 'fy-probe-guard', String(process.pid), String(pid), path, root],
      {
        env: { PATH: searchPath },
        stdin: 'ignore',
        stdout: 'ignore',
        stderr: 'ignore',
        detached: true,
      },
    );
    guard.unref();
    const health = new RunRecordDaemonHealth(async () => {
      const run = parseDaemonRun(await readDaemonRunDocument(join(home, 'run', 'daemon.json')));
      if (run?.host !== '127.0.0.1' || run.port === 0 || run.pid !== pid)
        throw new Error('the probe has not recorded its own loopback listener');
      return `http://127.0.0.1:${String(run.port)}`;
    });
    const deadline = Date.now() + timeoutMs;
    while (child.exitCode === null) {
      const answer = await health.probe();
      if (answer?.version === version && answer.pid === pid) return;
      if (Date.now() >= deadline) break;
      await Bun.sleep(Math.min(100, Math.max(0, deadline - Date.now())));
    }
    throw new Error(`the isolated daemon did not serve ${version}; the owner's daemon remains stopped`);
  } finally {
    // The guard goes first: it must not find the probe gone and a stranger on its pid.
    guard?.kill('SIGKILL');
    if (child !== undefined) {
      child.kill('SIGTERM');
      const deadline = Date.now() + 5_000;
      while (child.exitCode === null && Date.now() < deadline) await Bun.sleep(25);
      if (child.exitCode === null) child.kill('SIGKILL');
      await child.exited;
    }
    await rm(root, { recursive: true, force: true });
  }
}
