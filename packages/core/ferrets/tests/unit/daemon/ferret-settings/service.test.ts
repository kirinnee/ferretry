import { beforeEach, describe, expect, it } from 'bun:test';
import { type FerretId, RuntimeControlError, type RuntimeControlRequest } from '../../../../contract/index.ts';
import { changeFromTool } from '../../../../daemon/lib/ferret-settings/surface.ts';
import {
  BACKOFF_CAP_MS,
  BACKSTOP_MS,
  CONFIRM_LOOK_MS,
  type FerretSettingsPorts,
  FerretSettingsService,
} from '../../../../daemon/lib/ferret-settings/service.ts';

const SELF = 'f1' as FerretId;
const HELPER = 'f3' as FerretId;
const STRANGER = 'f2' as FerretId;

/** Every test must finish well inside this: a hang is a failure, never a wait. */
const HANG_GUARD_MS = 300;
const test = (name: string, run: () => Promise<void>): void => {
  it(name, run, HANG_GUARD_MS);
};

const flush = async (): Promise<void> => {
  await new Promise(resolve => setImmediate(resolve));
};

/** A clock the test moves: `sleep` resolves only when time is advanced past it. The confirmation look is not a wait. */
class FakeClock {
  now = 0;
  readonly requested: number[] = [];
  readonly #timers: Array<{ at: number; wake: () => void }> = [];
  readonly sleep = async (ms: number): Promise<void> => {
    if (ms === CONFIRM_LOOK_MS) return;
    this.requested.push(ms);
    await new Promise<void>(resolve => {
      this.#timers.push({ at: this.now + ms, wake: resolve });
    });
  };

  async advance(ms: number): Promise<void> {
    const target = this.now + ms;
    for (;;) {
      await flush();
      const due = this.#timers.filter(timer => timer.at <= target).sort((a, b) => a.at - b.at)[0];
      if (due === undefined) break;
      this.#timers.splice(this.#timers.indexOf(due), 1);
      this.now = due.at;
      due.wake();
    }
    this.now = target;
    await flush();
  }
}

/** A latch: the code under test parks on `open` until the test calls `release`, after announcing it is there. */
const latch = () => {
  let release: () => void = () => undefined;
  const open = new Promise<void>(resolve => {
    release = resolve;
  });
  let entered: () => void = () => undefined;
  const reached = new Promise<void>(resolve => {
    entered = resolve;
  });
  return { open, release, entered, reached };
};

/** What a call heard, as a value: the receipt, or the error it threw. */
const heard = async <T>(work: Promise<T>): Promise<T | Error> =>
  await work.then(
    value => value,
    (error: unknown) => error as Error,
  );

/** The fake registry, the runtime control and the history, and the hooks a test uses to put an event at the worst moment. */
class Rig {
  /** The registry's state for every ferret, as the worker reads it as a level; `undefined` is a ferret that is gone. */
  state: string | undefined = 'idle';
  incarnation = 'pane-1';
  busy = false;
  /** How many more `control` calls answer busy before the pane frees up. */
  busyFor = 0;
  /** Failures to answer with, per request action (the harness's reason): at check time and at apply time. */
  refuse = new Map<string, Error>();
  applyRefuse = new Map<string, Error>();
  readonly controlled: Array<{
    caller: FerretId | undefined;
    target: FerretId;
    request: RuntimeControlRequest;
    requestId: string;
  }> = [];
  readonly checked: RuntimeControlRequest[] = [];
  readonly journal: Array<{ ferret: FerretId; event: string; data: Readonly<Record<string, unknown>> }> = [];
  readonly warned: string[] = [];
  readonly held: Array<{ ferret: FerretId; caller: FerretId | undefined }> = [];
  readonly clock = new FakeClock();
  ids = 0;
  /** The harness takes a model and its effort in one drive (Codex); false = one at a time (Claude). */
  combine = true;
  confirmOpen = false;
  holdFails = false;
  sleepFails = false;
  /** Runs while a `check` / the id lookup / a control (after the pane took it) / a history row is awaited. */
  onCheck: (() => Promise<void>) | undefined;
  onUsed: (() => Promise<void>) | undefined;
  onControl: (() => Promise<void>) | undefined;
  onHold: (() => Promise<void>) | undefined;
  journalRejects = new Set<string>();
  journalThrows = new Set<string>();

  /** The rows the settings flow wrote, without the per-request audit row. */
  rows(): Rig['journal'] {
    return this.journal.filter(row => row.event !== 'control.settings_requested');
  }

  events(): string[] {
    return this.rows().map(row => row.event);
  }

  ports(): FerretSettingsPorts {
    return {
      resolve: async reference => (['f1', 'f2', 'f3'].includes(reference) ? (reference as FerretId) : undefined),
      stateOf: () => this.state,
      incarnationOf: () => this.incarnation,
      control: async (caller, target, request, requestId) => {
        const refused = this.applyRefuse.get(request.action);
        if (refused !== undefined) throw refused;
        if (this.busy || this.busyFor > 0) {
          if (this.busyFor > 0) this.busyFor -= 1;
          throw new RuntimeControlError('busy', 'a runtime control is available only while the harness is idle');
        }
        await this.onControl?.();
        this.controlled.push({ caller, target, request, requestId });
      },
      check: async (_caller, _target, request) => {
        await this.onCheck?.();
        const refused = this.refuse.get(request.action);
        if (refused !== undefined) throw refused;
        this.checked.push(request);
      },
      // A port that throws instead of rejecting (a bug in an adapter): not an async function on purpose.
      journal: (ferret, event, data) => {
        if (this.journalThrows.has(event)) throw new Error('the journal broke');
        if (this.journalRejects.has(event)) return Promise.reject(new Error('the history is not writable'));
        this.journal.push({ ferret, event, data });
        return Promise.resolve();
      },
      // The ledger holds an id from the moment a control is typed, finished or not: the stand-in is the same lookup.
      used: async (_caller, target, requestId) => {
        await this.onUsed?.();
        return this.controlled.some(c => c.target === target && c.requestId === requestId);
      },
      combinesEffort: async () => this.combine,
      modelConfirmOpen: async () => this.confirmOpen,
      hold: async (ferret, caller) => {
        await this.onHold?.();
        if (this.holdFails) throw new Error('the owner could not be reached');
        this.held.push({ ferret, caller });
      },
      clientName: 'fy',
      newRequestId: () => `generated-${++this.ids}`,
      sleep: async ms => {
        if (this.sleepFails) throw new Error('the clock broke');
        await this.clock.sleep(ms);
      },
      warn: message => {
        this.warned.push(message);
      },
    };
  }
}

