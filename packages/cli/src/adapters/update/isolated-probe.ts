import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseDaemonRun } from '../../lib/address.ts';
import { RunRecordDaemonHealth } from '../daemon/health.ts';
import { readDaemonRunDocument } from '../daemon/run-file.ts';

/** A serving check of the new executable, with no access to the owner's home, service or listener. */
export async function verifyIsolatedDaemon(
  path: string,
  version: string,
  timeoutMs: number,
  searchPath: string,
): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), 'fy-update-probe-'));
  const home = join(root, 'state');
  let child: ReturnType<typeof Bun.spawn> | undefined;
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
