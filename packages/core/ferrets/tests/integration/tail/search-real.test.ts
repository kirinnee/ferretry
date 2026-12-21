/**
 * Search and around-a-record over the bus, on a REAL transcript folder: a host tails a real file, the rows land in a real SQL log,
 * and a daemon-side peer asks `tails.search` and `tails.around` by record id (what a search hit jumps with). Masks that are not
 * ready refuse both, in words.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { appendFile, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { nodeTranscriptFiles } from '../../../tail/adapters/transcript-files.ts';
import { nextId, line, placingTranslator, settle, tailRig } from '../../unit/tail/support.ts';

const parents: string[] = [];
afterEach(async () => {
  for (const parent of parents.splice(0)) await rm(parent, { recursive: true, force: true });
});
const KINDS = ['user', 'assistant-text', 'tool-call', 'tool-result'] as const;

async function tailed(over: Parameters<typeof tailRig>[0] = {}) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'ferretry-tail-search-')));
  parents.push(dir);
  const file = join(dir, 'real.jsonl');
  await writeFile(file, '');
  const rig = tailRig({ files: nodeTranscriptFiles({ roots: [dir] }), translators: () => placingTranslator, ...over });
  rig.host.start();
  const { peer } = await rig.connect();
  await peer.call(nextId(), 'tails.attach', { ferretId: 'oak', harness: 'fake', file });
  await settle();
  const lines = Array.from({ length: 30 }, (_, i) =>
    line(`m${i + 1}`, i % 4 === 0 ? `a Needle in line ${i + 1}` : `plain line ${i + 1}`),
  ).join('');
  await appendFile(file, lines);
  await rig.host.handlers['tails.detach']!({ ferretId: 'oak' });
  await settle();
  return { rig, peer };
}

describe('search and around-a-record on a real transcript, over the bus', () => {
  test('a search finds the rows newest first, and an around by the hit record id gives the row with its neighbours', async () => {
    const { rig, peer } = await tailed();
    const found = await peer.call(nextId(), 'tails.search', {
      ferretId: 'oak',
      query: 'needle',
      kinds: [...KINDS],
      before: null,
    });
    if (!found.ok) throw new Error('refused');
    expect(found.value.records.map(record => record.recordId)).toEqual([
      'm29',
      'm25',
      'm21',
      'm17',
      'm13',
      'm9',
      'm5',
      'm1',
    ]);
    expect(found.value.more).toBeNull();
    expect(found.value.scanned).toBe(30);
    const hit = found.value.records[3]?.recordId ?? '';
    const around = await peer.call(nextId(), 'tails.around', { ferretId: 'oak', recordId: hit, before: 2, after: 2 });
    if (!around.ok) throw new Error('refused');
    expect(around.value.hit).toBe('m17');
    expect(around.value.records.map(record => record.recordId)).toEqual(['m15', 'm16', 'm17', 'm18', 'm19']);
    const gone = await peer.call(nextId(), 'tails.around', { ferretId: 'oak', recordId: 'nope', before: 2, after: 2 });
    expect(gone.ok && gone.value).toMatchObject({ hit: null, records: [] });
    await rig.host.stop();
  });

  test('masks that are not ready refuse a search and an around, in words', async () => {
    const masks = { ready: true };
    // The rows are written while the masks are ready; they are then asked for while the masks are away.
    const { rig, peer } = await tailed({ masker: { mask: (text: string) => text, ready: () => masks.ready } as never });
    masks.ready = false;
    for (const [method, body] of [
      ['tails.search', { ferretId: 'oak', query: 'needle', kinds: [...KINDS], before: null }],
      ['tails.around', { ferretId: 'oak', recordId: 'm1', before: 2, after: 2 }],
    ] as const) {
      const answer = await peer.call(nextId(), method, body as never);
      expect([
        method,
        answer.ok ? 'ok' : answer.error.code === 'refused' ? answer.error.reason : answer.error.code,
      ]).toEqual([method, 'masks-unavailable']);
    }
    await rig.host.stop();
  });
});
