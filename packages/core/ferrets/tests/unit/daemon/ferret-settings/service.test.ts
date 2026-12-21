import { beforeEach, describe, expect, it } from 'bun:test';
import { type FerretId, RuntimeControlError, type RuntimeControlRequest } from '../../../../contract/index.ts';
import { FerretSettingsService, type FerretSettingsPorts } from '../../../../daemon/lib/ferret-settings/service.ts';

const SELF = 'f1' as FerretId;
const HELPER = 'f3' as FerretId;
const STRANGER = 'f2' as FerretId;

/** What the runtime control was asked, and what it answers: idle, busy, or a refusal in the harness's own words. */
class Rig {
  busy = false;
  /** Failures to answer with, per request action (the harness's reason). */
  refuse = new Map<string, RuntimeControlError>();
  readonly controlled: Array<{
    caller: FerretId | undefined;
    target: FerretId;
    request: RuntimeControlRequest;
    requestId: string;
  }> = [];
  readonly checked: RuntimeControlRequest[] = [];
  readonly journal: Array<{ ferret: FerretId; event: string; data: Readonly<Record<string, unknown>> }> = [];
  readonly warned: string[] = [];
  readonly slept: number[] = [];
  /** How many more `control` calls answer busy before the pane frees up. */
  busyFor = 0;
  ids = 0;

  ports(): FerretSettingsPorts {
    return {
      resolve: async reference => (['f1', 'f2', 'f3'].includes(reference) ? (reference as FerretId) : undefined),
      control: async (caller, target, request, requestId) => {
        const refused = this.refuse.get(request.action);
        if (refused !== undefined) throw refused;
        if (this.busy || this.busyFor > 0) {
          if (this.busyFor > 0) this.busyFor -= 1;
          throw new RuntimeControlError(
            'busy',
            'a runtime control is available only while the harness is waiting at an idle prompt',
          );
        }
        this.controlled.push({ caller, target, request, requestId });
      },
      check: async (_caller, _target, request) => {
        const refused = this.refuse.get(request.action);
        if (refused !== undefined) throw refused;
        this.checked.push(request);
      },
      journal: async (ferret, event, data) => {
        this.journal.push({ ferret, event, data });
      },
      newRequestId: () => `generated-${++this.ids}`,
      sleep: async ms => {
        this.slept.push(ms);
      },
      warn: message => {
        this.warned.push(message);
      },
    };
  }
}

