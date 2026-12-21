import { describe, expect, test } from 'bun:test';
import type { BusRequestId } from '@ferretry/kernel/contract/bus';
import type { DeliverRequest, FerretId } from '../../../../contract/index.ts';
import { createHostBus, type HostPeer } from '../../../../daemon/lib/remote/index.ts';

const request: DeliverRequest = {
  sendId: 's1',
  attempt: { n: 1, channel: 'typed', phase: 'prepared', at: '2026-11-06T09:00:00.000Z' as never },
  text: 'hello',
};
const f1 = 'f-1' as FerretId;

type Answer = Awaited<ReturnType<HostPeer['call']>>;
function rig(answer: () => Answer | Promise<Answer> = () => ({ ok: true, value: null })) {
  const seen: { id: string; method: string; body: unknown; options: unknown }[] = [];
  let ids = 0;
  const peer: HostPeer = {
    call: async (id, method, body, options) => {
      seen.push({ id, method, body, options });
      return await answer();
    },
  };
  const present = { value: true };
  const bus = createHostBus({
    peerOf: host => (present.value && host === 'h1' ? peer : undefined),
    newId: () => {
      ids += 1;
      return `ask-${ids}` as BusRequestId;
    },
  });
  return { bus, seen, present };
}

describe('send', () => {
  test('hands one attempt to the host as `tails.send`', async () => {
    const { bus, seen } = rig();
    await bus.send('h1', f1, request);
    expect(seen).toHaveLength(1);
    expect(seen[0]?.method).toBe('tails.send');
    expect(seen[0]?.body).toMatchObject({ ferretId: 'f-1', sendId: 's1', text: 'hello' });
  });

  test("rejects with the host's reason when it refuses, and with its sentence otherwise", async () => {
    const refused = rig(() => ({
      ok: false,
      error: { code: 'refused', sentence: 'The process refused the request.', reason: 'no channel' },
    }));
    await expect(refused.bus.send('h1', f1, request)).rejects.toThrow('no channel');
    const closed = rig(() => ({
      ok: false,
      error: { code: 'closed', sentence: 'The process ended before it answered.' },
    }));
    await expect(closed.bus.send('h1', f1, request)).rejects.toThrow('The process ended before it answered.');
  });

  test('rejects for a host that is not linked', async () => {
    const { bus } = rig();
    await expect(bus.send('nobody', f1, request)).rejects.toThrow('that machine is not linked');
  });
});

describe('returned', () => {
  const resume = {
    boot: 'boot-1',
    ferrets: [{ ferretId: 'f-1', epoch: 2, seq: 7, registers: '' }],
  };

  test("reads the host's boot and the newest version of each ferret", async () => {
    const { bus, seen } = rig(() => ({ ok: true, value: resume }));
    expect(await bus.returned('h1')).toEqual({
      boot: 'boot-1',
      resume: [{ ferretId: f1, version: { epoch: 2, seq: 7 } }],
    });
    expect(seen[0]?.method).toBe('tails.resume');
    expect(seen[0]?.body).toBeNull();
    expect(seen[0]?.options).toEqual({ deadlineMs: 10_000 });
  });

  test('says nothing for an error, an answer it cannot read, or a host that is not there', async () => {
    expect(
      await rig(() => ({ ok: false, error: { code: 'timeout', sentence: 'late' } })).bus.returned('h1'),
    ).toBeUndefined();
    expect(await rig(() => ({ ok: true, value: { boot: 5 } })).bus.returned('h1')).toBeUndefined();
    expect(await rig().bus.returned('nobody')).toBeUndefined();
  });
});

describe('start', () => {
  const wanted = { ferretId: 'f-1', launch: 1 } as never;
  const failing = (code: string) => rig(() => ({ ok: false, error: { code, sentence: `said ${code}` } as never }));

  test("sends the named choices and answers the host's own answer", async () => {
    const { bus: host, seen } = rig(() => ({ ok: true, value: { answer: 'running', prompt: 'unknown' } }));
    expect(await host.start('h1', wanted)).toEqual({ answer: 'running', prompt: 'unknown' });
    expect(seen).toEqual([{ id: 'ask-1', method: 'tails.start', body: wanted, options: { deadlineMs: 90_000 } }]);
  });

  test('is unknown whenever it cannot be told that nothing was started', async () => {
    for (const code of ['timeout', 'closed', 'cancelled', 'failed', 'parked', 'refused'])
      expect(await failing(code).bus.start('h1', wanted)).toEqual({ answer: 'unknown' });
    const unread = rig(() => ({ ok: true, value: { answer: 'perhaps' } }));
    expect(await unread.bus.start('h1', wanted)).toEqual({ answer: 'unknown' });
  });

  test('is refused only where the request never reached the method, and not available where there is none', async () => {
    for (const code of ['busy', 'too-large', 'not-granted', 'conflict', 'unfenced', 'stale-fence'])
      expect(await failing(code).bus.start('h1', wanted)).toEqual({ answer: 'refused', reason: `said ${code}` });
    expect(await failing('unknown-method').bus.start('h1', wanted)).toEqual({ answer: 'not-available' });
    expect(await rig().bus.start('nobody', wanted)).toEqual({
      answer: 'refused',
      reason: 'that machine is not linked',
    });
  });
});