/** A service over a fresh rig. */
const world = () => {
  const rig = new Rig();
  const service = new FerretSettingsService(rig.ports());
  return { rig, service, clock: rig.clock };
};

describe('redesign R1 regressions', () => {
  test('the ferret settings tool returns the Codex owner-only refusal and applies none of a mixed request', async () => {
    const { rig, service } = world();
    const reply = await changeFromTool(service, SELF, { effort: 'low', fast: false });
    expect(reply).toEqual({ text: 'fast mode is changed by the owner only', isError: true });
    expect(rig.controlled).toEqual([]);
    expect(rig.held).toEqual([]);
    expect(rig.journal).toEqual([]);
  });
  test('Codex fast is owner-only at admission in either direction, with no side effects', async () => {
    const { rig, service } = world();
    for (const fast of [false, true]) {
      expect(await heard(service.change(SELF, 'f1', { effort: 'low', fast }))).toMatchObject({
        message: 'fast mode is changed by the owner only',
      });
    }
    expect(rig.controlled).toEqual([]);
    expect(rig.checked).toEqual([]);
    expect(rig.held).toEqual([]);
    expect(rig.journal).toEqual([]);
  });

  for (const boundary of ['admission', 'waiting', 'step'] as const) {
    test(`a new incarnation during ${boundary} ends the old request even when the stop event was missed`, async () => {
      const { rig, service } = world();
      rig.combine = false;
      const gate = latch();
      const pause = async () => {
        gate.entered();
        await gate.open;
      };
      if (boundary === 'admission') rig.onCheck = pause;
      if (boundary === 'step') rig.onControl = pause;
      if (boundary === 'waiting') rig.state = 'working';
      const call = heard(service.change(SELF, 'f1', { model: 'haiku', effort: 'low' }, 'old'));
      if (boundary === 'waiting') expect(await call).toMatchObject({ outcome: 'queued' });
      else await gate.reached;
      rig.state = 'idle';
      rig.incarnation = 'pane-2';
      service.wake(SELF);
      gate.release();
      if (boundary !== 'waiting') expect(await call).toMatchObject({ message: expect.stringContaining('stopped') });
      await flush();
      expect(rig.controlled.map(c => c.request.action)).toEqual(boundary === 'step' ? ['model'] : []);
      expect(rig.events()).toEqual(
        boundary === 'waiting'
          ? ['control.settings_discarded']
          : boundary === 'step'
            ? ['control.settings_applied']
            : [],
      );
    });
  }

  test('stop during the first queued append pairs its row with discarded and rejects STOPPED', async () => {
    const rig = new Rig();
    rig.state = 'working';
    const gate = latch();
    const ports = rig.ports();
    const service = new FerretSettingsService({
      ...ports,
      journal: async (ferret, event, data) => {
        await ports.journal(ferret, event, data);
        if (event === 'control.settings_requested') {
          gate.entered();
          await gate.open;
        }
      },
    });
    const call = heard(service.change(SELF, 'f1', { effort: 'low' }, 'r1'));
    await gate.reached;
    service.dropped(SELF);
    gate.release();
    expect(await call).toMatchObject({ message: expect.stringContaining('stopped') });
    await flush();
    expect(rig.journal.map(row => row.event)).toEqual(['control.settings_requested', 'control.settings_discarded']);
    expect(rig.controlled).toEqual([]);
  });

  test('an unchanged Codex owner fast request says unchanged, never sent', async () => {
    const rig = new Rig();
    const service = new FerretSettingsService({ ...rig.ports(), control: async () => undefined });
    const receipt = await service.change(undefined, 'f1', { fast: false });
    expect(receipt.summary).toContain('unchanged');
    expect(receipt.summary).not.toContain('was sent');
  });
});

