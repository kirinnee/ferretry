import { expect, test } from 'bun:test';
import { err } from '@ferretry/std';
import type { BusPayload, BusPeer, BusRequestId } from '@ferretry/kernel/contract/bus';
import type { TailsApi } from '../../../tail/lib/api.ts';
import { createTailMirror } from '../../../tail/lib/mirror.ts';
import { line, memoryFiles, nextId, settle, tailRig } from './support.ts';

const FILE = '/invented/transcript.jsonl';
/** What the sourced memory files name the first file they hold (its generation, 16 hex): the proof a drain must carry instead of the path. */
const SOURCE = 'aaaaaaaaaaaaaaa1';

async function scenario(
  kind: 'complete' | 'empty' | 'partial' | 'missing' | 'hanging',
  loseAnswer = false,
  followed = true,
) {
  const files = memoryFiles({ sourced: true });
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
  const proofs: { ferret: string; source: string }[] = [];
  const mirror = createTailMirror({
    clock: host.time,
    newId: nextId,
    onDrained: (ferret, source) => proofs.push({ ferret, source }),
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
  expect(r.proofs).toEqual([{ ferret: 'oak', source: SOURCE }]);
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
  expect(r.proofs).toEqual([{ ferret: 'oak', source: SOURCE }]);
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
    expect(r.proofs).toEqual(kind === 'complete' ? [{ ferret: 'oak', source: SOURCE }] : []);
    r.mirror.unlink();
    await r.mirror.link((await r.host.connect()).peer);
    await settle();
    expect(r.proofs).toHaveLength(kind === 'complete' ? 1 : 0);
    await r.cleanup();
  });

test('a refused desired selection cannot be announced as physically drained', async () => {
  const old = '/invented/selected.jsonl';
  const desired = '/invented/refused.jsonl';
  const rig: ReturnType<typeof tailRig> = tailRig({
    writer: {
      head: id => rig.writer.head(id),
      ensureFormat: id => rig.writer.ensureFormat(id),
      append: (entry, group) => rig.writer.append(entry, group),
      checkpoint: saved => {
        const latest = Object.values(JSON.parse(saved.cursors).sources as Record<string, { file: string }>).at(
          -1,
        )?.file;
        return latest === desired
          ? Promise.resolve(err({ kind: 'failed', message: 'invented selection refusal' }))
          : rig.writer.checkpoint(saved);
      },
      stop: () => rig.writer.stop(),
      flush: () => rig.writer.flush(),
    },
  });
  rig.files.append(old, '');
  rig.files.append(desired, line('unread'));
  const { peer } = await rig.connect();
  const proofs: string[] = [];
  const mirror = createTailMirror({
    clock: rig.time,
    newId: nextId,
    onDrained: (_ferret, source) => proofs.push(source),
  });
  await mirror.link(peer);
  await mirror.attach('oak', 'fake', old);
  const leave = mirror.view('oak')?.subscribe(() => {});
  const selecting = mirror.attach('oak', 'fake', desired);
  for (let step = 0; step < 20; step += 1) {
    await settle();
    await rig.time.advance(100);
  }
  expect(await selecting).toBeUndefined();
  expect(rig.files.watched.get(old)?.size).toBe(1);
  expect(rig.files.watched.get(desired)?.size ?? 0).toBe(0);
  await mirror.detach('oak');
  leave?.();
  mirror.unlink();
  await rig.host.stop();
  expect(proofs).toEqual([]);
});

test('a new link cannot reuse an earlier link attach ACK when its own replay answer is lost', async () => {
  const rig = tailRig({}, undefined, { sourced: true });
  const file = '/invented/reconnect.jsonl';
  rig.files.append(file, '');
  const old = await rig.connect();
  const proofs: string[] = [];
  const mirror = createTailMirror({
    clock: rig.time,
    newId: nextId,
    onDrained: (_ferret, source) => proofs.push(source),
  });
  await mirror.link(old.peer);
  await mirror.attach('oak', 'fake', file);
  const leave = mirror.view('oak')?.subscribe(() => {});
  mirror.unlink();
  old.daemon.close('ended');
  old.process.close('ended');
  const next = await rig.connect();
  const dropping = {
    ...next.peer,
    call: async (id: never, method: string, body: never, options: never) => {
      const answer = await next.peer.call(id, method as never, body, options);
      return method === 'tails.attach'
        ? { ok: false, error: { code: 'closed', sentence: 'Invented lost attach ACK.' } }
        : answer;
    },
  } as unknown as Parameters<typeof mirror.link>[0];
  expect(await mirror.link(dropping)).toBe(false);
  await mirror.detach('oak');
  expect(proofs).toEqual([]);
  mirror.unlink();
  next.daemon.close('ended');
  next.process.close('ended');
  const confirmed = await rig.connect();
  await mirror.link(confirmed.peer);
  await mirror.attach('oak', 'fake', file);
  await mirror.detach('oak');
  expect(proofs).toEqual([SOURCE]);
  leave?.();
  mirror.unlink();
  await rig.host.stop();
});
