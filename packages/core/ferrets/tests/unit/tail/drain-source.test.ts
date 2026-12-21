/** What a detach tells about the file it read to its end: the file's PROVED source (the 16 hex its rows carry), never its path. */
import { expect, test } from 'bun:test';
import type { BusPayload } from '@ferretry/kernel/contract/bus';
import type { UnifiedRecord } from '../../../contract/index.ts';
import { DetachReplySchema } from '../../../tail/lib/api.ts';
import type { TailHost } from '../../../tail/lib/host.ts';
import { createTailMirror } from '../../../tail/lib/mirror.ts';
import { line, memoryFiles, nextId, placingTranslator as placing, settle, tailRig } from './support.ts';

const FILE = '/demo/source.jsonl';
const attach = { ferretId: 'oak', harness: 'fake', file: FILE };
const call = (host: TailHost, method: string, body: BusPayload) => {
  const handler = host.handlers[method];
  if (handler === undefined) throw new Error('the test host must serve the method');
  return handler(body);
};

const rig = (sourced: boolean) => {
  const files = memoryFiles({ sourced });
  return {
    files,
    rig: tailRig({ files: { ...files, watch: () => () => {} }, translators: () => placing }),
  };
};

test('the detach reply names the source its rows carry, and the path is nowhere in it', async () => {
  const { files, rig: host } = rig(true);
  files.append(FILE, '');
  await call(host.host, 'tails.attach', attach);
  await settle();
  files.append(FILE, line('one') + line('two'));
  const answer = await call(host.host, 'tails.detach', { ferretId: 'oak' });
  const read = await call(host.host, 'tails.read', { ferretId: 'oak', epoch: 1, after: 0 });
  await host.host.stop();
  const rows = read.ok ? (read.value as unknown as { records: UnifiedRecord[] }).records : [];
  const identities = rows.map(row => row.source?.identity);
  expect(identities).toEqual(['aaaaaaaaaaaaaaa1', 'aaaaaaaaaaaaaaa1']);
  expect(answer).toEqual({ ok: true, value: { head: { epoch: 1, seq: 2 }, source: 'aaaaaaaaaaaaaaa1' } });
  expect(JSON.stringify(answer)).not.toContain(FILE);
});

test('a file with no proved source (no birth time) gives a complete detach and NO source', async () => {
  const { files, rig: host } = rig(false);
  files.append(FILE, '');
  await call(host.host, 'tails.attach', attach);
  await settle();
  files.append(FILE, line('one'));
  const answer = await call(host.host, 'tails.detach', { ferretId: 'oak' });
  await host.host.stop();
  expect(answer).toEqual({ ok: true, value: { head: { epoch: 1, seq: 1 } } });
});

test('a repeated detach (a lost answer) names the same source', async () => {
  const { files, rig: host } = rig(true);
  files.append(FILE, '');
  await call(host.host, 'tails.attach', attach);
  await settle();
  files.append(FILE, line('one'));
  const first = await call(host.host, 'tails.detach', { ferretId: 'oak' });
  const again = await call(host.host, 'tails.detach', { ferretId: 'oak' });
  await host.host.stop();
  expect(again).toEqual(first);
  expect(again).toMatchObject({ ok: true, value: { source: 'aaaaaaaaaaaaaaa1' } });
});

test('an unfinished last line, an unreadable or a missing file leaves the source off', async () => {
  for (const kind of ['partial', 'unreadable', 'missing'] as const) {
    const { files, rig: host } = rig(true);
    if (kind !== 'missing') files.append(FILE, '');
    await call(host.host, 'tails.attach', attach);
    await settle();
    if (kind === 'partial') files.append(FILE, '{"id":"unfinished"');
    if (kind === 'unreadable') files.unreadable = true;
    const answer = await call(host.host, 'tails.detach', { ferretId: 'oak' });
    await host.host.stop();
    expect(JSON.stringify(answer)).not.toContain('source');
  }
});

test('a file replaced after the snapshot proves neither object', async () => {
  const files = memoryFiles({ sourced: true });
  let replace = false;
  const host = tailRig({
    translators: () => placing,
    files: {
      ...files,
      watch: () => () => {},
      read: async (file, from, max) => {
        const result = await files.read(file, from, max);
        if (max === 0 && replace) {
          replace = false;
          files.replace(FILE, line('fresh') + line('unread'));
        }
        return result;
      },
    },
  });
  files.append(FILE, '');
  await call(host.host, 'tails.attach', attach);
  await settle();
  files.append(FILE, line('stale'));
  replace = true;
  const answer = await call(host.host, 'tails.detach', { ferretId: 'oak' });
  await host.host.stop();
  expect(JSON.stringify(answer)).not.toContain('source');
});

test('the reply is only read with a source of 16 lowercase hex', () => {
  const head = { epoch: 1, seq: 1 };
  expect(DetachReplySchema.safeParse({ head, source: 'aaaaaaaaaaaaaaa1' }).success).toBe(true);
  for (const source of ['/demo/source.jsonl', 'AAAAAAAAAAAAAAAA', 'aaaa', 'i:1:2', ''])
    expect(DetachReplySchema.safeParse({ head, source }).success).toBe(false);
  // A source goes only with a read that was complete.
  expect(DetachReplySchema.safeParse({ head, unread: true, source: 'aaaaaaaaaaaaaaa1' }).success).toBe(false);
});

test('through the mirror: the callback gets the source of the file the rows came from', async () => {
  const { files, rig: host } = rig(true);
  files.append(FILE, '');
  const connection = await host.connect();
  const told: string[] = [];
  const mirror = createTailMirror({
    clock: host.time,
    newId: nextId,
    onDrained: (_ferret, source) => told.push(source),
  });
  await mirror.link(connection.peer);
  await mirror.attach('oak', 'fake', FILE);
  await settle();
  const leave = mirror.view('oak')?.subscribe(() => {});
  files.append(FILE, line('one'));
  await mirror.detach('oak');
  const rows = mirror.view('oak')?.all() ?? [];
  leave?.();
  mirror.unlink();
  await host.host.stop();
  expect(told).toEqual([rows[0]?.source?.identity ?? 'no row']);
  expect(told).toEqual(['aaaaaaaaaaaaaaa1']);
});