describe('FerretSettingsService.change: the request is applied by one worker', () => {
  let rig: Rig;
  let service: FerretSettingsService;
  beforeEach(() => {
    ({ rig, service } = world());
  });

  test('an idle ferret applies at once, and the receipt says so', async () => {
    const receipt = await service.change(SELF, 'f1', { model: 'haiku', effort: 'low' }, 'r1');
    expect(receipt).toEqual({
      ferret: SELF,
      outcome: 'applied',
      change: { model: 'haiku', effort: 'low' },
      summary: 'Applied to f1: model haiku, effort low.',
    });
    expect(rig.controlled.map(c => [c.target, c.request, c.requestId])).toEqual([
      [SELF, { action: 'model', model: 'haiku', effort: 'low' }, 'r1:0'],
    ]);
    expect(rig.journal.map(row => [row.event, row.data.outcome])).toEqual([['control.settings_requested', 'applied']]);
  });

  test('a request with no id is given one', async () => {
    rig.combine = false;
    await service.change(SELF, 'f1', { fast: false });
    expect(rig.controlled[0]?.requestId).toBe('generated-1:0');
  });

  test('mid-turn (working) it waits, never refused: the receipt says queued and the harness was asked first', async () => {
    rig.state = 'working';
    const receipt = await service.change(SELF, 'f1', { model: 'haiku' }, 'r1');
    expect(receipt.outcome).toBe('queued');
    expect(receipt.summary).toBe(
      'Queued for f1: model haiku. It applies when the ferret is back at its prompt (normally right after this turn).',
    );
    expect(rig.controlled).toEqual([]);
    // The harness's own refusal is checked BEFORE waiting, so a waiting change can be applied.
    expect(rig.checked).toEqual([{ action: 'model', model: 'haiku' }]);
  });

  test('a waiting change is applied once at the next wake that finds the ferret idle, with one history row', async () => {
    rig.state = 'working';
    await service.change(SELF, 'f1', { model: 'haiku', effort: 'low' }, 'r1');
    rig.state = 'idle';
    service.wake(SELF);
    service.wake(SELF);
    await flush();
    expect(rig.controlled.map(c => [c.caller, c.request, c.requestId])).toEqual([
      [SELF, { action: 'model', model: 'haiku', effort: 'low' }, 'r1:0'],
    ]);
    expect(rig.rows()).toEqual([
      {
        ferret: SELF,
        event: 'control.settings_applied',
        data: { queued: true, change: { model: 'haiku', effort: 'low' }, by: 'f1' },
      },
    ]);
  });

  test('a wake taken while working resets the earlier idle-prompt backoff', async () => {
    const { rig, service, clock } = world();
    rig.busyFor = 3;
    await service.change(SELF, 'f1', { effort: 'low' }, 'r1');
    await clock.advance(1_000);
    expect(clock.requested).toEqual([1_000, 2_000]);
    rig.state = 'working';
    await clock.advance(2_000);
    expect(clock.requested.at(-1)).toBe(BACKSTOP_MS);
    service.wake(SELF);
    await flush();
    rig.state = 'idle';
    service.wake(SELF);
    await flush();
    expect(clock.requested.at(-1)).toBe(1_000);
    await clock.advance(1_000);
    expect(rig.controlled).toHaveLength(1);
  });

  test('a person’s waiting change is applied as a person', async () => {
    rig.state = 'working';
    await service.change(undefined, 'f1', { effort: 'high' }, 'r1');
    rig.state = 'idle';
    service.wake(SELF);
    await flush();
    expect(rig.controlled[0]?.caller).toBeUndefined();
    expect(rig.rows()[0]?.data.by).toBe('a person');
  });

  test('a lead changing its helper applies as the lead', async () => {
    await service.change(SELF, 'f3', { effort: 'low' }, 'r1');
    expect(rig.controlled[0]).toMatchObject({ caller: SELF, target: HELPER });
  });

  test('an unknown ferret is not found', async () => {
    const error = await heard(service.change(SELF, 'nobody', { effort: 'low' }));
    expect(error).toMatchObject({ failure: 'not_found' });
  });

  test('a change the harness cannot express is refused even when the ferret is busy, and nothing waits', async () => {
    rig.combine = false;
    rig.state = 'working';
    rig.refuse.set('fast', new RuntimeControlError('unsupported', 'Sonnet has no fast mode'));
    const error = await heard(service.change(SELF, 'f1', { fast: false }, 'r1'));
    expect(error).toMatchObject({ failure: 'unsupported', message: 'Sonnet has no fast mode' });
    await expect(service.change(SELF, 'f1', { effort: 'low' }, 'r2')).resolves.toMatchObject({ outcome: 'queued' });
  });

  test('another ferret outside the lineage is refused by the runtime control, and nothing waits', async () => {
    rig.refuse.set('effort', new RuntimeControlError('refused', 'ferret f2 may not touch f1'));
    const error = await heard(service.change(STRANGER, 'f1', { effort: 'low' }, 'r1'));
    expect(error).toMatchObject({ failure: 'refused' });
    expect(rig.controlled).toEqual([]);
  });

  test('a refusal that is not a runtime-control refusal goes on as it came', async () => {
    rig.refuse.set('effort', new TypeError('the registry broke'));
    expect(await heard(service.change(SELF, 'f1', { effort: 'low' }, 'r1'))).toBeInstanceOf(TypeError);
  });

  test('a caller that lost its reach before the step was typed fails as that caller, and the rest is not typed', async () => {
    rig.combine = false;
    rig.applyRefuse.set('effort', new RuntimeControlError('refused', 'ferret f1 may not touch f3'));
    const error = await heard(service.change(SELF, 'f1', { model: 'haiku', effort: 'low' }, 'r1'));
    expect(error).toMatchObject({ failure: 'refused' });
    expect(rig.controlled.map(c => c.request.action)).toEqual(['model']);
  });
});

