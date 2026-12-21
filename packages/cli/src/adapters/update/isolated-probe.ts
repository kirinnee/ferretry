import { lstat, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseDaemonRun } from '../../lib/address.ts';
import { RunRecordDaemonHealth } from '../daemon/health.ts';
import { readDaemonRunDocument } from '../daemon/run-file.ts';

/** Every probe home starts with this. */
const PROBE_HOME_PREFIX = 'fy-update-probe-';
/** The folder (inside the temporary one) that only the updater makes probe homes in, and the only one it ever sweeps. */
const PROBE_DIRECTORY_PREFIX = 'fy-update-probes-';
/** The supervisor's pid, written by the updater that spawned it: what a later update reads to prove a home is not in use. */
const OWNER_FILE = 'supervisor.pid';
/** The probe daemon's pid, written by the supervisor that started it. */
const PROBE_PID_FILE = 'probe.pid';
/** A probe home with no owner file is an update killed between making it and starting its supervisor; give it this long. */
const UNOWNED_AFTER_MS = 10 * 60_000;
/** How long the updater waits for its supervisor to stop the probe (1 s for it to notice, up to 5 s of grace) before it kills the group. */
const SUPERVISOR_STOP_MS = 9_000;

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error: unknown) {
    // Not permitted means a process we do not own holds the pid: it is not ours, and it is not proved gone.
    return (error as { code?: string }).code === 'EPERM';
  }
};

const ownerId = (): number | undefined => process.getuid?.();

/**
 * The folder probe homes live in: private to this user, made by the updater, and checked every time (not a symlink, ours,
 * closed to others). Where something else already sits on the name, a fresh private folder is made instead and nothing in it
 * is swept: the sweep only ever reaches into a folder this updater proved is its own.
 */
async function probeDirectory(base: string): Promise<{ readonly path: string; readonly sweepable: boolean }> {
  const path = join(base, `${PROBE_DIRECTORY_PREFIX}${String(ownerId() ?? 'user')}`);
  try {
    await mkdir(path, { mode: 0o700 });
  } catch (error: unknown) {
    if ((error as { code?: string }).code !== 'EEXIST') throw error;
  }
  const found = await lstat(path);
  const uid = ownerId();
  const private_ = found.isDirectory() && (uid === undefined || found.uid === uid) && (found.mode & 0o077) === 0;
  return private_
    ? { path, sweepable: true }
    : { path: await mkdtemp(join(base, PROBE_DIRECTORY_PREFIX)), sweepable: false };
}

/**
 * Removes the probe homes an earlier update left behind, from the updater's own folder only. A home goes when its supervisor
 * (named by its owner file) is proved gone; a home with no owner file goes once it is old enough to be a crash, not a start.
 * A live pid, one it cannot judge, or anything that is not a real folder of ours is left for the next update.
 */
export async function sweepProbeHomes(directory: string, nowMs: number = Date.now()): Promise<readonly string[]> {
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
      const found = await lstat(path);
      const uid = ownerId();
      if (!found.isDirectory() || (uid !== undefined && found.uid !== uid)) continue;
      let supervisor: number | undefined;
      try {
        supervisor = Number.parseInt((await readFile(join(path, OWNER_FILE), 'utf8')).trim(), 10);
      } catch {
        supervisor = undefined;
      }
      if (supervisor === undefined) {
        if (nowMs - found.mtimeMs < UNOWNED_AFTER_MS) continue;
      } else if (!Number.isInteger(supervisor) || supervisor <= 0 || alive(supervisor)) continue;
      await rm(path, { recursive: true, force: true });
      swept.push(name);
    } catch {
      // Gone already, or not ours to remove: the next update tries again.
    }
  }
  return swept;
}

/**
 * The probe's supervisor. It is the probe daemon's PARENT and keeps it unreaped until the end, so the pid it signals can only
 * ever be that child, never a stranger that inherited the number. It runs in its own session (a Ctrl-C on the updater's group
 * does not take it), and when the updater is gone, or asks it to stop, it ends the probe (TERM, then KILL after a grace) and
 * removes the probe's home. Nothing here names a process by its command line.
 */
