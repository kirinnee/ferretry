/** A saved offset is trusted only over the last line saved WITH it: after another file was followed, after a host restart, and never when that proof is missing. */
import { expect, test } from 'bun:test';
import type { BusPayload } from '@ferretry/kernel/contract/bus';
import type { TailHost } from '../../../tail/lib/host.ts';
import { line, memoryFiles, placingTranslator, settle, tailRig } from './support.ts';

const FILE_A = '/demo/a.jsonl';
const FILE_B = '/demo/b.jsonl';
const attach = (file: string) => ({ ferretId: 'oak', harness: 'fake', file });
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
const gapTexts = (r: ReturnType<typeof tailRig>) =>
  (r.db.raw.query("SELECT record_id FROM tail_log WHERE record_id LIKE '%gap%'").all() as unknown[]).length;
/** The checkpoint the log holds for the ferret, as the host saved it. */
const saved = (r: ReturnType<typeof tailRig>): { sources: Record<string, { proof?: unknown }> } =>
  JSON.parse(
    (r.db.raw.query("SELECT cursors FROM tail_view WHERE ferret = 'oak'").get() as { cursors: string }).cursors,
  );
const unsave = (r: ReturnType<typeof tailRig>): void => {
  const checkpoint = saved(r);
  for (const entry of Object.values(checkpoint.sources)) delete entry.proof;
  r.db.raw.query("UPDATE tail_view SET cursors = ? WHERE ferret = 'oak'").run(JSON.stringify(checkpoint));
};

test('the checkpoint saves the last line beside the offset', async () => {
  const { files, rig: host } = rig();
  files.append(FILE_A, line('one'));
  await call(host.host, 'tails.attach', attach(FILE_A));
  await settle();
  await call(host.host, 'tails.fence', { ferretId: 'oak' });
  await host.host.stop();
  const entries = Object.values(saved(host).sources);
  expect(entries.some(entry => entry.proof !== undefined)).toBe(true);
});

test("A -> B, A's last line changed while it was unfollowed, back to A: the changed row is read, a gap is said and the generation moves", async () => {
  const { files, rig: host } = rig();
  files.append(FILE_A, line('one'));
  await call(host.host, 'tails.attach', attach(FILE_A));
  await settle();
  const first = (await call(host.host, 'tails.fence', { ferretId: 'oak' })) as unknown as {
    value: { generation: number };
  };
  files.append(FILE_B, line('b-row'));
  expect((await call(host.host, 'tails.attach', attach(FILE_B))).ok).toBe(true);
  await settle();
  files.truncate(FILE_A, line('two')); // the same file, the same length, another last line
  const gapsBefore = gapTexts(host);
  expect((await call(host.host, 'tails.attach', attach(FILE_A))).ok).toBe(true);
  const fence = (await call(host.host, 'tails.fence', { ferretId: 'oak' })) as unknown as {
    ok: boolean;
    value: { generation: number };
  };
  await host.host.stop();
  // Never a clean fence over rows it had not read: the changed row is in the log, the gap is said, the generation moved.
  expect(ids(host)).toContain('two');
  expect(gapTexts(host)).toBeGreaterThan(gapsBefore);
  if (fence.ok) expect(fence.value.generation).toBeGreaterThan(first.value.generation);
});

test('a host restart over a changed last line: no clean fence, a gap, the new row read', async () => {
  const { files, rig: host } = rig();
  files.append(FILE_A, line('one'));
  await call(host.host, 'tails.attach', attach(FILE_A));
  await settle();
  await call(host.host, 'tails.fence', { ferretId: 'oak' });
  await host.restart('next');
  files.truncate(FILE_A, line('two'));
  await call(host.host, 'tails.attach', attach(FILE_A));
  const fence = await call(host.host, 'tails.fence', { ferretId: 'oak' });
  const gaps = gapTexts(host);
  const next = await call(host.host, 'tails.fence', { ferretId: 'oak' });
  await host.host.stop();
  expect(ids(host)).toContain('two');
  expect(gaps).toBeGreaterThan(0);
  expect(fence.ok).toBe(false);
  expect(next.ok).toBe(true);
});

test('a host restart with no saved proof does not trust the offset: no clean fence, a gap', async () => {
  const { files, rig: host } = rig();
  files.append(FILE_A, line('one'));
  await call(host.host, 'tails.attach', attach(FILE_A));
  await settle();
  await call(host.host, 'tails.fence', { ferretId: 'oak' });
  await host.host.stop();
  unsave(host);
  await host.restart('next');
  await call(host.host, 'tails.attach', attach(FILE_A));
  const fence = await call(host.host, 'tails.fence', { ferretId: 'oak' });
  const gaps = gapTexts(host);
  const next = await call(host.host, 'tails.fence', { ferretId: 'oak' });
  await host.host.stop();
  expect(gaps).toBeGreaterThan(0);
  expect(fence.ok).toBe(false);
  expect(next.ok).toBe(true);
});

test('a restart over an unchanged file trusts the offset: a clean fence, no gap', async () => {
  const { files, rig: host } = rig();
  files.append(FILE_A, line('one'));
  await call(host.host, 'tails.attach', attach(FILE_A));
  await settle();
  await call(host.host, 'tails.fence', { ferretId: 'oak' });
  await host.restart('next');
  files.append(FILE_A, line('two'));
  await call(host.host, 'tails.attach', attach(FILE_A));
  await settle();
  const fence = await call(host.host, 'tails.fence', { ferretId: 'oak' });
  await host.host.stop();
  expect(fence.ok).toBe(true);
  expect(gapTexts(host)).toBe(0);
  expect(ids(host)).toEqual(['one', 'two']);
});