describe('held', () => {
  const told = { ledger: 'L1', launches: [{ ferretId: 'f-1', launch: 1, state: 'running' }] };

  test("reads the ledger's id and what it holds from `tails.resume`", async () => {
    const { bus: host, seen } = rig(() => ({ ok: true, value: { boot: 'b', ferrets: [], ...told } }));
    expect(await host.held('h1')).toEqual(told as never);
    expect(seen[0]?.method).toBe('tails.resume');
    expect(seen[0]?.options).toEqual({ deadlineMs: 10_000 });
  });

  test('says nothing for an error, an answer it cannot read, or a host that is not there', async () => {
    expect(await rig(() => ({ ok: false, error: { code: 'closed', sentence: 'x' } })).bus.held('h1')).toBeUndefined();
    expect(await rig(() => ({ ok: true, value: { boot: 'b', ferrets: [] } })).bus.held('h1')).toBeUndefined();
    expect(await rig().bus.held('nobody')).toBeUndefined();
  });
});

describe('control', () => {
  const stop = { ferretId: 'f-1', how: 'now', ledger: 'L1', launch: 1 } as const;

  test("done and refused are the host's own answers", async () => {
    const done = rig(() => ({ ok: true, value: { answer: 'done' } }));
    expect(await done.bus.control('h1', 'tails.stop', stop)).toEqual({ outcome: 'done' });
    expect(done.seen[0]?.method).toBe('tails.stop');
    expect(done.seen[0]?.options).toEqual({ deadlineMs: 30_000 });
    const no = rig(() => ({ ok: true, value: { answer: 'refused', reason: 'busy' } }));
    expect(await no.bus.control('h1', 'tails.stop', stop)).toEqual({
      outcome: 'refused',
      reason: 'busy',
    });
  });

  test('a method the host does not serve is unsupported', async () => {
    const { bus } = rig(() => ({ ok: false, error: { code: 'unknown-method', sentence: 'no such method' } }));
    expect(await bus.control('h1', 'tails.stop', stop)).toEqual({ outcome: 'unsupported' });
  });

  test('a refusal at the bus carries its reason, or its sentence', async () => {
    const withReason = rig(() => ({
      ok: false,
      error: { code: 'refused', sentence: 's', reason: 'masks-unavailable' },
    }));
    expect(await withReason.bus.control('h1', 'tails.stop', stop)).toEqual({
      outcome: 'refused',
      reason: 'masks-unavailable',
    });
    const bare = rig(() => ({ ok: false, error: { code: 'refused', sentence: 'The process refused the request.' } }));
    expect(await bare.bus.control('h1', 'tails.stop', stop)).toEqual({
      outcome: 'refused',
      reason: 'The process refused the request.',
    });
  });

  test('sent and not answered in time is late, never "nothing was done"', async () => {
    const late = rig(() => ({ ok: false, error: { code: 'timeout', sentence: 'late' } }));
    expect(await late.bus.control('h1', 'tails.stop', stop)).toEqual({ outcome: 'late' });
  });

  test('a closed bus or a host that is not there is unreachable', async () => {
    const closed = rig(() => ({ ok: false, error: { code: 'closed', sentence: 'ended' } }));
    expect(await closed.bus.control('h1', 'tails.stop', stop)).toEqual({ outcome: 'unreachable' });
    expect(await rig().bus.control('nobody', 'tails.stop', stop)).toEqual({ outcome: 'unreachable' });
  });

  test('an answer it cannot read is a refusal in words, never trusted', async () => {
    const { bus } = rig(() => ({ ok: true, value: { answer: 'maybe' } }));
    expect(await bus.control('h1', 'tails.stop', stop)).toEqual({
      outcome: 'refused',
      reason: 'that machine answered in a way this daemon cannot read',
    });
  });
});
