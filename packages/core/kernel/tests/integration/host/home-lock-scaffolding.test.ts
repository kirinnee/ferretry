/**
 * A home holding only a first boot's scaffolding plus `run/daemon.lock` reads as empty, so a second daemon decides
 * "create" for it — but the home lock is taken BEFORE `openHome`, and while another live process really holds that
 * lock the second daemon is refused as "already claimed" and writes nothing. Two real processes and the real
 * OS-backed lock (`acquireHomeLock`): no fake.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { instantFromEpochMs } from '@ferretry/std';
import { nodeFs } from '../../../host/adapters/node-fs.ts';
import { bootHost } from '../../../host/host.ts';
import { openHome } from '../../../host/home.ts';
import { realAdapters } from '../../../host/wiring.ts';

const LOCK_MODULE = join(import.meta.dir, '../../../host/state/home-lock.ts');
const roots: string[] = [];
const holders: Bun.Subprocess<'pipe', 'pipe', 'inherit'>[] = [];
afterEach(async () => {
  for (const holder of holders.splice(0)) {
    holder.stdin.end();
    await holder.exited;
  }
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

/** A live process that takes the real home lock on `home` and holds it until its stdin closes. */
async function holdLock(home: string): Promise<void> {
  const script = `
    import { acquireHomeLock } from ${JSON.stringify(LOCK_MODULE)};
    const lease = await acquireHomeLock({ home: process.argv[1], binary: 'fy' });
    process.stdout.write('held\\n');
    await new Promise(done => { process.stdin.on('end', done); process.stdin.resume(); });
    await lease.release();
  `;
  const holder = Bun.spawn([process.execPath, '-e', script, home], {
    stdin: 'pipe',
    stdout: 'pipe',
    stderr: 'inherit',
  });
  holders.push(holder);
  const reader = holder.stdout.getReader();
  const deadline = Date.now() + 30_000;
  let said = '';
  while (!said.includes('held') && Date.now() < deadline) {
    const { value, done } = await reader.read();
    if (done) break;
    said += new TextDecoder().decode(value);
  }
  reader.releaseLock();
  expect(said).toContain('held');
}

async function home(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'fy-home-lock-scaffold-'));
  roots.push(root);
  return join(root, 'home');
}

async function secondDaemon(path: string) {
  return await bootHost({
    home: path,
    version: '5.0.0',
    implementations: [],
    adapters: realAdapters(path, () => {}, { binary: 'fy' }),
  });
}

describe('a second daemon while another live process holds the real home lock', () => {
  test('on a home mid-first-boot (only scaffolding and the held lock): refused as already claimed, home.json never written', async () => {
    const path = await home();
    for (const folder of ['config', 'state/kernel', 'logs']) await mkdir(join(path, folder), { recursive: true });
    await holdLock(path); // makes run/daemon.lock and holds it
    expect(await readdir(join(path, 'run'))).toEqual(['daemon.lock']);
    const outcome = await secondDaemon(path);
    expect(outcome.kind).toBe('refused');
    expect(outcome.kind === 'refused' && outcome.sentence).toContain('is already claimed by another daemon');
    expect(outcome.kind === 'refused' && outcome.cause).toBeUndefined();
    expect(await readdir(path)).not.toContain('home.json');
    expect(await readdir(join(path, 'logs'))).toEqual([]);
  });

  test('on a home that has home.json: refused as already claimed too', async () => {
    const path = await home();
    await openHome(
      nodeFs(() => 'r'),
      path,
      'fyd 5.0.0',
      instantFromEpochMs(Date.UTC(2026, 11, 23)),
    );
    await holdLock(path);
    const outcome = await secondDaemon(path);
    expect(outcome.kind).toBe('refused');
    expect(outcome.kind === 'refused' && outcome.sentence).toContain('is already claimed by another daemon');
  });

  test('with the lock holder gone, the same lock file is only a leftover: the home is empty to the next boot', async () => {
    const path = await home();
    await holdLock(path);
    const [holder] = holders.splice(0);
    holder?.stdin.end();
    await holder?.exited;
    const outcome = await openHome(
      nodeFs(() => 'r'),
      path,
      'fyd 5.0.0',
      instantFromEpochMs(Date.UTC(2026, 11, 23)),
    );
    expect(outcome.kind).toBe('ready');
    expect(await readdir(path)).toContain('home.json');
  });
});