describe('FerretSettingsService: spend is the owner’s', () => {
  let rig: Rig;
  let service: FerretSettingsService;
  beforeEach(() => {
    ({ rig, service } = world());
    rig.combine = false;
  });

  test('a ferret turning fast mode ON is held for the owner, and nothing is typed', async () => {
    const receipt = await service.change(SELF, 'f1', { fast: true }, 'r1');
    expect(receipt).toMatchObject({ outcome: 'held', change: {}, held: { fast: true } });
    expect(receipt.summary).toContain('fast mode was not turned on');
    expect(receipt.summary).toContain('`fy ferret fast on --ferret f1`');
    expect(rig.held).toEqual([{ ferret: SELF, caller: SELF }]);
    expect(rig.controlled).toEqual([]);
    expect(rig.journal.map(row => [row.event, row.data.outcome, row.data.held])).toEqual([
      ['control.settings_requested', 'held', { fast: true }],
    ]);
  });

  test('it is held even when the ferret is busy, and never waits', async () => {
    rig.state = 'working';
    const receipt = await service.change(SELF, 'f1', { fast: true }, 'r1');
    expect(receipt.outcome).toBe('held');
    service.wake(SELF);
    await flush();
    expect(rig.controlled).toEqual([]);
  });

  test('fast mode OFF is applied directly, and so is anything a person asks', async () => {
    await service.change(SELF, 'f1', { fast: false }, 'r1');
    await service.change(undefined, 'f1', { fast: true }, 'r2');
    expect(rig.controlled.map(c => [c.caller, c.request])).toEqual([
      [SELF, { action: 'fast', fast: false }],
      [undefined, { action: 'fast', fast: true }],
    ]);
    expect(rig.held).toEqual([]);
  });

  test('a Codex fast step is SENT, and the receipt says Codex confirms it at its next turn', async () => {
    rig.combine = true;
    const receipt = await service.change(undefined, 'f1', { fast: false }, 'r1');
    expect(receipt.summary).toBe(
      'Applied to f1: fast off. Fast mode off was sent; Codex confirms it at its next turn.',
    );
  });

  test('a Claude fast step names the state, so its receipt claims it', async () => {
    rig.combine = false;
    const receipt = await service.change(SELF, 'f1', { fast: false }, 'r1');
    expect(receipt.summary).toBe('Applied to f1: fast off.');
  });

  test('a fast mode the harness cannot express is refused in its words before it is held', async () => {
    rig.refuse.set('fast', new RuntimeControlError('unsupported', 'Sonnet 5.5 has no fast mode'));
    const error = await heard(service.change(SELF, 'f1', { fast: true }, 'r1'));
    expect(error).toMatchObject({ failure: 'unsupported' });
    expect(rig.held).toEqual([]);
  });

  test('the rest of a change goes ahead and the receipt says what was held', async () => {
    const receipt = await service.change(SELF, 'f1', { effort: 'low', fast: true }, 'r1');
    expect(receipt).toMatchObject({ outcome: 'applied', change: { effort: 'low' }, held: { fast: true } });
    expect(receipt.summary).toContain('Applied to f1: effort low. Also, fast mode was not turned on');
  });

  test('a waiting change with a held part says so in its queued receipt too', async () => {
    rig.state = 'working';
    const receipt = await service.change(SELF, 'f1', { effort: 'low', fast: true }, 'r1');
    expect(receipt.outcome).toBe('queued');
    expect(receipt.summary).toContain('Also, fast mode was not turned on');
  });

  test('a notice to the owner that could not be raised is warned, and the change stays held', async () => {
    rig.holdFails = true;
    const receipt = await service.change(SELF, 'f1', { fast: true }, 'r1');
    expect(receipt.outcome).toBe('held');
    expect(receipt.summary).toContain('they could not be told, so ask them');
    expect(rig.warned).toEqual(['the owner could not be told that fast mode was asked for']);
  });

  test('a model and fast mode together are refused up front with a sentence: nothing is checked, typed or held', async () => {
    const error = await heard(service.change(SELF, 'f1', { model: 'haiku', fast: false }, 'r1'));
    expect(error).toMatchObject({ failure: 'invalid' });
    expect(rig.checked).toEqual([]);
    expect(rig.controlled).toEqual([]);
  });
});

describe('FerretSettingsService: the order of a request', () => {
  let rig: Rig;
  let service: FerretSettingsService;
  beforeEach(() => {
    ({ rig, service } = world());
    rig.combine = false;
  });

  test('Claude sends the model first and the effort second, as two controls with their own ids', async () => {
    await service.change(SELF, 'f1', { model: 'haiku', effort: 'low' }, 'r1');
    expect(rig.controlled.map(c => [c.request.action, c.requestId])).toEqual([
      ['model', 'r1:0'],
      ['effort', 'r1:1'],
    ]);
  });

  test('a waiting pair is applied in that order at the wake', async () => {
    rig.state = 'working';
    await service.change(SELF, 'f1', { model: 'haiku', effort: 'low' }, 'r1');
    rig.state = 'idle';
    service.wake(SELF);
    await flush();
    expect(rig.controlled.map(c => c.request.action)).toEqual(['model', 'effort']);
  });

  test('the harness is asked about the model only: the effort is judged against the model it is switched to', async () => {
    await service.change(SELF, 'f1', { model: 'haiku', effort: 'low' }, 'r1');
    expect(rig.checked.map(request => request.action)).toEqual(['model']);
  });

  test('an effort alone is asked of the model in force', async () => {
    await service.change(SELF, 'f1', { effort: 'low' }, 'r1');
    expect(rig.checked).toEqual([{ action: 'effort', effort: 'low' }]);
  });

  test('a model that fails fails the effort too, with the model’s reason, and types neither', async () => {
    rig.applyRefuse.set('model', new RuntimeControlError('failed', 'the picker did not take it'));
    const error = await heard(service.change(SELF, 'f1', { model: 'haiku', effort: 'low' }, 'r1'));
    expect(error).toMatchObject({ failure: 'failed', message: 'the picker did not take it' });
    expect(rig.controlled).toEqual([]);
  });

  test('Codex takes the pair in one drive', async () => {
    rig.combine = true;
    await service.change(SELF, 'f1', { model: 'gpt-6', effort: 'low' }, 'r1');
    expect(rig.controlled.map(c => c.request)).toEqual([{ action: 'model', model: 'gpt-6', effort: 'low' }]);
  });
});

