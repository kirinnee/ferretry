import { expect, test } from 'bun:test';
import { fixedClock } from '@ferretry/kernel/testing';
import type { BusPeer, BusRequestId, BusPayload } from '@ferretry/kernel/contract/bus';
import type { TailsApi } from '../../../tail/lib/api.ts';
import { createTailMirror } from '../../../tail/lib/mirror.ts';
import { line, memoryFiles, nextId, settle, tailRig } from './support.ts';
const old = '/demo/old.jsonl';
const ids = (rig: ReturnType<typeof tailRig>) =>
  (rig.db.raw.query('SELECT record_id FROM tail_log ORDER BY g').all() as { record_id: string }[]).map(
    row => row.record_id,
  );
test('a parked empty window receives its last durable row after the detach answer is lost', async () => {
  const files = memoryFiles();
  const gate = Promise.withResolvers<void>();
  const started = Promise.withResolvers<void>();
  const rig = tailRig({
    files: {
      ...files,
      read: async (...args) => {
        started.resolve();
        await gate.promise;
        return files.read(...args);
      },
    },
  });
  files.append(old, line('final'));
  const conn = await rig.connect();
  const peer = {
    ...conn.peer,
    call: async (id: BusRequestId, method: string, body: BusPayload, options: unknown) => {
      const result = await conn.peer.call(id, method as never, body as never, options as never);
      return method === 'tails.detach'
        ? { ok: false, error: { code: 'closed', sentence: 'Synthetic lost answer.' } }
        : result;
    },
  } as unknown as BusPeer<TailsApi>;
  const mirror = createTailMirror({ clock: rig.time, newId: nextId });
  await mirror.link(peer);
  await mirror.attach('oak', 'fake', old);
  await started.promise;
  const seen: string[] = [];
  const unhook = mirror.view('oak')?.subscribe(event => {
    if (event.type === 'record') seen.push(event.record.recordId);
  });
  const detaching = mirror.detach('oak');
  await settle();
  gate.resolve();
  await detaching;
  expect(ids(rig)).toEqual(['final']);
  mirror.unlink();
  conn.daemon.close('ended');
  conn.process.close('ended');
  const replacement = await rig.connect();
  await mirror.link(replacement.peer);
  await settle();
  expect(seen).toEqual(['final']);
  unhook?.();
  mirror.unlink();
  await rig.host.stop();
});

function parkedReader(count = 1) {
  const time = fixedClock();
  const state = { readable: false, reads: 0 };
  const peer = {
    call: async (_id: unknown, method: string, body: { after?: number }) => {
      if (method === 'tails.resume') return { ok: true, value: { boot: 'b', ferrets: [] } };
      if (method === 'tails.attach') return { ok: true, value: null };
      if (method === 'tails.detach') return { ok: true, value: { head: { epoch: 1, seq: count } } };
      state.reads += 1;
      if (!state.readable) return { ok: false, error: { code: 'closed', sentence: 'Synthetic unavailable read.' } };
      const after = body.after ?? 0;
      return {
        ok: true,
        value: {
          gapBefore: false,
          records:
            after >= count
              ? []
              : [{ recordId: `r${after + 1}`, epoch: 1, seq: after + 1, kind: 'assistant-text', text: 'invented row' }],
        },
      };
    },
    onEvent: () => () => {},
    open: () => () => {},
    cancel: () => {},
  } as unknown as BusPeer<TailsApi>;
  const mirror = createTailMirror({ clock: time, newId: nextId });
  const seen: string[] = [];
  const ready = async () => {
    await mirror.link(peer);
    await mirror.attach('oak', 'fake', old);
    return mirror.view('oak')?.subscribe(event => {
      if (event.type === 'record') seen.push(event.record.recordId);
    });
  };
  return { mirror, time, state, seen, ready };
}

test('a failed final read is retried while the parked follower still needs it', async () => {
  const { mirror, time, state, seen, ready } = parkedReader();
  const unhook = await ready();
  await mirror.detach('oak');
  expect(mirror.retained().detached).toBe(1);
  expect(time.pending()).toBe(1);
  state.readable = true;
  await time.advance(1_000);
  await settle();
  expect(seen).toEqual(['r1']);
  expect(mirror.retained().detached).toBe(0);
  expect(time.pending()).toBe(0);
  unhook?.();
  mirror.unlink();
});

test('the parked reader leaving retires a confirmed detach and cancels its retry', async () => {
  const { mirror, time, state, ready } = parkedReader();
  const unhook = await ready();
  await mirror.detach('oak');
  unhook?.();
  const reads = state.reads;
  expect(mirror.retained()).toEqual({ following: 0, detached: 0, parked: 0, lanes: 0 });
  expect(time.pending()).toBe(0);
  await time.advance(60_000);
  expect(state.reads).toBe(reads);
  mirror.unlink();
});

test('a capped final catch-up continues in bounded passes until the final head and an empty read', async () => {
  const { mirror, time, state, seen, ready } = parkedReader(10);
  state.readable = true;
  const unhook = await ready();
  await mirror.detach('oak');
  expect(seen).toHaveLength(8);
  expect(mirror.retained().detached).toBe(1);
  await time.advance(1_000);
  await settle();
  expect(seen).toEqual(Array.from({ length: 10 }, (_, n) => `r${n + 1}`));
  expect(mirror.retained().detached).toBe(0);
  expect(time.pending()).toBe(0);
  unhook?.();
  mirror.unlink();
});