describe('FerretSettingsService.change', () => {
  let rig: Rig;
  let service: FerretSettingsService;
  beforeEach(() => {
    rig = new Rig();
    service = new FerretSettingsService(rig.ports());
  });

  it('an idle ferret applies at once, and the receipt says so', async () => {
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
  });

  it('a request with no id is given one', async () => {
    await service.change(SELF, 'f1', { fast: true });
    expect(rig.controlled[0]?.requestId).toBe('generated-1:0');
  });

  it('mid-turn (busy pane) is queued, never refused, and says it applies after this turn', async () => {
    rig.busy = true;
    const receipt = await service.change(SELF, 'f1', { model: 'haiku' }, 'r1');
    expect(receipt.outcome).toBe('queued');
    expect(receipt.summary).toBe('Queued for f1: model haiku. It applies after this turn.');
    expect(rig.controlled).toEqual([]);
    // The harness's own refusal is checked BEFORE queueing, so a queued change can be applied.
    expect(rig.checked).toEqual([{ action: 'model', model: 'haiku' }]);
  });

  it('applies a queued change at the turn end: once, with one receipt', async () => {
    rig.busy = true;
    await service.change(SELF, 'f1', { model: 'haiku', effort: 'low' }, 'r1');
    rig.busy = false;
    await service.turnEnded(SELF);
    await service.turnEnded(SELF);
    expect(rig.controlled.map(c => [c.caller, c.request, c.requestId])).toEqual([
      [SELF, { action: 'model', model: 'haiku', effort: 'low' }, 'r1:0'],
    ]);
    expect(rig.journal).toEqual([
      {
        ferret: SELF,
        event: 'control.settings_applied',
        data: { queued: true, change: { model: 'haiku', effort: 'low' }, by: 'f1' },
      },
    ]);
  });

  it('two asks mid-turn fold: the later model wins and the ferret switches once', async () => {
    rig.busy = true;
    await service.change(SELF, 'f1', { model: 'haiku' }, 'r1');
    await service.change(SELF, 'f1', { model: 'sonnet', fast: true }, 'r2');
    rig.busy = false;
    await service.turnEnded(SELF);
    expect(rig.controlled.map(c => c.request)).toEqual([
      { action: 'model', model: 'sonnet' },
      { action: 'fast', fast: true },
    ]);
  });

  it('a person queueing for a busy ferret is applied as a person at its turn end', async () => {
    rig.busy = true;
    await service.change(undefined, 'f1', { effort: 'high' }, 'r1');
    rig.busy = false;
    await service.turnEnded(SELF);
    expect(rig.controlled[0]?.caller).toBeUndefined();
    expect(rig.journal[0]?.data.by).toBe('a person');
  });

  it('the pane still busy right after the turn: retries a few times, then keeps it for the next turn end', async () => {
    rig.busy = true;
    await service.change(SELF, 'f1', { fast: true }, 'r1');
    rig.busy = false;
    rig.busyFor = 2;
    await service.turnEnded(SELF);
    expect(rig.slept.length).toBe(2);
    expect(rig.controlled.map(c => c.request)).toEqual([{ action: 'fast', fast: true }]);

    rig.busy = true;
    await service.change(SELF, 'f1', { fast: false }, 'r2');
    rig.slept.length = 0;
    await service.turnEnded(SELF);
    expect(rig.slept.length).toBe(4);
    expect(rig.controlled.length).toBe(1);
    rig.busy = false;
    await service.turnEnded(SELF);
    expect(rig.controlled.map(c => c.request)).toEqual([
      { action: 'fast', fast: true },
      { action: 'fast', fast: false },
    ]);
  });

  it('a change that is refused at the turn end is journalled and warned, never retried', async () => {
    rig.busy = true;
    await service.change(SELF, 'f1', { model: 'haiku' }, 'r1');
    rig.busy = false;
    rig.refuse.set('model', new RuntimeControlError('failed', 'the picker did not take it'));
    await service.turnEnded(SELF);
    expect(rig.journal).toEqual([
      {
        ferret: SELF,
        event: 'control.settings_failed',
        data: { queued: true, change: { model: 'haiku' }, by: 'f1', reason: 'the picker did not take it' },
      },
    ]);
    expect(rig.warned.length).toBe(1);
    await service.turnEnded(SELF);
    expect(rig.controlled).toEqual([]);
  });

  it('unsupported is refused at once with the harness words, and exits non-zero (it throws)', async () => {
    rig.refuse.set('fast', new RuntimeControlError('unsupported', 'this model has no fast mode'));
    await expect(service.change(SELF, 'f1', { fast: true }, 'r1')).rejects.toMatchObject({
      failure: 'unsupported',
      message: 'this model has no fast mode',
    });
  });

  it('unsupported is refused even when the pane is busy (it is never queued)', async () => {
    rig.busy = true;
    rig.refuse.set('fast', new RuntimeControlError('unsupported', 'this model has no fast mode'));
    // The refusal comes from the control itself first (it answers before it looks at the pane in this fake).
    await expect(service.change(SELF, 'f1', { fast: true }, 'r1')).rejects.toMatchObject({ failure: 'unsupported' });
    await service.turnEnded(SELF);
    expect(rig.controlled).toEqual([]);
  });

  it('another ferret outside the lineage is refused by the runtime control, and nothing is queued', async () => {
    rig.refuse.set('model', new RuntimeControlError('refused', 'forbidden'));
    await expect(service.change(STRANGER, 'f1', { model: 'haiku' }, 'r1')).rejects.toMatchObject({
      failure: 'refused',
    });
    rig.refuse.clear();
    await service.turnEnded(SELF);
    expect(rig.controlled).toEqual([]);
  });

  it('an unknown ferret is not found', async () => {
    await expect(service.change(SELF, 'nobody', { model: 'haiku' })).rejects.toMatchObject({ failure: 'not_found' });
  });

  it('a lead changing its helper applies as the lead', async () => {
    await service.change(SELF, 'f3', { effort: 'low' }, 'r1');
    expect(rig.controlled[0]).toMatchObject({ caller: SELF, target: HELPER });
  });

  it('a busy answer half way queues only what was not applied', async () => {
    rig.busyFor = 0;
    // model applies; fast then finds the pane busy (the model switch left it working).
    const ports = rig.ports();
    let calls = 0;
    const control = ports.control;
    service = new FerretSettingsService({
      ...ports,
      control: async (...args) => {
        calls += 1;
        if (calls === 2) throw new RuntimeControlError('busy', 'busy');
        await control(...args);
      },
    });
    const receipt = await service.change(SELF, 'f1', { model: 'haiku', fast: true }, 'r1');
    expect(receipt.outcome).toBe('queued');
    expect(receipt.change).toEqual({ fast: true });
    await service.turnEnded(SELF);
    expect(rig.controlled.map(c => c.request)).toEqual([
      { action: 'model', model: 'haiku' },
      { action: 'fast', fast: true },
    ]);
  });

  it('a ferret state change drives it: idle applies the queue, stopped drops it, anything else is nothing', async () => {
    rig.busy = true;
    await service.change(SELF, 'f1', { model: 'haiku' }, 'r1');
    rig.busy = false;
    await service.observed({ ferret: SELF, state: 'working' });
    expect(rig.controlled).toEqual([]);
    await service.observed({ ferret: SELF, state: 'idle' });
    expect(rig.controlled.length).toBe(1);

    rig.busy = true;
    await service.change(SELF, 'f1', { model: 'sonnet' }, 'r2');
    rig.busy = false;
    await service.observed({ ferret: SELF, state: 'stopped' });
    await service.observed({ ferret: SELF, state: 'idle' });
    expect(rig.controlled.length).toBe(1);
  });

  it('a ferret that stops loses its queue', async () => {
    rig.busy = true;
    await service.change(SELF, 'f1', { model: 'haiku' }, 'r1');
    rig.busy = false;
    service.dropped(SELF);
    await service.turnEnded(SELF);
    expect(rig.controlled).toEqual([]);
  });

  it('a refusal that is not a runtime-control refusal goes on as it came', async () => {
    const ports = rig.ports();
    service = new FerretSettingsService({
      ...ports,
      control: async () => {
        throw new Error('disk gone');
      },
    });
    await expect(service.change(SELF, 'f1', { fast: true }, 'r1')).rejects.toThrow('disk gone');
  });
});
