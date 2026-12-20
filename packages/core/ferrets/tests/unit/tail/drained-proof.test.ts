import { expect, test } from 'bun:test';
import type { BusPayload, BusPeer, BusRequestId } from '@ferretry/kernel/contract/bus';
import type { TailsApi } from '../../../tail/lib/api.ts';
import { createTailMirror } from '../../../tail/lib/mirror.ts';
import { line, memoryFiles, nextId, settle, tailRig } from './support.ts';

const FILE = '/invented/transcript.jsonl';

async function scenario(
  kind: 'complete' | 'empty' | 'partial' | 'missing' | 'hanging',
  loseAnswer = false,
  followed = true,
) {
  const files = memoryFiles();
  const late = Promise.withResolvers<void>();
  let hanging = false;
  const host = tailRig({
    files: {
      ...files,
      watch: () => () => {},
      read: async (file, from, max) => {
        if (hanging && max === 0) await late.promise;
        return files.read(file, from, max);
      },
    },
  });
  if (kind !== 'missing') files.append(FILE, '');
  const connection = await host.connect();
  const via = loseAnswer
    ? ({
        ...connection.peer,
        call: async (id: BusRequestId, method: string, body: BusPayload, options: unknown) => {
          const answer = await connection.peer.call(id, method as never, body as never, options as never);
          return method === 'tails.detach'
            ? { ok: false, error: { code: 'closed', sentence: 'Invented lost detach answer.' } }
            : answer;
        },
      } as unknown as BusPeer<TailsApi>)
    : connection.peer;
  const proofs: { ferret: string; file: string | undefined }[] = [];
  const mirror = createTailMirror({
    clock: host.time,
    newId: nextId,
    onDrained: (ferret, file) => proofs.push({ ferret, file }),
  });
  await mirror.link(via);
  await mirror.attach('oak', 'fake', FILE);
  await settle();
  const leave = followed ? mirror.view('oak')?.subscribe(() => {}) : undefined;
  if (kind === 'complete' || kind === 'hanging') files.append(FILE, line('final'));
  if (kind === 'partial') files.append(FILE, '{"id":"unfinished"');
  hanging = kind === 'hanging';
  const detaching = mirror.detach('oak');
  await settle();
  if (hanging)
    for (let second = 0; second < 35; second += 1) {
      await host.time.advance(1_000);
      await settle();
    }
  await detaching;
  return {
    host,
    mirror,
    proofs,
    connection,
    late,
    cleanup: async () => {
      late.resolve();
      leave?.();
      mirror.unlink();
      await host.host.stop();
    },
  };
}

test('a real final file read and a real empty log read prove the captured file once', async () => {
  const r = await scenario('complete');
  expect(r.proofs).toEqual([{ ferret: 'oak', file: FILE }]);
  expect(
    r.mirror
      .view('oak')
      ?.all()
      .map(row => row.recordId),
  ).toEqual(['final']);
  const reads = r.connection.daemonT.sent.filter(frame => frame.t === 'req' && frame.method === 'tails.read');
  expect(reads.at(-1)).toMatchObject({ body: { after: 1 } });
  expect(reads).toHaveLength(2);
  r.mirror.unlink();
  await r.mirror.link((await r.host.connect()).peer);
  expect(r.proofs).toHaveLength(1);
  await r.cleanup();
});

test('an empty real file still needs a followed window and an actual empty log read', async () => {
  const r = await scenario('empty');
  expect(r.proofs).toEqual([{ ferret: 'oak', file: FILE }]);
  expect(r.connection.daemonT.sent.filter(frame => frame.t === 'req' && frame.method === 'tails.read')).toHaveLength(1);
  await r.cleanup();
});

for (const kind of ['partial', 'missing', 'hanging'] as const)
  test(`a real ${kind} final file never proves absence, even after a successful detach and log catch-up`, async () => {
    const r = await scenario(kind);
    expect(r.mirror.retained().detached).toBe(0);
    expect(r.proofs).toEqual([]);
    r.late.resolve();
    await settle();
    expect(r.proofs).toEqual([]);
    await r.cleanup();
  });

test('a complete file with nobody following provides no drain proof', async () => {
  const r = await scenario('complete', false, false);
  expect(r.proofs).toEqual([]);
  expect(r.connection.daemonT.sent.filter(frame => frame.t === 'req' && frame.method === 'tails.read')).toEqual([]);
  await r.cleanup();
});

for (const kind of ['complete', 'partial'] as const)
  test(`a lost ${kind} detach answer is retried on the later link with its original completeness outcome`, async () => {
    const r = await scenario(kind, true);
    expect(r.proofs).toEqual([]);
    r.mirror.unlink();
    r.connection.daemon.close('ended');
    r.connection.process.close('ended');
    await r.mirror.link((await r.host.connect()).peer);
    await settle();
    expect(r.proofs).toEqual(kind === 'complete' ? [{ ferret: 'oak', file: FILE }] : []);
    r.mirror.unlink();
    await r.mirror.link((await r.host.connect()).peer);
    await settle();
    expect(r.proofs).toHaveLength(kind === 'complete' ? 1 : 0);
    await r.cleanup();
  });
