import { describe, expect, test } from 'bun:test';
import type { WorkConfig, WorkIntent } from '../../../contract/index.ts';
import { DEFAULT_WORK_CONFIG } from '../../../contract/index.ts';
import {
  type Delivery,
  type Facts,
  type KeyedFerret,
  MAX_ATTEMPTS,
  type Step,
  backoffMs,
  configDigestOf,
  isOpen,
  keyOf,
  nextIntentId,
  nextStep,
  personMovedSince,
  startKeyOf,
} from '../../../daemon/lib/work/intent.ts';

const NOW = Date.parse('2026-12-20T10:00:00.000Z');
const CONFIG = 'cfg-a';
const intent = (kind: Exclude<WorkIntent['kind'], 'rounds'>, over: Partial<WorkIntent> = {}): WorkIntent => ({
  id: 1,
  kind,
  key: keyOf(kind, 'F2', 1),
  config: CONFIG,
  attempt: 0,
  ...over,
});
const common = { now: NOW, switchOn: true, config: CONFIG, wanted: true } as const;
const whyWaiting = (step: Step): string => (step.step === 'wait' ? step.why : '');

describe('the keys: one spelling each, and only the start key carries the scheduler’s namespace', () => {
  test('a start is `work:<task>:<id>`, the others never start with that prefix', () => {
    expect(startKeyOf('F2', 3)).toBe('work:F2:3');
    expect(keyOf('start', 'F2', 3)).toBe('work:F2:3');
    expect(keyOf('continue', 'F2', 3)).toBe('work-next:F2:3');
    expect(keyOf('lead', 'F2', 3)).toBe('work-lead:F2:3');
    expect(keyOf('stop', 'F2', 3)).toBe('work-stop:F2:3');
    for (const kind of ['continue', 'lead', 'stop'] as const)
      expect(keyOf(kind, 'F2', 3).startsWith('work:')).toBe(false);
  });

  test('the next intent is the next id: never a reuse', () => {
    expect(nextIntentId(undefined)).toBe(1);
    expect(nextIntentId(intent('start', { id: 4, outcome: { kind: 'done' } }))).toBe(5);
    expect(isOpen(undefined)).toBe(false);
    expect(isOpen(intent('start'))).toBe(true);
    expect(isOpen(intent('start', { outcome: { kind: 'done' } }))).toBe(false);
  });

  test('the config digest is stable over key order and moves when the switch or a cap does', () => {
    const base: WorkConfig = { ...DEFAULT_WORK_CONFIG, dispatch: 'on' };
    expect(configDigestOf(base)).toBe(configDigestOf(JSON.parse(JSON.stringify(base)) as WorkConfig));
    expect(configDigestOf({ ...base, dispatch: 'off' })).not.toBe(configDigestOf(base));
    // how many tasks have rounds at once voids nothing, and an open start of the build before it stays wanted
    expect(configDigestOf({ ...base, roundsAtOnce: 5 })).toBe(configDigestOf(base));
    const { roundsAtOnce: _new, ...older } = base;
    expect(configDigestOf(older as WorkConfig)).toBe(configDigestOf(base));
    expect(
      configDigestOf({ ...base, capacity: { ...base.capacity, machine: { ...base.capacity.machine, maxRunning: 0 } } }),
    ).not.toBe(configDigestOf(base));
  });

  test('a person’s move clears a refusal; the scheduler’s own writes do not', () => {
    const history = [
      { seq: 1, actor: { kind: 'owner' } },
      { seq: 2, actor: { kind: 'daemon' } },
      { seq: 3, actor: { kind: 'daemon', ferret: 'lead' } },
    ] as never;
    expect(personMovedSince({ history }, 3)).toBe(false);
    expect(personMovedSince({ history }, 2)).toBe(true);
    expect(personMovedSince({ history }, 1)).toBe(true);
    expect(personMovedSince({ history: [{ seq: 1, actor: { kind: 'daemon' } }] as never }, 0)).toBe(false);
  });

  test('the pacing backs off, doubling to a ceiling', () => {
    expect([1, 2, 3, 4, 5, 20].map(backoffMs)).toEqual([30_000, 60_000, 120_000, 240_000, 480_000, 600_000]);
  });
});

