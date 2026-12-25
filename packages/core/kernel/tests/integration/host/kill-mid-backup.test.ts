/**
 * A process that is killed (by its pid) in the middle of the copy before a start, or of a put-back, leaves a home that the
 * next start brings to a whole state: one whole copy and no half one; the same tree as a put-back that was never interrupted.
 */
import { afterEach, expect, test } from 'bun:test';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { PUT_BACK_JOURNAL_PATH, PUT_BACK_REQUEST_PATH } from '../../../contract/copies.ts';
import { nodeCopyDisk } from '../../../host/adapters/copy-disk.ts';
import { copyBeforeStart, readLastBuild, serializeLastBuild } from '../../../host/backup/before-start.ts';
import { putBackBeforeStart } from '../../../host/backup/put-back.ts';

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

const CHILD = new URL('./fixtures/backup-child.ts', import.meta.url).pathname;
const OLD = { version: '5.0.0', buildTime: 100, forms: 'forms-100' };
const NEW = { version: '5.0.0', buildTime: 200, forms: 'forms-200' };
const SKIPS = [{ place: 'state/logins/credentials', why: 'private' as const }];
const NOW = Date.UTC(2026, 11, 24, 15, 30, 0);

const put = (path: string, text: string): void => {
  mkdirSync(path.slice(0, path.lastIndexOf('/')), { recursive: true });
  writeFileSync(path, text, { mode: 0o600 });
};

async function newHome(): Promise<string> {
  const root = await mkdtemp(`${tmpdir()}/fy-kill-`);
  roots.push(root);
  const home = `${root}/home`;
  put(`${home}/home.json`, '{"format":1}');
  put(`${home}/config/host.yaml`, 'name: box\n');
  for (let n = 0; n < 30; n += 1) put(`${home}/state/notes/f${n}.json`, `{"n":${n}}`);
  put(`${home}/state/logins/credentials/c1/token`, 'TOKEN');
  put(`${home}/state/kernel/last-build.json`, serializeLastBuild({ format: 1, build: OLD, startedAt: 1, servedAt: 2 }));
  return home;
}

/** Runs the child until it says it stopped, ends it by its pid, and waits for it to be gone. */
async function killAtPause(
  mode: 'copy' | 'put-back',
  home: string,
  pauseAfter: number,
  buildTime: number,
): Promise<void> {
  const child = Bun.spawn([process.execPath, CHILD, mode, home, String(pauseAfter), String(buildTime)], {
    stdout: 'pipe',
    stderr: 'inherit',
  });
  const reader = child.stdout.getReader();
  const said = new TextDecoder().decode((await reader.read()).value);
  expect(said).toContain('paused');
  child.kill('SIGKILL');
  await child.exited;
}

const treeOf = (root: string, below = ''): string[] => {
  const out: string[] = [];
  for (const name of readdirSync(`${root}/${below}`).sort()) {
    const path = below === '' ? name : `${below}/${name}`;
    if (statSync(`${root}/${path}`).isDirectory()) out.push(...treeOf(root, path));
    else out.push(`${path}=${readFileSync(`${root}/${path}`, 'utf8')}`);
  }
  return out;
};

for (const killAfter of [1, 10, 31]) {
  test(`a copy killed after ${killAfter} changes leaves no half copy; the next start makes one whole copy and records itself`, async () => {
    const home = await newHome();
    await killAtPause('copy', home, killAfter, 200);
    const names = readdirSync(`${home}/backups`);
    expect(names.some(name => /^\d{8}T\d{6}Z-/u.test(name))).toBe(false);
    expect((await readLastBuild(nodeCopyDisk(), home))?.build).toEqual(OLD);
    const again = await copyBeforeStart({ home, build: NEW, skips: SKIPS, nowMs: NOW + 60_000, disk: nodeCopyDisk() });
    expect(again.kind).toBe('copied');
    const after = readdirSync(`${home}/backups`);
    expect(after.filter(name => name.startsWith('.partial-'))).toEqual([]);
    expect(after.filter(name => /^\d{8}T\d{6}Z-/u.test(name))).toHaveLength(1);
    expect((await readLastBuild(nodeCopyDisk(), home))?.build).toEqual(NEW);
    const [copy] = after;
    expect(readFileSync(`${home}/backups/${copy}/state/notes/f7.json`, 'utf8')).toBe('{"n":7}');
    expect(existsSync(`${home}/backups/${copy}/state/logins/credentials`)).toBe(false);
  });
}

for (const killAfter of [1, 5, 40]) {
  test(`a put-back killed after ${killAfter} changes is finished by the next start, to the tree an uninterrupted one gives`, async () => {
    const make = async (): Promise<{ home: string; copy: string }> => {
      const home = await newHome();
      const made = await copyBeforeStart({ home, build: NEW, skips: SKIPS, nowMs: NOW, disk: nodeCopyDisk() });
      if (made.kind !== 'copied') throw new Error('no copy');
      // what the new build did
      put(`${home}/state/notes/f3.json`, '{"n":"changed by 200"}');
      put(`${home}/state/notes/added.json`, '{"added":true}');
      put(`${home}/state/kernel/last-build.json`, serializeLastBuild({ format: 1, build: NEW, startedAt: NOW }));
      put(`${home}/${PUT_BACK_REQUEST_PATH}`, JSON.stringify({ format: 1, copy: made.name, for: OLD, at: NOW }));
      return { home, copy: made.name };
    };
    const whole = await make();
    const done = await putBackBeforeStart({
      home: whole.home,
      build: OLD,
      skips: SKIPS,
      formats: [],
      configs: [],
      binary: 'fy',
      nowMs: NOW + 600_000,
      disk: nodeCopyDisk(),
    });
    expect(done.kind).toBe('done');
    const expected = treeOf(whole.home).filter(line => !/^backups\//u.test(line));

    const killed = await make();
    await killAtPause('put-back', killed.home, killAfter, 100);
    // killed in the middle: never a start that serves a half put-back home, because the journal says so
    expect(existsSync(`${killed.home}/${PUT_BACK_JOURNAL_PATH}`)).toBe(true);
    const next = await putBackBeforeStart({
      home: killed.home,
      build: OLD,
      skips: SKIPS,
      formats: [],
      configs: [],
      binary: 'fy',
      nowMs: NOW + 700_000,
      disk: nodeCopyDisk(),
    });
    expect(['done', 'nothing']).toContain(next.kind);
    expect(treeOf(killed.home).filter(line => !/^backups\//u.test(line))).toEqual(expected);
    expect(existsSync(`${killed.home}/${PUT_BACK_JOURNAL_PATH}`)).toBe(false);
    expect(existsSync(`${killed.home}/${PUT_BACK_REQUEST_PATH}`)).toBe(false);
    // what the new build wrote is still somewhere, never deleted
    const aside = readdirSync(`${killed.home}/backups`).filter(name => name.startsWith('undone-'));
    expect(aside.length).toBeGreaterThan(0);
  });
}
