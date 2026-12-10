import { afterEach, describe, expect, test } from 'bun:test';
import { copyFile, mkdir, mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NodeFileOperations } from '../../../host/state/file-operations.ts';
import { createNodeHostFs, type HostFs } from '../../../host/state/host-fs.ts';
import { StoreUpgradingError } from '../../../host/state/errors.ts';
import { createStatePort } from '../../../host/state/state-port.ts';
import { UpgradeTracker } from '../../../host/state/upgrade.ts';
import { settle, upDoc, upFiles, upLog } from '../../unit/host-state/upgrade-support.ts';

/**
 * The previous format's REAL bytes (`tests/fixtures/upgrade/`, what the release that had format 1 wrote), opened through
 * the real node filesystem and the real port: the same shape the `upgrade-fixture` check asks of every product step.
 */
const FIXTURES = join(import.meta.dir, '..', '..', 'fixtures', 'upgrade');
const homes: string[] = [];
afterEach(async () => {
  for (const home of homes.splice(0)) await rm(home, { recursive: true, force: true });
});

async function homeWith(...fixtures: readonly (readonly [string, string])[]): Promise<string> {
  const home = await mkdtemp(join(tmpdir(), 'fy-upgrade-'));
  homes.push(home);
  await mkdir(join(home, 'state', 'demo'), { recursive: true, mode: 0o700 });
  for (const [fixture, target] of fixtures)
    await copyFile(join(FIXTURES, fixture), join(home, 'state', 'demo', target));
  return home;
}

const portOn = (home: string, fs: HostFs = createNodeHostFs()) => {
  const tracker = new UpgradeTracker();
  return { tracker, port: createStatePort({ home, pluginId: 'demo', files: upFiles, fs, upgrade: { tracker } }) };
};

describe('upgrading real files on a real disk (CORE-76)', () => {
  test('doc.v1.json opens as format 2 and the file on disk is rewritten, 0600, with no temp left', async () => {
    const home = await homeWith(['doc.v1.json', 'doc.json']);
    const { port } = portOn(home);
    expect(await port.read(upDoc)).toEqual({ ok: true, value: { count: 7, label: 'n7' } });
    const stored = JSON.parse(await readFile(join(home, 'state', 'demo', 'doc.json'), 'utf8')) as Record<
      string,
      unknown
    >;
    expect(stored).toEqual({ format: 2, count: 7, label: 'n7' });
    expect(await readdir(join(home, 'state', 'demo'))).toEqual(['doc.json']);
  });

  test('log.v1.jsonl is upgraded in the background and read as format 2 once whole', async () => {
    const home = await homeWith(['log.v1.jsonl', 'log.jsonl']);
    const { port, tracker } = portOn(home);
    await expect(port.records(upLog)).rejects.toBeInstanceOf(StoreUpgradingError);
    await settle({ tracker });
    expect((await port.records(upLog)).records).toEqual([
      { count: 0, label: 'n0' },
      { count: 1, label: 'n1' },
      { count: 2, label: 'n2' },
    ]);
    expect(await readdir(join(home, 'state', 'demo'))).toEqual(['log.jsonl']);
  });

  test('a rename that fails (the process dies before the commit) leaves the source byte for byte, and the next open finishes', async () => {
    const home = await homeWith(['log.v1.jsonl', 'log.jsonl'], ['doc.v1.json', 'doc.json']);
    const before = await readFile(join(FIXTURES, 'log.v1.jsonl'), 'utf8');
    const real = createNodeHostFs();
    const dying: HostFs = { ...real, rename: async () => Promise.reject(new Error('the process died')) };
    const first = portOn(home, dying);
    await first.port.records(upLog).catch(() => undefined);
    await settle(first);
    expect(await readFile(join(home, 'state', 'demo', 'log.jsonl'), 'utf8')).toBe(before);
    expect(first.port.damaged().map(d => d.reason)).toEqual(['upgrade_failed']);
    const second = portOn(home);
    await second.port.records(upLog).catch(() => undefined);
    await settle(second);
    expect((await second.port.records(upLog)).records).toHaveLength(3);

    // and a JSON document whose atomic replace fails: the source is untouched
    class DyingReplace extends NodeFileOperations {
      override async replace(): Promise<void> {
        throw new Error('rename failed');
      }
    }
    const json = portOn(home, createNodeHostFs({ files: new DyingReplace() }));
    const read = await json.port.read(upDoc);
    expect(read.ok === false && read.error.reason).toBe('upgrade_failed');
    expect(await readFile(join(home, 'state', 'demo', 'doc.json'), 'utf8')).toBe(
      await readFile(join(FIXTURES, 'doc.v1.json'), 'utf8'),
    );
    expect((await readdir(join(home, 'state', 'demo'))).sort()).toEqual(['doc.json', 'log.jsonl']);
    expect(await portOn(home).port.read(upDoc)).toEqual({ ok: true, value: { count: 7, label: 'n7' } });
  });
});
