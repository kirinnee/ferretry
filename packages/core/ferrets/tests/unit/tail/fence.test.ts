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
  expect(answer).toEqual({ ok: true, value: { head: { epoch: 1, seq: 2 } } });
  expect(during).toEqual(['one', 'two']);
  expect(next).toEqual({ ok: true, value: { head: { epoch: 1, seq: 3 } } });
});

test('a log with no row yet answers a null head', async () => {
  const { files, rig: host } = rig();
  files.append(FILE, '');
  await call(host.host, 'tails.attach', attach);
  await settle();
  expect(await call(host.host, 'tails.fence', { ferretId: 'oak' })).toEqual({ ok: true, value: { head: null } });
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
  expect(await mirror.fence('oak')).toEqual({ head: { epoch: 1, seq: 1 } });
  expect(await mirror.fence('elsewhere')).toBeUndefined();
  expect(connection.daemonT.sent.filter(frame => frame.t === 'req' && frame.method === 'tails.fence')).toHaveLength(1);
  mirror.unlink();
  await host.host.stop();
});