describe('a START intent: every (task wants it × config × switch × keyed ferret) cell gives exactly one step', () => {
  const start = (facts: Partial<Facts & { kind: 'start' }>, over: Partial<WorkIntent> = {}): Step =>
    nextStep(intent('start', over), { ...common, kind: 'start', ferret: 'none', ...facts } as Facts);

  test.each([
    ['none', { step: 'launch' }],
    ['reserved', { step: 'launch' }],
    ['live', { step: 'commit' }],
    ['gone', { step: 'commit' }],
  ] as const)('wanted, same config, switch on, ferret %s', (ferret, step) => {
    expect(start({ ferret })).toEqual(step);
  });

  test('an unreadable reservation WAITS, never "none": nothing is started on a guess', () => {
    expect(start({ ferret: 'unknown' }).step).toBe('wait');
  });

  test('the switch off waits, whatever the ferret is: nothing is launched, committed or retried', () => {
    for (const ferret of ['none', 'reserved', 'live', 'gone'] as const)
      expect(start({ ferret, switchOn: false }).step).toBe('wait');
  });

  test('a task that no longer wants it UNDOES a live ferret, and cancels when nothing is live', () => {
    expect(start({ wanted: false, ferret: 'live' })).toEqual({ step: 'undo' });
    for (const ferret of ['none', 'reserved', 'gone'] as const)
      expect(start({ wanted: false, ferret }).step).toBe('cancel');
    expect(start({ wanted: false, ferret: 'unknown' }).step).toBe('wait');
  });

  test('a moved config UNDOES a live ferret even while the switch is off: undo is the one step that is never gated away', () => {
    expect(start({ config: 'cfg-b', ferret: 'live', switchOn: false })).toEqual({ step: 'undo' });
    expect(start({ config: 'cfg-b', ferret: 'none', switchOn: false }).step).toBe('cancel');
    expect(start({ config: 'cfg-b', ferret: 'live' })).toEqual({ step: 'undo' });
  });

  test('a preflight refusal closes the start as a refusal naming its fact, once, before anything is launched', () => {
    const blocker = { code: 'no-lead', why: 'no lead' } as const;
    expect(start({ ferret: 'none', blocker })).toEqual({ step: 'refuse', code: 'no-lead', why: 'no lead' });
    expect(start({ ferret: 'reserved', blocker }).step).toBe('refuse');
    expect(start({ ferret: 'live', blocker }).step).toBe('commit');
  });

  test('a launch is paced: it waits for its time, and gives up as a refusal after the tries run out', () => {
    const later = new Date(NOW + 60_000).toISOString();
    expect(whyWaiting(start({ ferret: 'none' }, { attempt: 1, nextAt: later }))).toContain('backing off');
    expect(start({ ferret: 'none' }, { attempt: 1, nextAt: new Date(NOW - 1).toISOString() })).toEqual({
      step: 'launch',
    });
    expect(start({ ferret: 'none' }, { attempt: MAX_ATTEMPTS })).toMatchObject({
      step: 'refuse',
      code: 'start-refused',
    });
  });
});