describe('FerretSettingsService: history', () => {
  let rig: Rig;
  let service: FerretSettingsService;
  beforeEach(() => {
    ({ rig, service } = world());
  });

  test('every request leaves a row naming the caller, the outcome and the change', async () => {
    await service.change(SELF, 'f3', { effort: 'low' }, 'r1');
    expect(rig.journal).toEqual([
      {
        ferret: HELPER,
        event: 'control.settings_requested',
        data: { by: 'f1', outcome: 'applied', change: { effort: 'low' } },
      },
    ]);
  });

  test('a history that cannot be written is warned about and never fails the change', async () => {
    rig.journalRejects.add('control.settings_requested');
    const receipt = await service.change(SELF, 'f1', { effort: 'low' }, 'r1');
    expect(receipt.outcome).toBe('applied');
    expect(rig.warned).toEqual(['a ferret settings change could not be journalled']);
  });

  test('a row of a waiting change that cannot be written loses nothing: the rest still applies', async () => {
    rig.state = 'working';
    rig.journalRejects.add('control.settings_applied');
    await service.change(SELF, 'f1', { effort: 'low' }, 'r1');
    rig.state = 'idle';
    service.wake(SELF);
    await flush();
    expect(rig.controlled.length).toBe(1);
    expect(rig.warned).toEqual(['a ferret settings change could not be journalled']);
    await expect(service.change(SELF, 'f1', { effort: 'high' }, 'r2')).resolves.toMatchObject({ outcome: 'applied' });
  });

  test('a ferret with no request and no registry state wakes and drops nothing', async () => {
    service.wake(SELF);
    service.dropped(SELF);
    await expect(service.change(SELF, 'f1', { effort: 'low' }, 'r1')).resolves.toMatchObject({ outcome: 'applied' });
  });
});

describe('FerretSettingsService: the request id is the request’s, judged once before any side effect', () => {
  let rig: Rig;
  let service: FerretSettingsService;
  beforeEach(() => {
    ({ rig, service } = world());
  });

  test('a fast-on-only request with a spent id is refused: no owner notice, no history row', async () => {
    await service.change(SELF, 'f1', { effort: 'low' }, 'r1');
    rig.journal.length = 0;
    const error = await heard(service.change(SELF, 'f1', { fast: true }, 'r1'));
    expect(error).toMatchObject({ failure: 'invalid' });
    expect(rig.held).toEqual([]);
    expect(rig.journal).toEqual([]);
  });

  test('a finished id reused with the same or a different payload is refused, and never answers with the old effect', async () => {
    await service.change(SELF, 'f1', { effort: 'low' }, 'r1');
    for (const change of [{ effort: 'low' }, { effort: 'high' }, { fast: false }] as const) {
      const error = await heard(service.change(SELF, 'f1', change, 'r1'));
      expect(error).toMatchObject({ failure: 'invalid', message: 'request id r1 was already used; use a new id' });
    }
    expect(rig.controlled.length).toBe(1);
  });

  test('the same id on another ferret is its own request', async () => {
    await service.change(SELF, 'f1', { effort: 'low' }, 'r1');
    await expect(service.change(SELF, 'f3', { effort: 'low' }, 'r1')).resolves.toMatchObject({ outcome: 'applied' });
  });
});

/**
 * THE LIFECYCLE TABLE (docs/launch-settings.md): one test per row, each on a fake clock and a fake registry, each guarded
 * against a hang. Row 19 (a daemon restart forgets a waiting request) is a declared gap in the docs, not a test.
 */
