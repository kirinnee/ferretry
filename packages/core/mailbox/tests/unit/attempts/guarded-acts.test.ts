import { expect, test } from 'bun:test';
import { KeyedSerialExecutor, parseSessionId } from '../../../contract/index.ts';
import type { SessionSendService } from '../../../daemon/lib/delivery/service.ts';
import { guardedSendActs, type TailActGate } from '../../../daemon/lib/attempts/guarded-acts.ts';

test('the Tail gate preserves every ordinary act and its receiver when it delegates', async () => {
  const calls: Array<{ method: string; receiver: unknown; args: unknown[] }> = [];
  const methods = [
    'send',
    'authorize',
    'releaseHeld',
    'finishOwnDraft',
    'typedUnshown',
    'noteUnshown',
    'behindUnshown',
    'resolveDraft',
    'retractedDraft',
    'reattempt',
    'cancel',
    'submit',
    'resubmit',
    'resubmitStuck',
  ] as const;
  const base = Object.fromEntries(
    methods.map(method => [
      method,
      async function (this: unknown, ...args: unknown[]) {
        calls.push({ method, receiver: this, args });
        return method;
      },
    ]),
  ) as unknown as SessionSendService;
  const tail: TailActGate = {
    reattempt: async (_id, _send, _options, ordinary) => await ordinary(),
    cancel: async (_id, _send, ordinary) => await ordinary(),
    submit: async (_id, _send, ordinary) => await ordinary(),
    resubmit: async (_id, _send, ordinary) => await ordinary(),
    resubmitStuck: async (_id, _send, ordinary) => await ordinary(),
  };
  const lane = new KeyedSerialExecutor();
  expect(guardedSendActs(base, undefined, lane)).toBe(base);
  const guarded = guardedSendActs(base, tail, lane);
  const id = parseSessionId('invented-ferret');
  await guarded.reattempt(id, 'invented-send', { by: 'person', force: true });
  await guarded.cancel(id, 'invented-send');
  await guarded.submit(id, 'invented-send');
  await guarded.resubmit(id, 'invented-send');
  await guarded.resubmitStuck(id, 'invented-send');
  expect(calls.map(call => call.method)).toEqual(['reattempt', 'cancel', 'submit', 'resubmit', 'resubmitStuck']);
  expect(calls.every(call => call.receiver === base)).toBe(true);
  expect(calls[0]?.args).toEqual([id, 'invented-send', { by: 'person', force: true }]);
});