describe('a CONTINUE intent: the Mailbox ledger decides, and unknown is a wait', () => {
  const carry = (facts: Partial<Facts & { kind: 'continue' }>, over: Partial<WorkIntent> = {}): Step =>
    nextStep(intent('continue', { ferret: 'h-1', ...over }), {
      ...common,
      kind: 'continue',
      carrier: true,
      delivery: { fate: 'none' },
      ...facts,
    } as Facts);
  const failedAt = (retryAt: number): Delivery => ({ fate: 'failed', retryAt });

  test.each([
    [{ fate: 'none' }, { step: 'send' }],
    [{ fate: 'pending' }, { step: 'wait', why: 'the hand-over is queued with the Mailbox' }],
    [{ fate: 'unknown' }, { step: 'wait', why: 'the Mailbox ledger could not be read' }],
    [{ fate: 'delivered' }, { step: 'commit' }],
    [
      { fate: 'exhausted' },
      { step: 'giveUp', why: 'the hand-over could not be delivered after the Mailbox’s retries' },
    ],
  ] as const)('carrier ok, ledger %o', (delivery, step) => {
    expect(carry({ delivery })).toEqual(step);
  });

  test('a failed send is retried only when the ledger’s own backoff allows, else it waits', () => {
    expect(carry({ delivery: failedAt(NOW - 1) })).toEqual({ step: 'retry' });
    expect(carry({ delivery: failedAt(NOW) })).toEqual({ step: 'retry' });
    expect(carry({ delivery: failedAt(NOW + 1) }).step).toBe('wait');
  });

  test('a carrier that can no longer take the step is given up on, unless the message was already delivered', () => {
    expect(carry({ carrier: false, delivery: { fate: 'none' } }).step).toBe('giveUp');
    expect(carry({ carrier: false, delivery: failedAt(NOW - 1) }).step).toBe('giveUp');
    expect(carry({ carrier: false, delivery: { fate: 'delivered' } })).toEqual({ step: 'commit' });
    expect(carry({ carrier: false, delivery: { fate: 'pending' } }).step).toBe('wait');
  });

  test('a first send that left no record is paced like any attempt, and gives up when the tries run out', () => {
    expect(carry({ delivery: { fate: 'none' } }, { attempt: MAX_ATTEMPTS }).step).toBe('giveUp');
    expect(carry({ delivery: { fate: 'none' } }, { attempt: 1, nextAt: new Date(NOW + 5).toISOString() }).step).toBe(
      'wait',
    );
  });

  test('a hand-over the agent HAS is committed while the task wants it, whatever the config did (r1 Opus P1); a queued or unreadable one settles before any replacement (r1 GPT 7)', () => {
    expect(carry({ config: 'cfg-b', delivery: { fate: 'delivered' } })).toEqual({ step: 'commit' });
    expect(carry({ config: 'cfg-b', delivery: { fate: 'delivered' }, switchOn: false }).step).toBe('wait');
    expect(carry({ config: 'cfg-b', delivery: { fate: 'pending' } }).step).toBe('wait');
    expect(carry({ config: 'cfg-b', delivery: { fate: 'unknown' } }).step).toBe('wait');
    expect(carry({ wanted: false, delivery: { fate: 'pending' } }).step).toBe('wait');
    expect(carry({ config: 'cfg-b', delivery: failedAt(NOW + 1) }).step).toBe('cancel');
    expect(carry({ config: 'cfg-b', delivery: { fate: 'exhausted' } }).step).toBe('cancel');
  });

  test('a hand-over of a task nobody may start work on is refused before it is sent (r1 GPT 6)', () => {
    const blocker = { code: 'no-authority', why: 'a person has to say it' } as const;
    expect(carry({ delivery: { fate: 'none' }, blocker })).toEqual({
      step: 'refuse',
      code: 'no-authority',
      why: blocker.why,
    });
    // a message already sent or delivered is a different fate: the blocker is only read before the first send
    expect(carry({ delivery: { fate: 'pending' }, blocker }).step).toBe('wait');
  });

  test('a step that is no longer wanted, or a moved config, cancels (a delivered message of an unwanted step cannot be taken back); the switch off waits', () => {
    expect(carry({ wanted: false, delivery: { fate: 'delivered' } }).step).toBe('cancel');
    expect(carry({ config: 'cfg-b' }).step).toBe('cancel');
    expect(carry({ switchOn: false }).step).toBe('wait');
    expect(carry({ switchOn: false, wanted: false }).step).toBe('cancel');
  });
});

describe('a LEAD intent', () => {
  const lead = (facts: Partial<Facts & { kind: 'lead' }>, over: Partial<WorkIntent> = {}): Step =>
    nextStep(intent('lead', over), { ...common, kind: 'lead', lead: 'live', ...facts } as Facts);

  test('a live lead takes it, a stopped one is resumed (paced), none is a refusal naming the fact', () => {
    expect(lead({ lead: 'live' })).toEqual({ step: 'commit' });
    expect(lead({ lead: 'down' })).toEqual({ step: 'resume' });
    expect(lead({ lead: 'none' })).toMatchObject({ step: 'refuse', code: 'no-lead' });
    expect(lead({ lead: 'down' }, { attempt: MAX_ATTEMPTS }).step).toBe('giveUp');
    expect(lead({ lead: 'down' }, { attempt: 1, nextAt: new Date(NOW + 1).toISOString() }).step).toBe('wait');
  });

  test('a lead is not resumed for a task nobody may start work on (r1 GPT 6)', () => {
    const blocker = { code: 'no-authority', why: 'a person has to say it' } as const;
    expect(lead({ lead: 'down', blocker })).toEqual({ step: 'refuse', code: 'no-authority', why: blocker.why });
    expect(lead({ lead: 'live', blocker })).toEqual({ step: 'commit' });
  });

  test('unwanted or a moved config cancels; the switch off waits', () => {
    expect(lead({ wanted: false }).step).toBe('cancel');
    expect(lead({ config: 'cfg-b' }).step).toBe('cancel');
    expect(lead({ switchOn: false }).step).toBe('wait');
  });
});

