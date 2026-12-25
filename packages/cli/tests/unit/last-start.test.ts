/** What the last start said about the copy of the data is read back for `fy daemon status`, with no daemon needed. */
import { afterEach, describe, expect, it } from 'bun:test';
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { readLastStart } from '../../src/adapters/daemon/last-start.ts';

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

async function home(record?: unknown): Promise<string> {
  const root = await mkdtemp(`${tmpdir()}/fy-last-start-`);
  roots.push(root);
  mkdirSync(`${root}/backups`, { recursive: true });
  if (record !== undefined) writeFileSync(`${root}/backups/last-start.json`, JSON.stringify(record));
  return root;
}

describe('the last start, read from the home', () => {
  it('a refused start is said with its sentence', async () => {
    const h = await home({ format: 1, at: 1, kind: 'refused', sentence: 'Ferretry needs 120 MB free. Nothing was changed.' });
    expect(await readLastStart(h)).toBe('the last start was refused: Ferretry needs 120 MB free. Nothing was changed.');
  });

  it('a start that went on with no copy says so', async () => {
    const h = await home({ format: 1, at: 1, kind: 'without-copy', sentence: 'started without a copy for want of room' });
    expect(await readLastStart(h)).toBe(
      'the last start went on without a copy of your data: started without a copy for want of room',
    );
  });

  it('no file, a damaged file, a wrong shape and a link are all nothing', async () => {
    expect(await readLastStart(await home())).toBeUndefined();
    const damaged = await home();
    writeFileSync(`${damaged}/backups/last-start.json`, '{not json');
    expect(await readLastStart(damaged)).toBeUndefined();
    expect(await readLastStart(await home({ format: 2, kind: 'refused' }))).toBeUndefined();
    const linked = await home();
    writeFileSync(`${linked}/elsewhere.json`, JSON.stringify({ format: 1, at: 1, kind: 'refused', sentence: 'x' }));
    symlinkSync(`${linked}/elsewhere.json`, `${linked}/backups/last-start.json`);
    expect(await readLastStart(linked)).toBeUndefined();
  });
});
