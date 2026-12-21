/** The fence: the host reads the transcript to its current end and answers the log head, so a row is before it or after it, never between. */
import { expect, test } from 'bun:test';
import type { BusPayload } from '@ferretry/kernel/contract/bus';
import type { TailHost } from '../../../tail/lib/host.ts';
import { createTailMirror } from '../../../tail/lib/mirror.ts';
import { line, memoryFiles, nextId, placingTranslator, settle, tailRig } from './support.ts';

const FILE = '/demo/fence.jsonl';
const attach = { ferretId: 'oak', harness: 'fake', file: FILE };
const call = (host: TailHost, method: string, body: BusPayload) => {
  const handler = host.handlers[method];
  if (handler === undefined) throw new Error('the test host must serve the method');
  return handler(body);
};
/** The 16-hex source the in-memory file names (the first file it ever held). */
const SOURCE = 'aaaaaaaaaaaaaaa1';
type FenceResult = { readonly value: { readonly attachment: string } };
const rig = () => {
  const files = memoryFiles({ sourced: true });
  return { files, rig: tailRig({ files: { ...files, watch: () => () => {} }, translators: () => placingTranslator }) };
};
const ids = (r: ReturnType<typeof tailRig>) =>
  (r.db.raw.query('SELECT record_id FROM tail_log ORDER BY g').all() as { record_id: string }[]).map(
    row => row.record_id,
  );

test('the fence answers the head after reading rows the file had written but nobody had been told about', async () => {
  const { files, rig: host } = rig();
  files.append(FILE, '');
  await call(host.host, 'tails.attach', attach);
  await settle();
  files.append(FILE, line('one') + line('two'));
  const answer = await call(host.host, 'tails.fence', { ferretId: 'oak' });
  const during = ids(host);
  files.append(FILE, line('three'));
  const next = await call(host.host, 'tails.fence', { ferretId: 'oak' });
  await host.host.stop();
  expect(answer).toMatchObject({ ok: true, value: { head: { epoch: 1, seq: 2 }, source: SOURCE } });
  expect(during).toEqual(['one', 'two']);
  expect(next).toMatchObject({ ok: true, value: { head: { epoch: 1, seq: 3 }, source: SOURCE } });
  // One attachment throughout: both fences name the same one, and it is never a path.
  expect((answer as unknown as FenceResult).value.attachment).toBe((next as unknown as FenceResult).value.attachment);
  expect(JSON.stringify(answer)).not.toContain(FILE);
});

test('a log with no row yet answers a null head', async () => {
  const { files, rig: host } = rig();
  files.append(FILE, '');
  await call(host.host, 'tails.attach', attach);
  await settle();
  expect(await call(host.host, 'tails.fence', { ferretId: 'oak' })).toMatchObject({
    ok: true,
    value: { head: null, source: SOURCE },
  });
  await host.host.stop();
});

test('an unfinished last line, an unreadable file or a ferret that is not tailed is refused, with no head', async () => {
  for (const kind of ['partial', 'unreadable', 'missing', 'untailed'] as const) {
    const { files, rig: host } = rig();
    if (kind !== 'missing') files.append(FILE, '');
    if (kind !== 'untailed') await call(host.host, 'tails.attach', attach);
    await settle();
    if (kind === 'partial') files.append(FILE, line('whole') + '{"id":"unfinished"');
    if (kind === 'unreadable') files.unreadable = true;
    const answer = await call(host.host, 'tails.fence', { ferretId: 'oak' });
    await host.host.stop();
    expect(answer.ok).toBe(false);
  }
});

test('a fence waits behind a detach of the same ferret and then finds nothing tailed', async () => {
  const { files, rig: host } = rig();
  files.append(FILE, line('one'));
  await call(host.host, 'tails.attach', attach);
  await settle();
  const detaching = call(host.host, 'tails.detach', { ferretId: 'oak' });
  const fencing = call(host.host, 'tails.fence', { ferretId: 'oak' });
  await detaching;
  expect((await fencing).ok).toBe(false);
  await host.host.stop();
});