describe('FerretSettingsService: the request lifecycle table, one test per row', () => {
  const rows: Array<{ row: number; name: string; run: () => Promise<void> }> = [
    {
      row: 1,
      name: 'no slot + a new request: the slot is created in the same tick and the worker starts',
      run: async () => {
        const { rig, service } = world();
        const gate = latch();
        rig.onCheck = async () => {
          gate.entered();
          await gate.open;
        };
        const call = service.change(SELF, 'f1', { effort: 'low' }, 'r1');
        await gate.reached;
        // The worker is in admission, and the slot is its: a second request is refused rather than started.
        await expect(service.change(SELF, 'f1', { effort: 'high' }, 'r2')).rejects.toMatchObject({
          failure: 'refused',
        });
        gate.release();
        expect((await call).outcome).toBe('applied');
      },
    },
    {
      row: 2,
      name: 'any non-DONE state + another request (same id, new id, a person, a fast-on): refused, the original untouched',
      run: async () => {
        const { rig, service } = world();
        rig.state = 'working';
        const first = await service.change(SELF, 'f1', { model: 'haiku', effort: 'low' }, 'r1');
        expect(first.outcome).toBe('queued');
        for (const [caller, change, id] of [
          [SELF, { model: 'haiku', effort: 'low' }, 'r1'],
          [SELF, { effort: 'high' }, 'r2'],
          [undefined, { effort: 'high' }, 'r3'],
          [SELF, { fast: true }, 'r4'],
        ] as const) {
          const error = await heard(service.change(caller, 'f1', change, id));
          expect(error).toMatchObject({
            failure: 'refused',
            message: 'a settings change is already waiting for this ferret; try again when it is applied',
          });
        }
        rig.state = 'idle';
        service.wake(SELF);
        await flush();
        expect(rig.controlled.map(c => c.requestId)).toEqual(['r1:0']);
        expect(rig.held).toEqual([]);
      },
    },
    {
      row: 3,
      name: 'ADMITTING: a bundle refusal, a spent id, a check refusal, a throw → DONE(refused): rejects with the reason, slot free',
      run: async () => {
        const { rig, service } = world();
        await service.change(SELF, 'f1', { effort: 'low' }, 'spent');
        expect(await heard(service.change(undefined, 'f1', { model: 'm', fast: true }, 'a'))).toMatchObject({
          failure: 'invalid',
        });
        expect(await heard(service.change(SELF, 'f1', { effort: 'low' }, 'spent'))).toMatchObject({
          failure: 'invalid',
        });
        rig.refuse.set('effort', new RuntimeControlError('unsupported', 'no such level'));
        expect(await heard(service.change(SELF, 'f1', { effort: 'zzz' }, 'b'))).toMatchObject({
          message: 'no such level',
        });
        rig.refuse.clear();
        rig.onUsed = async () => {
          throw new Error('the ledger broke');
        };
        expect(await heard(service.change(SELF, 'f1', { effort: 'low' }, 'c'))).toMatchObject({
          message: 'the ledger broke',
        });
        rig.onUsed = undefined;
        // Every refusal released the slot.
        await expect(service.change(SELF, 'f1', { effort: 'high' }, 'd')).resolves.toMatchObject({
          outcome: 'applied',
        });
        expect(rig.controlled.map(c => c.requestId)).toEqual(['spent:0', 'd:0']);
      },
    },
    {
      row: 4,
      name: 'ADMITTING: a stop seen before the hold → DONE(stopped): rejects STOPPED; no hold, no notice (a flag or the level)',
      run: async () => {
        const { rig, service } = world();
        rig.combine = false;
        const gate = latch();
        rig.onCheck = async () => {
          rig.onCheck = undefined;
          gate.entered();
          await gate.open;
        };
        const flagged = heard(service.change(SELF, 'f1', { fast: true }, 'r1'));
        await gate.reached;
        service.dropped(SELF);
        gate.release();
        expect(await flagged).toMatchObject({ failure: 'failed', message: expect.stringContaining('stopped') });
        // The same through the registry level, with no flag at all.
        const second = latch();
        rig.onCheck = async () => {
          rig.onCheck = undefined;
          second.entered();
          await second.open;
        };
        const levelled = heard(service.change(SELF, 'f1', { fast: true }, 'r2'));
        await second.reached;
        rig.state = 'stopped';
        second.release();
        expect(await levelled).toMatchObject({ message: expect.stringContaining('stopped') });
        expect(rig.held).toEqual([]);
        expect(rig.journal).toEqual([]);
      },
    },
    {
      row: 5,
      name: 'ADMITTING: held only (fast-on from a ferret, no steps) → hold → DONE(held): a held receipt and the owner notice',
      run: async () => {
        const { rig, service } = world();
        rig.combine = false;
        const receipt = await service.change(SELF, 'f1', { fast: true }, 'r1');
        expect(receipt.outcome).toBe('held');
        expect(rig.held).toEqual([{ ferret: SELF, caller: SELF }]);
        expect(rig.controlled).toEqual([]);
      },
    },
    {
      row: 6,
      name: 'ADMITTING: a stop that lands during the hold’s own await → DONE(held): truthful, nothing typed, the notice stays',
      run: async () => {
        const { rig, service } = world();
        rig.combine = false;
        rig.onHold = async () => {
          service.dropped(SELF);
          rig.state = 'stopped';
        };
        const receipt = await service.change(SELF, 'f1', { fast: true }, 'r1');
        expect(receipt.outcome).toBe('held');
        expect(rig.held).toEqual([{ ferret: SELF, caller: SELF }]);
        expect(rig.controlled).toEqual([]);
      },
    },
    {
      row: 7,
      name: 'ADMITTING ok with steps → WAITING: the slot is the worker’s until it ends',
      run: async () => {
        const { rig, service } = world();
        rig.state = 'working';
        const receipt = await service.change(SELF, 'f1', { effort: 'low' }, 'r1');
        expect(receipt.outcome).toBe('queued');
        await expect(service.change(SELF, 'f1', { effort: 'high' }, 'r2')).rejects.toMatchObject({
          failure: 'refused',
        });
      },
    },
    {
      row: 8,
      name: 'WAITING + stop → DONE(stopped): rejects STOPPED when untold, a settings_discarded row once told',
      run: async () => {
        // Told: a waiting request is dropped, and the history says it never applied, and why.
        const { rig, service } = world();
        rig.state = 'working';
        await service.change(SELF, 'f1', { model: 'haiku' }, 'r1');
        service.dropped(SELF);
        await flush();
        expect(rig.rows()).toEqual([
          {
            ferret: SELF,
            event: 'control.settings_discarded',
            data: {
              queued: true,
              change: { model: 'haiku' },
              by: 'f1',
              reason: 'the ferret stopped before this change was applied',
            },
          },
        ]);
        expect(rig.controlled).toEqual([]);
        // Untold: the stop lands in the hold of a request that also has a step; the call hears STOPPED, nothing typed.
        const other = world();
        other.rig.combine = false;
        other.rig.onHold = async () => {
          other.service.dropped(SELF);
        };
        const error = await heard(other.service.change(SELF, 'f1', { effort: 'low', fast: true }, 'r2'));
        expect(error).toMatchObject({ message: expect.stringContaining('stopped') });
        expect(other.rig.controlled).toEqual([]);
        // The slot is free either way.
        rig.state = 'idle';
        await expect(service.change(SELF, 'f1', { effort: 'low' }, 'r3')).resolves.toMatchObject({
          outcome: 'applied',
        });
      },
    },
    {
      row: 9,
      name: 'WAITING + registry not idle → waits for a wake or the 60 s backstop; the first time it tells queued',
      run: async () => {
        const { rig, service, clock } = world();
        rig.state = 'working';
        const receipt = await service.change(SELF, 'f1', { effort: 'low' }, 'r1');
        expect(receipt.outcome).toBe('queued');
        expect(clock.requested).toEqual([BACKSTOP_MS]);
        // The registry flips to idle and the event is MISSED: the backstop alone applies it, within 60 s.
        rig.state = 'idle';
        await clock.advance(BACKSTOP_MS);
        expect(rig.controlled.map(c => c.requestId)).toEqual(['r1:0']);
        expect(rig.events()).toEqual(['control.settings_applied']);
      },
    },
    {
      row: 10,
      name: 'WAITING + registry idle → APPLYING the next step, at once',
      run: async () => {
        const { rig, service } = world();
        rig.state = 'working';
        await service.change(SELF, 'f1', { effort: 'low' }, 'r1');
        rig.state = 'idle';
        service.wake(SELF);
        await flush();
        expect(rig.controlled.length).toBe(1);
      },
    },
    {
      row: 11,
      name: 'APPLYING ok, more steps, no stop → the next step, in order',
      run: async () => {
        const { rig, service } = world();
        rig.combine = false;
        const receipt = await service.change(SELF, 'f1', { model: 'haiku', effort: 'low' }, 'r1');
        expect(receipt.outcome).toBe('applied');
        expect(rig.controlled.map(c => c.request.action)).toEqual(['model', 'effort']);
      },
    },
    {
      row: 12,
      name: 'APPLYING ok, then a stop seen before the next step → DONE(stopped): the applied part is recorded, later steps never typed',
      run: async () => {
        const { rig, service } = world();
        rig.combine = false;
        const gate = latch();
        rig.onControl = async () => {
          rig.onControl = undefined;
          gate.entered();
          await gate.open;
        };
        const call = heard(service.change(SELF, 'f1', { model: 'haiku', effort: 'low' }, 'r1'));
        await gate.reached;
        rig.state = 'stopped';
        service.wake(SELF);
        gate.release();
        expect(await call).toMatchObject({ message: expect.stringContaining('stopped') });
        expect(rig.controlled.map(c => c.request.action)).toEqual(['model']);
        expect(rig.rows()).toEqual([
          {
            ferret: SELF,
            event: 'control.settings_applied',
            data: { queued: false, change: { model: 'haiku' }, by: 'f1', partial: true },
          },
        ]);
      },
    },
    {
      row: 13,
      name: 'APPLYING ok, the last step → DONE(applied): an applied receipt, or a settings_applied row once told',
      run: async () => {
        const { rig, service } = world();
        expect((await service.change(SELF, 'f1', { effort: 'low' }, 'r1')).outcome).toBe('applied');
        rig.state = 'working';
        await service.change(SELF, 'f1', { effort: 'high' }, 'r2');
        rig.state = 'idle';
        service.wake(SELF);
        await flush();
        expect(rig.events()).toEqual(['control.settings_applied']);
        // The last step is applied even when the stop lands right after it.
        const again = world();
        again.rig.onControl = async () => {
          again.service.dropped(SELF);
        };
        expect((await again.service.change(SELF, 'f1', { effort: 'low' }, 'r3')).outcome).toBe('applied');
      },
    },
    {
      row: 14,
      name: 'APPLYING + busy → WAITING with a 1 s → 30 s backoff (a wake resets it); the first time it tells queued',
      run: async () => {
        const { rig, service, clock } = world();
        rig.busyFor = 7;
        const receipt = await service.change(SELF, 'f1', { effort: 'low' }, 'r1');
        expect(receipt.outcome).toBe('queued');
        await clock.advance(120_000);
        expect(clock.requested).toEqual([1_000, 2_000, 4_000, 8_000, 16_000, BACKOFF_CAP_MS, BACKOFF_CAP_MS]);
        expect(rig.controlled.map(c => c.requestId)).toEqual(['r1:0']);
        // A wake resets the backoff.
        const other = world();
        other.rig.busyFor = 4;
        await other.service.change(SELF, 'f1', { effort: 'low' }, 'r1');
        await other.clock.advance(1_000);
        other.service.wake(SELF);
        await flush();
        other.service.wake(SELF);
        await flush();
        expect(other.clock.requested.slice(0, 4)).toEqual([1_000, 2_000, 1_000, 1_000]);
      },
    },
    {
      row: 15,
      name: 'APPLYING + any other refusal or throw → DONE(failed): the rest is not typed; a stop reports STOPPED instead',
      run: async () => {
        const { rig, service } = world();
        rig.combine = false;
        rig.applyRefuse.set('effort', new RuntimeControlError('failed', 'the pane would not take it'));
        const error = await heard(service.change(SELF, 'f1', { model: 'haiku', effort: 'low' }, 'r1'));
        expect(error).toMatchObject({ failure: 'failed', message: 'the pane would not take it' });
        expect(rig.controlled.map(c => c.request.action)).toEqual(['model']);
        // Told, then failed at the wake: the history carries it, with the step that failed and everything after it.
        rig.applyRefuse.clear();
        rig.state = 'working';
        await service.change(SELF, 'f1', { model: 'haiku', effort: 'low' }, 'r2');
        rig.applyRefuse.set('effort', new RuntimeControlError('failed', 'the pane would not take it'));
        rig.state = 'idle';
        service.wake(SELF);
        await flush();
        expect(rig.events().slice(-2)).toEqual(['control.settings_applied', 'control.settings_failed']);
        expect(rig.rows().at(-1)?.data).toEqual({
          queued: true,
          change: { effort: 'low' },
          by: 'f1',
          reason: 'the pane would not take it',
        });
        // A failure of a ferret that stopped is reported as the stop.
        const applying = world();
        applying.rig.applyRefuse.set('effort', new RuntimeControlError('failed', 'the pane is gone'));
        const ports = applying.rig.ports();
        const stopping: FerretSettingsService = new FerretSettingsService({
          ...ports,
          control: async (...args) => {
            stopping.dropped(SELF);
            return await ports.control(...args);
          },
        });
        expect(await heard(stopping.change(SELF, 'f1', { effort: 'low' }, 'r4'))).toMatchObject({
          message: expect.stringContaining('stopped'),
        });
      },
    },
    {
      row: 16,
      name: 'APPLYING a model + “Switch model?” still open → DONE(failed, CONFIRM_WAITING): the effort is not typed',
      run: async () => {
        const { rig, service } = world();
        rig.combine = false;
        rig.confirmOpen = true;
        const error = await heard(service.change(SELF, 'f1', { model: 'haiku', effort: 'low' }, 'r1'));
        expect(error).toMatchObject({ failure: 'failed', message: expect.stringContaining('Switch model?') });
        expect(rig.controlled.map(c => c.request.action)).toEqual(['model']);
      },
    },
    {
      row: 17,
      name: 'any state + a wake while the worker is not waiting → sticky: the next wait returns at once (no lost edge)',
      run: async () => {
        const { rig, service, clock } = world();
        // The ferret is idle; its idle event falls DURING admission; the pane answers busy twice. No further event ever comes.
        const gate = latch();
        rig.onCheck = async () => {
          rig.onCheck = undefined;
          service.wake(SELF);
          gate.entered();
          await gate.open;
        };
        rig.busyFor = 2;
        const call = service.change(SELF, 'f1', { effort: 'high' }, 'r1');
        await gate.reached;
        gate.release();
        expect((await call).outcome).toBe('queued');
        await clock.advance(10_000);
        expect(rig.controlled.map(c => c.requestId)).toEqual(['r1:0']);
        expect(rig.events()).toEqual(['control.settings_applied']);
      },
    },
    {
      row: 18,
      name: 'the worker throws unexpectedly → its finally releases: an untold call rejects, a told one leaves a settings_failed row',
      run: async () => {
        const { rig, service } = world();
        // Untold: the audit and the applied rows throw SYNCHRONOUSLY (not a rejection): even the worker's own handler throws.
        rig.journalThrows.add('control.settings_requested');
        rig.journalThrows.add('control.settings_applied');
        expect(await heard(service.change(SELF, 'f1', { effort: 'low' }, 'r1'))).toMatchObject({
          message: 'the journal broke',
        });
        expect(rig.warned).toContain('a ferret settings request ended unexpectedly');
        rig.journalThrows.clear();
        // The slot was released all the same.
        rig.state = 'working';
        await service.change(SELF, 'f1', { effort: 'low' }, 'r2');
        // Told: #run throws while parking, outside #type's ordinary step-failure path.
        rig.sleepFails = true;
        service.wake(SELF);
        await flush();
        expect(rig.events().at(-1)).toBe('control.settings_failed');
        expect(rig.rows().at(-1)?.data.reason).toBe('the clock broke');
        rig.sleepFails = false;
        rig.state = 'idle';
        await expect(service.change(SELF, 'f1', { effort: 'high' }, 'r3')).resolves.toMatchObject({
          outcome: 'applied',
        });
      },
    },
  ];

  for (const { row, name, run } of rows) test(`row ${row} — ${name}`, run);
});

