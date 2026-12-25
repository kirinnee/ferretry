import { describe, expect, test } from 'bun:test';
import { fixedClock } from '@ferretry/kernel/testing';
import { type TailsDeps, wireTails } from '../../../../daemon/modules/tails.ts';

/** The wiring with one ferret here, one that lives on a linked machine, and a host that answers pages. */
function world() {
  const calls: { method: string; body: unknown }[] = [];
  let up: ((state: 'up') => void) | undefined;
  const peer = {
    call: async (_id: string, method: string, body: unknown) => {
      calls.push({ method, body });
      if (method === 'tails.page') return { ok: true, value: { records: [], below: 'start', head: null } };
      if (method === 'tails.record') return { ok: true, value: { record: null } };
      return { ok: true, value: { boot: 'b', ferrets: [] } };
    },
    cancel: () => undefined,
    onEvent: () => () => undefined,
    open: () => () => undefined,
  };
  const records = [
    { id: 'here', state: 'stopped', harness: 'fake' },
    { id: 'far', state: 'running', harness: 'fake', machine: 'host-b' },
  ];
  const tails = wireTails({
    kernel: {
      clock: fixedClock(),
      hosted: {
        peer: () => peer as never,
        onState: (_kind, listener) => {
          up = listener as never;
          return () => undefined;
        },
      },
      lifecycle: { onStop: () => undefined } as unknown as TailsDeps['kernel']['lifecycle'],
    },
    loaded: async () => undefined,
    registry: { list: () => records as never, get: id => records.find(record => record.id === id) as never },
    harnessOf: () => undefined,
  });
  return { tails, calls, up: () => up?.('up') };
}

describe('the tails port: old rows', () => {
  test('a ferret that ended on this machine is read from the log through the host', async () => {
    const { tails, calls, up } = world();
    up();
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(await tails.port.tailPage('here' as never, { epoch: 1, seq: 5 }, 10)).toEqual({
      ok: true,
      value: { records: [], below: 'start', head: null },
    });
    expect(await tails.port.tailRecord('here' as never, 'r1')).toEqual({ ok: true, value: { record: null } });
    expect(calls.filter(call => call.method === 'tails.page')).toHaveLength(1);
  });

  test('a ferret whose log is on a linked machine is said so in words, with no call to this machine', async () => {
    const { tails, calls, up } = world();
    up();
    await new Promise(resolve => setTimeout(resolve, 0));
    const before = calls.length;
    for (const answer of [
      await tails.port.tailPage('far' as never, undefined, 10),
      await tails.port.tailRecord('far' as never, 'r1'),
    ])
      expect(answer).toMatchObject({
        ok: false,
        why: 'not-on-this-machine',
        sentence: expect.stringContaining('another machine'),
      });
    expect(calls).toHaveLength(before);
  });

  test('a host that is not up is a sentence, not an empty page', async () => {
    const { tails } = world();
    expect(await tails.port.tailPage('here' as never, undefined, 10)).toMatchObject({ ok: false, why: 'host-down' });
  });
});
