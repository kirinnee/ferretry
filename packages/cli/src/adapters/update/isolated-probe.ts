import { lstat, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { parseDaemonRun } from '../../lib/address.ts';
import { RunRecordDaemonHealth } from '../daemon/health.ts';
import { readDaemonRunDocument } from '../daemon/run-file.ts';

/** Every probe home starts with this. */
const PROBE_HOME_PREFIX = 'fy-probe-';
/** The folder (inside the temporary one) that only the updater makes probe homes in, and the only one it ever sweeps. */
const PROBE_DIRECTORY_PREFIX = 'fy-p-';
/** What a probe home says about who uses it. */
const MARKER_FILE = 'probe.json';
/** A probe home with no marker predates spawning; give an interrupted start this long. */
const UNPROVEN_AFTER_MS = 10 * 60_000;
/** The kernel's own switch (`exitWithParent`, stop-signals.ts): the probe polls its parent and ends when it is not this updater. */
const EXIT_WITH_PARENT = 'FY_EXIT_WITH_PARENT';
/** How long the updater waits for the probe to answer EOF; a timeout keeps the home and fails the update. */
const STOP_GRACE_MS = 5_000;

/** Who uses a probe home: the updater that made it and, once started, the probe daemon it spawned. */
const Marker = z
  .object({ updater: z.number().int().positive(), probe: z.number().int().positive().nullable() })
  .strict();
type Marker = z.infer<typeof Marker>;

/** Whether a process holds the pid. A pid we may not signal is not proved gone either. */
const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error: unknown) {
    return (error as { code?: string }).code === 'EPERM';
  }
};

const ownerId = (): number | undefined => process.getuid?.();

/** Written whole and renamed into place, so a reader sees a whole marker or none. */
async function writeMarker(root: string, marker: Marker): Promise<void> {
  await writeFile(join(root, `${MARKER_FILE}.tmp`), `${JSON.stringify(marker)}\n`, { mode: 0o600 });
  await rename(join(root, `${MARKER_FILE}.tmp`), join(root, MARKER_FILE));
}

/** Whether the path is a real folder (read without following a link) that this user made and nobody else can write. */
async function isPrivateFolder(path: string): Promise<boolean> {
  try {
    const found = await lstat(path);
    const uid = ownerId();
    return found.isDirectory() && (uid === undefined || found.uid === uid) && (found.mode & 0o077) === 0;
  } catch {
    return false;
  }
}

/**
 * The folder probe homes live in: private to this user, made by the updater, and checked every time without following
 * links. Whatever else holds the name (a file, a link dangling or not, another user's or an open folder) is not touched:
 * a fresh private folder is made instead and nothing in it is swept, so an occupied name never stops an update.
 */
async function probeDirectory(
  base: string,
): Promise<{ readonly path: string; readonly root: string; readonly sweepable: boolean }> {
  const path = join(base, `${PROBE_DIRECTORY_PREFIX}${String(ownerId() ?? 'user')}`);
  // Already there, or not makeable: the check below decides, never this call.
  await mkdir(path, { mode: 0o700 }).catch(() => undefined);
  if (await isPrivateFolder(path)) {
    try {
      return { path, root: await mkdtemp(join(path, PROBE_HOME_PREFIX)), sweepable: true };
    } catch {
      // Private does not mean writable (0500, ACLs, etc.): try a fresh folder without changing the occupant.
    }
  }
  const fresh = await mkdtemp(join(base, PROBE_DIRECTORY_PREFIX));
  return { path: fresh, root: await mkdtemp(join(fresh, PROBE_HOME_PREFIX)), sweepable: false };
}

/** Removes a probe home only when its marker proves BOTH the updater and the probe are gone. */
async function removable(path: string, modifiedMs: number, nowMs: number): Promise<boolean> {
  let text: string;
  try {
    text = await readFile(join(path, MARKER_FILE), 'utf8');
  } catch (error: unknown) {
    // Only a marker that is truly absent may age out; one that cannot be read keeps the home.
    return (error as { code?: string }).code === 'ENOENT' && nowMs - modifiedMs >= UNPROVEN_AFTER_MS;
  }
  let marker: Marker;
  try {
    marker = Marker.parse(JSON.parse(text));
  } catch {
    return false;
  }
  // A spawn may have succeeded before its PID was recorded. Age cannot prove that unknown child gone.
  return marker.probe !== null && !alive(marker.updater) && !alive(marker.probe);
}