const SUPERVISOR = `parent=$1; root=$2; exe=$3; shift 3
stop=0
trap 'stop=1' TERM INT HUP
"$exe" "$@" &
child=$!
printf '%s\\n' "$child" > "$root/${PROBE_PID_FILE}.tmp" && mv "$root/${PROBE_PID_FILE}.tmp" "$root/${PROBE_PID_FILE}"
running() { case "$(ps -p "$child" -o stat= 2>/dev/null)" in ''|Z*) return 1 ;; esac; }
nap() { sleep 1 & wait "$!"; }
while [ "$stop" = 0 ] && kill -0 "$parent" 2>/dev/null && running; do nap; done
kill -TERM "$child" 2>/dev/null
n=0
while running && [ "$n" -lt 5 ]; do sleep 1; n=$((n + 1)); done
kill -KILL "$child" 2>/dev/null
wait "$child" 2>/dev/null
case "$root" in */${PROBE_HOME_PREFIX}*) rm -rf "$root" ;; esac`;

/** A serving check of the new executable, with no access to the owner's home, service or listener. */
export async function verifyIsolatedDaemon(
  path: string,
  version: string,
  timeoutMs: number,
  searchPath: string,
  base: string = tmpdir(),
): Promise<void> {
  const directory = await probeDirectory(base);
  if (directory.sweepable) await sweepProbeHomes(directory.path);
  const root = await mkdtemp(join(directory.path, PROBE_HOME_PREFIX));
  const home = join(root, 'state');
  let supervisor: ReturnType<typeof Bun.spawn> | undefined;
  try {
    supervisor = Bun.spawn(
      [
        '/bin/sh',
        '-c',
        SUPERVISOR,
        'fy-probe-supervisor',
        String(process.pid),
        root,
        path,
        '--host',
        '127.0.0.1',
        '--port',
        '0',
      ],
      {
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
        detached: true,
      },
    );
    await writeFile(join(root, OWNER_FILE), `${String(supervisor.pid)}\n`);
    const probePid = async (): Promise<number> => {
      const pid = Number.parseInt((await readFile(join(root, PROBE_PID_FILE), 'utf8')).trim(), 10);
      if (!Number.isInteger(pid) || pid <= 0) throw new Error('the probe has not recorded its pid');
      return pid;
    };
    const health = new RunRecordDaemonHealth(async () => {
      const run = parseDaemonRun(await readDaemonRunDocument(join(home, 'run', 'daemon.json')));
      if (run?.host !== '127.0.0.1' || run.port === 0 || run.pid !== (await probePid()))
        throw new Error('the probe has not recorded its own loopback listener');
      return `http://127.0.0.1:${String(run.port)}`;
    });
    const deadline = Date.now() + timeoutMs;
    // The supervisor ends when the probe does, so its exit is the probe's exit.
    while (supervisor.exitCode === null) {
      const answer = await health.probe();
      if (answer?.version === version && answer.pid === (await probePid())) return;
      if (Date.now() >= deadline) break;
      await Bun.sleep(Math.min(100, Math.max(0, deadline - Date.now())));
    }
    throw new Error(`the isolated daemon did not serve ${version}; the owner's daemon remains stopped`);
  } finally {
    if (supervisor !== undefined) {
      supervisor.kill('SIGTERM');
      const deadline = Date.now() + SUPERVISOR_STOP_MS;
      while (supervisor.exitCode === null && Date.now() < deadline) await Bun.sleep(25);
      // The supervisor is this updater's own unreaped child and leads its own group: only what it started is in it.
      if (supervisor.exitCode === null) process.kill(-supervisor.pid, 'SIGKILL');
      await supervisor.exited;
    }
    await rm(root, { recursive: true, force: true });
  }
}