describe('FerretSettingsService: round 10, the holes an edge-triggered queue left', () => {
  test('r10 #1: an idle event that fell during admission is not the only chance: the backoff applies it with no further events', async () => {
    const { rig, service, clock } = world();
    const gate = latch();
    rig.onCheck = async () => {
      rig.onCheck = undefined;
      service.wake(SELF);
      gate.entered();
      await gate.open;
    };
    rig.busyFor = 2;
    const call = service.change(SELF, 'f1', { effort: 'high' }, 'r1');
    await gate.reached;
    gate.release();
    const receipt = await call;
    for (let tick = 0; tick < 3; tick += 1) await clock.advance(30_000);
    expect(receipt.outcome).toBe('queued');
    expect(rig.controlled.map(c => c.request)).toEqual([{ action: 'effort', effort: 'high' }]);
    expect(rig.events()).toEqual(['control.settings_applied']);
  });

  test('r10 #2a: a stop that lands during admission ends the request: STOPPED, nothing held, nobody told', async () => {
    const { rig, service } = world();
    rig.combine = false;
    const gate = latch();
    rig.onCheck = async () => {
      gate.entered();
      await gate.open;
    };
    const call = heard(service.change(SELF, 'f1', { fast: true }, 'r1'));
    await gate.reached;
    service.dropped(SELF);
    gate.release();
    const outcome = await call;
    expect(outcome).toBeInstanceOf(RuntimeControlError);
    expect((outcome as Error).message).toContain('stopped');
    expect(rig.held).toEqual([]);
  });

  test('r10 #2b: a stop while step 0 is being typed: step 0 completes, step 1 is never sent, the caller hears STOPPED', async () => {
    const { rig, service } = world();
    rig.combine = false;
    const gate = latch();
    rig.onControl = async () => {
      rig.onControl = undefined;
      gate.entered();
      await gate.open;
    };
    const call = heard(service.change(SELF, 'f1', { model: 'haiku', effort: 'low' }, 'r1'));
    await gate.reached;
    service.dropped(SELF);
    gate.release();
    const outcome = await call;
    expect(rig.controlled.map(c => c.request.action)).toEqual(['model']);
    expect(outcome).toBeInstanceOf(RuntimeControlError);
    expect((outcome as Error).message).toContain('stopped');
  });

  test('r10 #2c: step 0 ok, the ferret stops before step 1: no further control is sent, and nothing says applied', async () => {
    const { rig } = world();
    rig.combine = false;
    // The stop lands in the look at the confirmation dialog that follows the model switch.
    rig.confirmOpen = false;
    const ports = rig.ports();
    const stopping = new FerretSettingsService({
      ...ports,
      sleep: async ms => {
        if (ms === CONFIRM_LOOK_MS) stopping.dropped(SELF);
        else await ports.sleep(ms);
      },
    });
    const outcome = await heard(stopping.change(SELF, 'f1', { model: 'haiku', effort: 'low' }, 'r1'));
    expect(rig.controlled.map(c => c.request.action)).toEqual(['model']);
    expect(outcome).toBeInstanceOf(RuntimeControlError);
    expect(rig.rows().some(row => row.event === 'control.settings_applied' && row.data.change === undefined)).toBe(
      false,
    );
    expect(rig.events()).toEqual(['control.settings_applied']);
  });
});
