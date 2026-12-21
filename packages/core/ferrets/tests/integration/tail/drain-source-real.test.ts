/** The host over a REAL folder: the source a detach names is the one the rows of that same real file carry. */
import { afterEach, expect, test } from 'bun:test';
import { appendFile, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { UnifiedRecord } from '../../../contract/index.ts';
import { nodeTranscriptFiles } from '../../../tail/adapters/transcript-files.ts';
import { line, placingTranslator, settle, tailRig } from '../../unit/tail/support.ts';

const parents: string[] = [];
afterEach(async () => {
  for (const parent of parents.splice(0)) await rm(parent, { recursive: true, force: true });
});

test('a detach names the source of the real file, equal to the identity its rows carry', async () => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'ferretry-drain-source-')));
  parents.push(dir);
  const file = join(dir, 'real.jsonl');
  await writeFile(file, '');
  const files = nodeTranscriptFiles({ roots: [dir], watch: () => () => undefined });
  const proved = await files.read(file, 0, 0);
  const sourceId = proved.ok ? proved.value.sourceId : undefined;
  const rig = tailRig({ files, translators: () => placingTranslator });
  const handler = (method: string) => rig.host.handlers[method]!;
  await handler('tails.attach')({ ferretId: 'oak', harness: 'fake', file });
  await settle();
  await appendFile(file, line('one') + line('two'));
  const answer = await handler('tails.detach')({ ferretId: 'oak' });
  const read = await handler('tails.read')({ ferretId: 'oak', epoch: 1, after: 0 });
  await rig.host.stop();
  const rows = read.ok ? (read.value as { records: UnifiedRecord[] }).records : [];
  expect(rows.map(row => row.recordId)).toEqual(['one', 'two']);
  // A filesystem that reports no birth time proves no source: then rows and reply both say nothing, and the path is in neither.
  expect(rows.map(row => row.source?.identity)).toEqual([sourceId, sourceId]);
  expect(answer.ok ? (answer.value as { source?: string }).source : 'refused').toEqual(sourceId);
  expect(JSON.stringify([answer, rows])).not.toContain(dir);
});