describe('a STOP intent: what a failed task still holds', () => {
  const stop = (facts: Partial<Facts & { kind: 'stop' }>, over: Partial<WorkIntent> = {}): Step =>
    nextStep(intent('stop', over), { ...common, kind: 'stop', holder: 'none', order: 'clear', ...facts } as Facts);

  test.each([
    ['helper', 'clear', { step: 'stopFerret' }],
    ['helper', 'owed', { step: 'stopFerret' }],
    ['other', 'clear', { step: 'notify' }],
    // A lead is never stopped, but its failed make task's rounds still are: the order first, the lead told once it is clear (r1 Opus 1 path A).
    ['other', 'owed', { step: 'order' }],
    ['none', 'owed', { step: 'order' }],
    ['none', 'clear', { step: 'close' }],
  ] as const)('holder %s, order %s', (holder, order, step) => {
    expect(stop({ holder, order })).toEqual(step);
  });

  test('the work config does not matter to a stop, the switch does: off waits, a moved config still stops', () => {
    expect(stop({ config: 'cfg-b', holder: 'helper' })).toEqual({ step: 'stopFerret' });
    expect(stop({ switchOn: false, holder: 'helper' }).step).toBe('wait');
  });

  test('a task that is no longer failed cancels the stop', () => {
    expect(stop({ wanted: false, holder: 'helper' }).step).toBe('cancel');
  });

  test('a stop is paced and gives up after its tries: a transient failure is retried on a later tick', () => {
    expect(stop({ holder: 'helper' }, { attempt: 2, nextAt: new Date(NOW + 1).toISOString() }).step).toBe('wait');
    expect(stop({ holder: 'helper' }, { attempt: MAX_ATTEMPTS }).step).toBe('giveUp');
    expect(stop({ holder: 'none', order: 'owed' }, { attempt: MAX_ATTEMPTS }).step).toBe('giveUp');
  });
});

describe('totality: every cell of every kind has exactly one step', () => {
  const STEPS = new Set([
    'wait',
    'launch',
    'commit',
    'send',
    'retry',
    'resume',
    'stopFerret',
    'order',
    'notify',
    'undo',
    'cancel',
    'refuse',
    'giveUp',
    'close',
  ]);
  const bools = [true, false];
  const ferrets: KeyedFerret[] = ['none', 'reserved', 'live', 'gone', 'failed', 'unknown'];
  const deliveries: Delivery[] = [
    { fate: 'unknown' },
    { fate: 'none' },
    { fate: 'pending' },
    { fate: 'delivered' },
    { fate: 'failed', retryAt: NOW - 1 },
    { fate: 'failed', retryAt: NOW + 1 },
    { fate: 'exhausted' },
  ];
  const paces: Partial<WorkIntent>[] = [
    {},
    { attempt: 2, nextAt: new Date(NOW + 1).toISOString() },
    { attempt: 2, nextAt: new Date(NOW - 1).toISOString() },
    { attempt: MAX_ATTEMPTS },
  ];
  const base = { now: NOW } as const;

  test('start, continue, lead and stop', () => {
    let cells = 0;
    const check = (step: Step): void => {
      cells += 1;
      expect(STEPS.has(step.step)).toBe(true);
    };
    for (const wanted of bools)
      for (const switchOn of bools)
        for (const config of [CONFIG, 'cfg-b'])
          for (const pace of paces) {
            const shared = { ...base, wanted, switchOn, config };
            for (const ferret of ferrets)
              for (const blocker of [undefined, { code: 'no-folder', why: 'x' } as const])
                check(nextStep(intent('start', pace), { ...shared, kind: 'start', ferret, blocker }));
            const refused = { code: 'no-authority', why: 'x' } as const;
            for (const carrier of bools)
              for (const delivery of deliveries)
                for (const blocker of [undefined, refused])
                  check(
                    nextStep(intent('continue', { ferret: 'h-1', ...pace }), {
                      ...shared,
                      kind: 'continue',
                      carrier,
                      delivery,
                      blocker,
                    }),
                  );
            for (const lead of ['live', 'down', 'none'] as const)
              for (const blocker of [undefined, refused])
                check(nextStep(intent('lead', pace), { ...shared, kind: 'lead', lead, blocker }));
            for (const holder of ['helper', 'other', 'none'] as const)
              for (const order of ['owed', 'clear'] as const)
                check(nextStep(intent('stop', pace), { ...shared, kind: 'stop', holder, order }));
          }
    expect(cells).toBe(2 * 2 * 2 * 4 * (6 * 2 + 2 * 7 * 2 + 3 * 2 + 6));
  });

  test('a closed intent, and facts of another kind, only wait', () => {
    for (const outcome of [{ kind: 'done' }, { kind: 'cancelled', why: 'x' }] as const)
      expect(nextStep(intent('start', { outcome }), { ...common, kind: 'start', ferret: 'live' }).step).toBe('wait');
    expect(nextStep(intent('start'), { ...common, kind: 'lead', lead: 'live' }).step).toBe('wait');
  });
});