test('through the mirror: the head is the one the mirror will hold, and a ferret on another machine is not asked', async () => {
  const { files, rig: host } = rig();
  files.append(FILE, '');
  const connection = await host.connect();
  const mirror = createTailMirror({
    clock: host.time,
    newId: nextId,
    onThisMachine: ferret => ferret !== 'elsewhere',
  });
  expect(await mirror.fence('oak')).toBeUndefined(); // no link yet
  await mirror.link(connection.peer);
  await mirror.attach('oak', 'fake', FILE);
  await settle();
  files.append(FILE, line('one'));
  expect(await mirror.fence('oak')).toMatchObject({ head: { epoch: 1, seq: 1 }, source: SOURCE });
  expect(await mirror.fence('elsewhere')).toBeUndefined();
  expect(connection.daemonT.sent.filter(frame => frame.t === 'req' && frame.method === 'tails.fence')).toHaveLength(1);
  mirror.unlink();
  await host.host.stop();
});

test('every attach is another attachment: a fence before it and a fence after it never name the same one', async () => {
  const { files, rig: host } = rig();
  files.append(FILE, line('one'));
  files.append('/demo/other.jsonl', line('history'));
  await call(host.host, 'tails.attach', attach);
  await settle();
  const first = (await call(host.host, 'tails.fence', { ferretId: 'oak' })) as unknown as FenceResult & {
    value: { source: string };
  };
  const again = (await call(host.host, 'tails.fence', { ferretId: 'oak' })) as unknown as FenceResult;
  await call(host.host, 'tails.attach', { ...attach, file: '/demo/other.jsonl' });
  await settle();
  const second = (await call(host.host, 'tails.fence', { ferretId: 'oak' })) as unknown as FenceResult & {
    value: { source: string };
  };
  await call(host.host, 'tails.attach', { ...attach, file: '/demo/other.jsonl' }); // the same file again is still another attachment
  const third = (await call(host.host, 'tails.fence', { ferretId: 'oak' })) as unknown as FenceResult;
  await host.host.stop();
  expect(again.value.attachment).toBe(first.value.attachment);
  expect(second.value.attachment).not.toBe(first.value.attachment);
  expect(second.value.source).not.toBe(first.value.source);
  expect(third.value.attachment).not.toBe(second.value.attachment);
});

test('a file with no proved source is fenced without a source (nothing can be bound to it)', async () => {
  const files = memoryFiles(); // no birth time: no source
  const host = tailRig({ files: { ...files, watch: () => () => {} }, translators: () => placingTranslator });
  files.append(FILE, line('one'));
  await call(host.host, 'tails.attach', attach);
  await settle();
  const answer = (await call(host.host, 'tails.fence', { ferretId: 'oak' })) as unknown as {
    ok: boolean;
    value: object;
  };
  await host.host.stop();
  expect(answer.ok).toBe(true);
  expect(answer.value).not.toHaveProperty('source');
  expect(answer.value).toHaveProperty('attachment');
});

test('a file truncated and written over in place, regrown to the saved offset, is not certified: its new rows are read and the generation moves', async () => {
  const { files, rig: host } = rig();
  files.append(FILE, line('one'));
  await call(host.host, 'tails.attach', attach);
  await settle();
  const first = (await call(host.host, 'tails.fence', { ferretId: 'oak' })) as unknown as {
    value: { generation: number };
  };
  files.truncate(FILE, line('two')); // the same file by identity, other bytes, the same length as before
  const answer = await call(host.host, 'tails.fence', { ferretId: 'oak' });
  const during = ids(host);
  const next = (await call(host.host, 'tails.fence', { ferretId: 'oak' })) as unknown as {
    ok: boolean;
    value: { source: string; generation: number };
  };
  await host.host.stop();
  // The drain that found the rebuilt file proves nothing: no head, no source.
  expect(answer.ok).toBe(false);
  // Its contents were read again, from the start.
  expect(during).toContain('two');
  expect(next.ok).toBe(true);
  expect(next.value.source).toBe(SOURCE);
  expect(next.value.generation).toBeGreaterThan(first.value.generation);
});

