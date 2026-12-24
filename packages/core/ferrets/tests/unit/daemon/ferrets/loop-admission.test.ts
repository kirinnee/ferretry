import { describe, expect, test } from 'bun:test';
import { inheritedLoop, loopAdmission } from '../../../../daemon/lib/ferrets/loop-admission.ts';
import { FerretRecordSchema, PERSON_ORIGIN } from '../../../../contract/index.ts';
import type { LoopRunMembership, LoopStartSource } from '../../../../contract/hooks/loop-start.hook.ts';
import { ferretId, T0 } from '../../../../contract/testing/index.ts';

const A = { task: 'F12', generation: 1 };
const B = { task: 'F13', generation: 1 };
const ordinary = () => undefined;

describe('the daemon’s run stamp', () => {
  test('an old record without it reads as before', () => {
    const old = {
      format: 1 as const,
      id: ferretId('invented-old'),
      name: 'Invented',
      role: 'lead',
      harness: 'fake',
      runner: 'tmux',
      folder: '/work/example',
      state: 'stopped',
      createdAt: T0,
      stateAt: T0,
    };
    expect(JSON.stringify(FerretRecordSchema.parse(old))).toBe(JSON.stringify(old));
  });
  test('a caller in a run keeps its membership when naming another parent or no parent', () => {
    const record = (id: string) => (id === 'caller' ? { loopRun: A } : {});
    for (const parent of [undefined, 'ordinary'])
      expect(
        inheritedLoop({
          origin: { kind: 'agent', ferret: ferretId('caller') },
          ...(parent === undefined ? {} : { parent }),
          record,
        }),
      ).toEqual({ ok: true, run: A });
  });
  test('a helper of a helper inherits the same stamp', () => {
    const records = new Map<string, { loopRun?: LoopRunMembership }>([['root', { loopRun: A }]]);
    const record = (id: string) => records.get(id);
    const child = inheritedLoop({ origin: PERSON_ORIGIN, parent: 'root', record });
    expect(child).toEqual({ ok: true, run: A });
    if (child.ok) records.set('child', { loopRun: child.run });
    expect(inheritedLoop({ origin: { kind: 'agent', ferret: ferretId('child') }, record })).toEqual({
      ok: true,
      run: A,
    });
  });
  test('caller in A and parent in B refuses instead of choosing one', () => {
    const answer = inheritedLoop({
      origin: { kind: 'agent', ferret: ferretId('caller') },
      parent: 'other',
      record: id => ({ loopRun: id === 'caller' ? A : B }),
    });
    expect(answer.ok).toBe(false);
  });
  test('anonymous admin with no daemon-held connection to a run remains outside', () => {
    expect(inheritedLoop({ origin: PERSON_ORIGIN, record: ordinary })).toEqual({ ok: true });
  });
});

describe('only stamped records ask Loops, including on resume', () => {
  test('outside starts and resumes never read an absent, throwing or hanging provider', async () => {
    for (const by of ['start', 'resume'] as const) {
      let asked = 0;
      const result = await loopAdmission({
        ferret: 'outside',
        by,
        source: () => {
          asked += 1;
          throw new Error('off');
        },
        after: () => {
          throw new Error('must not start a timer outside');
        },
      });
      expect(result).toEqual({ allow: true });
      expect(asked).toBe(0);
    }
  });
  test('inside a run, absent and throwing Loops refuse starts and resumes', async () => {
    for (const by of ['start', 'resume'] as const)
      for (const source of [
        () => undefined,
        () => {
          throw new Error('off');
        },
      ])
        expect((await loopAdmission({ ferret: 'inside', run: A, by, source, after: () => () => {} })).allow).toBe(
          false,
        );
  });
  test('a hanging provider is bounded by the injected kernel clock and its late work is aborted', async () => {
    const clock: { fire?: () => void; signal?: AbortSignal } = {};
    const pending = loopAdmission({
      ferret: 'inside',
      run: A,
      by: 'resume',
      source: () => ({
        admit: async input => {
          clock.signal = input.signal;
          return await new Promise<never>(() => {});
        },
      }),
      after: (_ms, callback) => {
        clock.fire = callback;
        return () => {};
      },
    });
    await Promise.resolve();
    clock.fire?.();
    expect((await pending).allow).toBe(false);
    expect(clock.signal?.aborted).toBe(true);
  });
  test('a refused helper keeps the typed reason and the exact amount', async () => {
    const source: LoopStartSource = {
      admit: async () => ({
        allow: false,
        refusal: { kind: 'needs-yes', scope: 'run' },
        sentence: 'Stopped at $5.12 of the $5.00 this run may use.',
      }),
    };
    expect(
      await loopAdmission({ ferret: 'inside', run: A, by: 'start', source: () => source, after: () => () => {} }),
    ).toEqual({
      allow: false,
      refusal: { kind: 'needs-yes', scope: 'run' },
      sentence: 'Stopped at $5.12 of the $5.00 this run may use.',
    });
  });
});