/**
 * Removes the probe homes an earlier update left behind, from the updater's own folder only. A home goes when its marker
 * proves the updater and the probe are both gone (a pid that is alive, or one we may not judge, keeps it); a home with
 * no marker goes once it is old enough to be a crash, not a start. An unreadable or odd marker, a link, a file or a
 * folder that is not ours is left alone.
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
      if (!(await removable(path, found.mtimeMs, nowMs))) continue;
      await rm(path, { recursive: true, force: true });
      swept.push(name);
    } catch {
      // Gone already, or not ours to remove: the next update tries again.
    }
  }
  return swept;
}

/** EOF belongs to this child even after PID reuse. A probe that cannot answer keeps its home and refuses the update. */
async function stopProbe(child: Bun.Subprocess<'pipe', 'ignore', 'ignore'>, root: string): Promise<void> {
  await child.stdin.end();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stopped = await Promise.race([
    child.exited.then(() => true),
    new Promise<boolean>(resolve => {
      timer = setTimeout(() => resolve(false), STOP_GRACE_MS);
    }),
  ]).finally(() => clearTimeout(timer));
  if (!stopped) {
    child.unref();
    throw new Error(
      `the isolated daemon did not stop; its private home was kept at ${root}. Let the probe exit, then retry the update`,
    );
  }
}

/**
 * A serving check of the new executable, with no access to the owner's home, service or listener. The probe is this
 * updater's own child; closing its private stdin pipe asks it to stop itself, then its exit is awaited. No numeric PID is
 * signalled: Bun's waiter can reap the child before JS sees the exit, and its kill API has no OS-bound signal handle.
 * An updater killed from outside
 * cannot clean up, so the probe ends itself when its parent is no longer this updater (`FY_EXIT_WITH_PARENT`), and its home
 * is swept by a later update once the marker proves both are gone.
 */
export async function verifyIsolatedDaemon(
  path: string,
  version: string,
  timeoutMs: number,
  searchPath: string,
  base: string = tmpdir(),
): Promise<void> {
  const directory = await probeDirectory(base);
  if (directory.sweepable) await sweepProbeHomes(directory.path);
  const root = directory.root;
  const home = join(root, 's');
  let child: Bun.Subprocess<'pipe', 'ignore', 'ignore'> | undefined;
  let exited = false;
  try {
    await writeMarker(root, { updater: process.pid, probe: null });
    child = Bun.spawn([path, '--host', '127.0.0.1'], {
      cwd: root,
      env: {
        PATH: searchPath,
        HOME: root,
        TMPDIR: root,
        XDG_CONFIG_HOME: join(root, 'config'),
        XDG_STATE_HOME: join(root, 'data'),
        XDG_RUNTIME_DIR: join(root, 'run'),
        FY_HOME: home,
        FY_PORT: '0',
        FY_MODEL_CATALOG: 'off',
        FY_LOCAL_MODELS: 'off',
        FY_RELAY_DIRECTORY_ORIGIN: 'off',
        FY_UPDATE_CHECK: 'off',
        [EXIT_WITH_PARENT]: String(process.pid),
      },
      stdin: 'pipe',
      stdout: 'ignore',
      stderr: 'ignore',
    });
    void child.exited.then(() => {
      exited = true;
    });
    const pid = child.pid;
    await writeMarker(root, { updater: process.pid, probe: pid });
    const health = new RunRecordDaemonHealth(async () => {
      const run = parseDaemonRun(await readDaemonRunDocument(join(home, 'run', 'daemon.json')));
      if (run?.host !== '127.0.0.1' || run.port === 0 || run.pid !== pid)
        throw new Error('the probe has not recorded its own loopback listener');
      return `http://127.0.0.1:${String(run.port)}`;
    });
    const deadline = Date.now() + timeoutMs;
    while (!exited) {
      const answer = await health.probe();
      if (answer?.version === version && answer.pid === pid) return;
      if (Date.now() >= deadline) break;
      await Bun.sleep(Math.min(100, Math.max(0, deadline - Date.now())));
    }
    throw new Error(`the isolated daemon did not serve ${version}; the owner's daemon remains stopped`);
  } finally {
    if (child !== undefined) await stopProbe(child, root);
    await rm(root, { recursive: true, force: true });
  }
}