test('a detach after the same rewrite reports the read as unread and names no source', async () => {
  const { files, rig: host } = rig();
  files.append(FILE, line('one'));
  await call(host.host, 'tails.attach', attach);
  await settle();
  files.truncate(FILE, line('two'));
  const answer = await call(host.host, 'tails.detach', { ferretId: 'oak' });
  await host.host.stop();
  expect(answer).toMatchObject({ ok: true, value: { unread: true } });
  expect(JSON.stringify(answer)).not.toContain('"source"');
});

test('a file switched away and back at one path (A -> B -> A) moves the generation at the next fence, with no attach', async () => {
  const files = memoryFiles({ sourced: true });
  const host = tailRig({ files, translators: () => placingTranslator });
  files.append(FILE, line('a-row'));
  await call(host.host, 'tails.attach', attach);
  await settle();
  const first = (await call(host.host, 'tails.fence', { ferretId: 'oak' })) as unknown as {
    value: { generation: number; attachment: string };
  };
  files.replace(FILE, line('b-row'));
  await settle();
  files.restore(FILE, line('a-row') + line('a-late'), 1);
  await settle();
  const second = (await call(host.host, 'tails.fence', { ferretId: 'oak' })) as unknown as {
    value: { generation: number; attachment: string; source: string };
  };
  await host.host.stop();
  expect(second.value.attachment).toBe(first.value.attachment);
  expect(second.value.source).toBe(SOURCE);
  expect(second.value.generation).toBeGreaterThanOrEqual(first.value.generation + 2);
});

/** A host whose log head is read through a hook: a test makes it fail, or changes the world while the head is being read. */
const hooked = () => {
  const files = memoryFiles({ sourced: true });
  const hooks: { head?: () => Promise<boolean | void> } = {};
  const host = tailRig(
    { files, translators: () => placingTranslator },
    reader => ({
      ...reader,
      head: async ferret =>
        (await hooks.head?.()) === false
          ? { ok: false, error: { kind: 'failed', message: 'the log is unreadable' } }
          : await reader.head(ferret),
    }),
    { sourced: true },
  );
  return { files, hooks, host: host.host };
};
const errorOf = (answer: unknown): string | undefined => {
  const result = answer as { ok: boolean; error?: { code: string; reason?: string } };
  return result.ok ? undefined : `${result.error?.code}:${result.error?.reason}`;
};

test('a log head that cannot be read refuses the fence: it would not separate what came before from what came after', async () => {
  const { files, hooks, host } = hooked();
  files.append(FILE, line('one'));
  await call(host, 'tails.attach', attach);
  await settle();
  hooks.head = async () => false;
  expect(errorOf(await call(host, 'tails.fence', { ferretId: 'oak' }))).toBe('refused:log-unreadable');
  await host.stop();
});

test('a file that is changed for another while the head is read makes the pair unprovable: the fence is refused', async () => {
  const { files, hooks, host } = hooked();
  files.append(FILE, line('one'));
  await call(host, 'tails.attach', attach);
  await settle();
  hooks.head = async () => {
    // The followed path is another file now, and the wake has read it: rows of another generation are in the head.
    files.replace(FILE, line('other'));
    await settle();
  };
  expect(errorOf(await call(host, 'tails.fence', { ferretId: 'oak' }))).toBe('refused:fence-incomplete');
  hooks.head = undefined;
  expect(await call(host, 'tails.fence', { ferretId: 'oak' })).toMatchObject({ ok: true });
  await host.stop();
});
