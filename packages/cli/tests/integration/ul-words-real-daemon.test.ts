import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bootRealDaemon, type RealDaemon } from './support/real-daemon.ts';

/**
 * THE WORDS OF AN ITEM, with the real `fy` and a real `fyd`: the command a ferret is told (`plugins/ul/daemon/launch-parts.ts`) explains a
 * word on an item it raised, `fy ul show` prints it, another ferret finds no such item, and a damaged file is said and left as it is.
 * A test host answers a damaged file otherwise than the real state port does, so this is proved here.
 */
setDefaultTimeout(120_000);

const ITEM = `type: got-it
newTopic: "Small questions"
title: "The disk at home is full"
about: "You asked: is there room left?"
where: "The NAS holds no more photos."
need: "Press Got it."
tabs: not-needed
after: "Nothing more."
`;

let daemon: RealDaemon;
let dir: string;
beforeAll(async () => {
  daemon = await bootRealDaemon([
    { id: 'ul-lead', mode: 'auto' },
    { id: 'ul-other', mode: 'auto' },
  ]);
  dir = await mkdtemp(join(tmpdir(), 'fy-ul-words-'));
});
afterAll(async () => {
  await daemon?.dispose();
  if (dir !== undefined) await rm(dir, { recursive: true, force: true });
});

describe('fy ul, with the real CLI and a real daemon', () => {
  it('explains a word on an item, prints it, hides it from another ferret, and says when its file is damaged', async () => {
    const file = join(dir, 'item.yaml');
    await writeFile(file, ITEM);
    const added = await daemon.fy('ul-lead', ['agenda', 'add', '--file', file]);
    expect([added.code, added.err]).toEqual([0, '']);
    const id = /item (A[1-9][0-9]*) created/u.exec(added.out)?.[1] ?? '';
    expect(id, added.out).not.toBe('');

    const set = await daemon.fy('ul-lead', ['ul', 'set', id, 'NAS|home disk=The disk at home']);
    expect([set.code, set.err]).toEqual([0, '']);
    for (const who of ['ul-lead', 'owner']) {
      const shown = await daemon.fy(who, ['ul', 'show', id]);
      expect([shown.code, shown.out, shown.err]).toEqual([0, 'NAS: The disk at home\n', '']);
    }
    const stranger = await daemon.fy('ul-other', ['ul', 'show', id]);
    expect(stranger.code).not.toBe(0);
    expect(stranger.out).toBe('');

    const kept = join(daemon.home, 'state', 'ul', 'words', `item-${id}.json`);
    await writeFile(kept, '{ cut off');
    for (const args of [
      ['ul', 'show', id],
      ['ul', 'set', id, 'bed=A strip of earth'],
    ]) {
      const refused = await daemon.fy('ul-lead', args);
      expect([refused.code === 0, refused.out]).toEqual([false, '']);
      expect(refused.err).toContain('cannot be read');
    }
    expect(await readFile(kept, 'utf8')).toBe('{ cut off');
  });
});
