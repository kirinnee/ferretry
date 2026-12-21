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
  /** Failures only at APPLY time (the pane or the picker fails; the dry-run check had passed). */
  applyRefuse = new Map<string, RuntimeControlError>();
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
  /** The harness takes a model and its effort in one drive (Codex); false = one at a time (Claude). */
  combine = true;
  /** The pane shows Claude's "Switch model?" confirmation after a model switch. */
  confirmOpen = false;
  /** Runs while a `check` is awaited / while a busy answer is being given (a turn ending at the worst moment). */
  onCheck: (() => Promise<void>) | undefined;
  onBusy: (() => Promise<void>) | undefined;
  readonly held: Array<{ ferret: FerretId; caller: FerretId | undefined; what: { fast: true } }> = [];
  /** Events whose history write is rejected (a disk that will not take the row). */
  journalRejects = new Set<string>();
  /** The rows the settings flow wrote, without the per-request audit row. */
  rows(): Rig['journal'] {
    return this.journal.filter(row => row.event !== 'control.settings_requested');
  }

  ports(): FerretSettingsPorts {
    return {
      resolve: async reference => (['f1', 'f2', 'f3'].includes(reference) ? (reference as FerretId) : undefined),
      control: async (caller, target, request, requestId) => {
        const refused = this.refuse.get(request.action) ?? this.applyRefuse.get(request.action);
        if (refused !== undefined) throw refused;
        if (this.busy || this.busyFor > 0) {
          if (this.busyFor > 0) this.busyFor -= 1;
          await this.onBusy?.();
          throw new RuntimeControlError(
            'busy',
            'a runtime control is available only while the harness is waiting at an idle prompt',
          );
        }
        this.controlled.push({ caller, target, request, requestId });
      },
      check: async (_caller, _target, request) => {
        await this.onCheck?.();
        const refused = this.refuse.get(request.action);
        if (refused !== undefined) throw refused;
        this.checked.push(request);
      },
      journal: async (ferret, event, data) => {
        if (this.journalRejects.has(event)) throw new Error('the history is not writable');
        this.journal.push({ ferret, event, data });
      },
      // The runtime effect ledger holds an id from the moment a control is typed, finished or not: the stand-in is the same lookup.
      used: async (_caller, target, requestId) =>
        this.controlled.some(c => c.target === target && c.requestId === requestId),
      combinesEffort: async () => this.combine,
      modelConfirmOpen: async () => this.confirmOpen,
      hold: async (ferret, caller, what) => {
        this.held.push({ ferret, caller, what });
      },
      clientName: 'fy',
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
    await service.change(SELF, 'f1', { fast: false });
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
    expect(rig.rows()).toEqual([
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
    await service.change(undefined, 'f1', { model: 'sonnet' }, 'r2');
    await service.change(undefined, 'f1', { fast: true }, 'r3');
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
    expect(rig.rows()[0]?.data.by).toBe('a person');
  });

  it('the pane still busy right after the turn: retries a few times, then keeps it for the next turn end', async () => {
    rig.busy = true;
    await service.change(undefined, 'f1', { fast: true }, 'r1');
    rig.busy = false;
    rig.busyFor = 2;
    await service.turnEnded(SELF);
    expect(rig.slept.length).toBe(2);
    expect(rig.controlled.map(c => c.request)).toEqual([{ action: 'fast', fast: true }]);

    rig.busy = true;
    await service.change(undefined, 'f1', { fast: false }, 'r2');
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
    expect(rig.rows()).toEqual([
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
    await expect(service.change(undefined, 'f1', { fast: true }, 'r1')).rejects.toMatchObject({
      failure: 'unsupported',
      message: 'this model has no fast mode',
    });
  });

  it('unsupported is refused even when the pane is busy (it is never queued)', async () => {
    rig.busy = true;
    rig.refuse.set('fast', new RuntimeControlError('unsupported', 'this model has no fast mode'));
    // The refusal comes from the control itself first (it answers before it looks at the pane in this fake).
    await expect(service.change(undefined, 'f1', { fast: true }, 'r1')).rejects.toMatchObject({
      failure: 'unsupported',
    });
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
    rig.combine = false;
    // model applies; the effort then finds the pane busy (the model switch left it working).
    const ports = rig.ports();
    let calls = 0;
    const control = ports.control;
    service = new FerretSettingsService({
      ...ports,
      control: async (...args) => {
        calls += 1;
        // The effort finds the pane busy, and so does the second look right after it is put back.
        if (calls === 2 || calls === 3) throw new RuntimeControlError('busy', 'busy');
        await control(...args);
      },
    });
    const receipt = await service.change(SELF, 'f1', { model: 'haiku', effort: 'low' }, 'r1');
    expect(receipt.outcome).toBe('queued');
    expect(receipt.change).toEqual({ effort: 'low' });
    await service.turnEnded(SELF);
    expect(rig.controlled.map(c => c.request)).toEqual([
      { action: 'model', model: 'haiku' },
      { action: 'effort', effort: 'low' },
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
    await service.dropped(SELF);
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
    await expect(service.change(SELF, 'f1', { fast: false }, 'r1')).rejects.toThrow('disk gone');
  });
});

describe('FerretSettingsService: review round 1', () => {
  let rig: Rig;
  let service: FerretSettingsService;
  beforeEach(() => {
    rig = new Rig();
    service = new FerretSettingsService(rig.ports());
  });

  describe('the queue never loses its drain edge', () => {
    it('a turn that ends while the change is being checked still applies it', async () => {
      rig.busy = true;
      rig.onCheck = async () => {
        rig.busy = false;
        await service.observed({ ferret: SELF, state: 'idle' });
      };
      const receipt = await service.change(SELF, 'f1', { model: 'haiku' }, 'r1');
      expect(rig.controlled.map(c => c.request)).toEqual([{ action: 'model', model: 'haiku' }]);
      expect(receipt.outcome).toBe('applied');
    });

    it('a turn that ends while the pane is answering busy is looked at again, not stranded', async () => {
      rig.busy = true;
      let edge: Promise<void> = Promise.resolve();
      rig.onBusy = async () => {
        rig.busy = false;
        rig.onBusy = undefined;
        // The edge fires while the first apply holds the queue: it finds nothing, so the apply must look once more.
        // Its own drain waits for the first one (one drain per ferret), so it is not awaited from inside it.
        edge = service.observed({ ferret: SELF, state: 'idle' });
        await new Promise<void>(resolve => setTimeout(resolve, 5));
      };
      const receipt = await service.change(SELF, 'f1', { model: 'haiku' }, 'r1');
      await edge;
      expect(rig.controlled.map(c => c.request)).toEqual([{ action: 'model', model: 'haiku' }]);
      expect(receipt.outcome).toBe('applied');
      // And it was applied once: a later edge finds nothing.
      await service.observed({ ferret: SELF, state: 'idle' });
      expect(rig.controlled.length).toBe(1);
    });
  });

  describe('each control keeps the caller that asked for it', () => {
    it('applies, and journals, every control as its own caller', async () => {
      rig.busy = true;
      await service.change(SELF, 'f1', { model: 'haiku' }, 'r1');
      await service.change(undefined, 'f1', { effort: 'high' }, 'r2');
      rig.busy = false;
      await service.turnEnded(SELF);
      expect(rig.controlled.map(c => [c.caller, c.request.action])).toEqual([
        [SELF, 'model'],
        [undefined, 'effort'],
      ]);
      expect(rig.rows().map(row => [row.event, row.data.by])).toEqual([
        ['control.settings_applied', 'f1'],
        ['control.settings_applied', 'a person'],
      ]);
    });

    it('a later ask of the same kind takes the later caller, and only for that control', async () => {
      rig.busy = true;
      await service.change(SELF, 'f1', { model: 'haiku' }, 'r1');
      await service.change(SELF, 'f1', { effort: 'low' }, 'r2');
      await service.change(undefined, 'f1', { model: 'sonnet' }, 'r3');
      rig.busy = false;
      await service.turnEnded(SELF);
      expect(rig.controlled.map(c => [c.caller, c.request.action])).toEqual([
        [undefined, 'model'],
        [SELF, 'effort'],
      ]);
    });

    it('a control whose caller lost its reach fails as that caller, and ends the run', async () => {
      rig.busy = true;
      await service.change(SELF, 'f1', { model: 'haiku' }, 'r1');
      await service.change(undefined, 'f1', { effort: 'high' }, 'r2');
      rig.busy = false;
      rig.refuse.set('model', new RuntimeControlError('refused', 'forbidden'));
      await service.turnEnded(SELF);
      // The model failed as the ferret that asked for it; the effort behind it is dropped, as the person that asked for it.
      expect(rig.rows().map(row => [row.event, row.data.by])).toEqual([
        ['control.settings_failed', 'f1'],
        ['control.settings_failed', 'a person'],
      ]);
      expect(rig.controlled).toEqual([]);
    });
  });

  describe('spend: fast mode on is the owner’s', () => {
    it('a ferret turning fast mode ON is held for the owner, and nothing is typed', async () => {
      const receipt = await service.change(SELF, 'f1', { fast: true }, 'r1');
      expect(receipt.outcome).toBe('held');
      expect(receipt.change).toEqual({});
      expect(receipt.held).toEqual({ fast: true });
      expect(receipt.summary).toContain('the owner');
      expect(receipt.summary).toContain('fy ferret fast on --ferret f1');
      expect(rig.controlled).toEqual([]);
      expect(rig.held).toEqual([{ ferret: SELF, caller: SELF, what: { fast: true } }]);
      await service.turnEnded(SELF);
      expect(rig.controlled).toEqual([]);
    });

    it('it is held even when the pane is busy, and never queued', async () => {
      rig.busy = true;
      const receipt = await service.change(SELF, 'f1', { fast: true }, 'r1');
      expect(receipt.outcome).toBe('held');
      rig.busy = false;
      await service.turnEnded(SELF);
      expect(rig.controlled).toEqual([]);
    });

    it('a fast mode the harness cannot express is refused in its words before it is held', async () => {
      rig.refuse.set('fast', new RuntimeControlError('unsupported', 'this model has no fast mode'));
      await expect(service.change(SELF, 'f1', { fast: true }, 'r1')).rejects.toMatchObject({ failure: 'unsupported' });
      expect(rig.held).toEqual([]);
    });

    it('fast mode OFF is applied directly, and so is anything a person asks', async () => {
      expect((await service.change(SELF, 'f1', { fast: false }, 'r1')).outcome).toBe('applied');
      expect((await service.change(undefined, 'f1', { fast: true }, 'r2')).outcome).toBe('applied');
      expect(rig.controlled.map(c => c.request)).toEqual([
        { action: 'fast', fast: false },
        { action: 'fast', fast: true },
      ]);
      expect(rig.held).toEqual([]);
    });

    it('the rest of a change goes ahead and the receipt says what was held', async () => {
      const receipt = await service.change(SELF, 'f1', { effort: 'low', fast: true }, 'r1');
      expect(receipt.outcome).toBe('applied');
      expect(receipt.change).toEqual({ effort: 'low' });
      expect(receipt.held).toEqual({ fast: true });
      expect(receipt.summary).toContain('Applied to f1: effort low.');
      expect(receipt.summary).toContain('fast mode was not turned on');
      expect(rig.controlled.map(c => c.request)).toEqual([{ action: 'effort', effort: 'low' }]);
    });

    it('a notice to the owner that could not be raised is warned, and the change stays held', async () => {
      const ports = rig.ports();
      service = new FerretSettingsService({
        ...ports,
        hold: async () => {
          throw new Error('asks is down');
        },
      });
      const receipt = await service.change(SELF, 'f1', { fast: true }, 'r1');
      expect(receipt.outcome).toBe('held');
      expect(rig.warned.length).toBe(1);
      expect(rig.controlled).toEqual([]);
    });
  });

  describe('a model and fast mode in one request', () => {
    it('are refused up front with a sentence, and nothing is checked, typed or queued', async () => {
      for (const fast of [true, false]) {
        await expect(service.change(SELF, 'f1', { model: 'haiku', fast }, 'r1')).rejects.toMatchObject({
          failure: 'invalid',
          message: expect.stringContaining('change the model first, then fast mode'),
        });
      }
      expect(rig.checked).toEqual([]);
      expect(rig.controlled).toEqual([]);
      expect(rig.held).toEqual([]);
    });
  });

  describe('Claude takes the model and the effort one at a time', () => {
    beforeEach(() => {
      rig.combine = false;
    });

    it('sends the model first and the effort second, as two controls', async () => {
      const receipt = await service.change(SELF, 'f1', { model: 'haiku', effort: 'low' }, 'r1');
      expect(receipt.change).toEqual({ model: 'haiku', effort: 'low' });
      expect(rig.controlled.map(c => [c.request, c.requestId])).toEqual([
        [{ action: 'model', model: 'haiku' }, 'r1:0'],
        [{ action: 'effort', effort: 'low' }, 'r1:1'],
      ]);
    });

    it('queued, the pair is applied in that order at the turn end', async () => {
      rig.busy = true;
      const receipt = await service.change(SELF, 'f1', { model: 'haiku', effort: 'low' }, 'r1');
      expect(receipt.summary).toBe('Queued for f1: model haiku, effort low. It applies after this turn.');
      rig.busy = false;
      await service.turnEnded(SELF);
      expect(rig.controlled.map(c => c.request.action)).toEqual(['model', 'effort']);
    });

    it('asks the harness about the model only: the effort is read against the model it is then switched to', async () => {
      rig.busy = true;
      await service.change(SELF, 'f1', { model: 'haiku', effort: 'low' }, 'r1');
      expect(rig.checked).toEqual([{ action: 'model', model: 'haiku' }]);
      rig.checked.length = 0;
      await service.change(SELF, 'f1', { effort: 'high' }, 'r2');
      // A model is already waiting, so this effort is not read against the model in force: the waiting model stands in, which
      // still asks whether this caller may touch the ferret.
      expect(rig.checked).toEqual([{ action: 'model', model: 'haiku' }]);
    });

    it('an effort alone is asked of the model in force', async () => {
      rig.busy = true;
      await service.change(SELF, 'f1', { effort: 'high' }, 'r1');
      expect(rig.checked).toEqual([{ action: 'effort', effort: 'high' }]);
    });
  });

  describe('Claude’s “Switch model?” confirmation, which PR 4014’s handler answers', () => {
    it('a model switch left waiting at it fails with a clear sentence, and the effort is not typed into the dialog', async () => {
      rig.combine = false;
      rig.confirmOpen = true;
      await expect(service.change(SELF, 'f1', { model: 'haiku', effort: 'low' }, 'r1')).rejects.toMatchObject({
        failure: 'failed',
        message: expect.stringContaining('Switch model?'),
      });
      expect(rig.controlled.map(c => c.request.action)).toEqual(['model']);
    });

    it('queued, it is journalled and warned at the turn end with the same sentence', async () => {
      rig.busy = true;
      await service.change(SELF, 'f1', { model: 'haiku' }, 'r1');
      rig.busy = false;
      rig.confirmOpen = true;
      await service.turnEnded(SELF);
      expect(rig.rows().map(row => row.event)).toEqual(['control.settings_failed']);
      expect(String(rig.rows()[0]?.data.reason)).toContain('Switch model?');
      expect(rig.warned.length).toBe(1);
    });
  });

  describe('every request leaves a row in the target ferret’s own history', () => {
    it('names the caller, the outcome and the change (the tool’s audit row has no target of its own)', async () => {
      await service.change(SELF, 'f3', { effort: 'low' }, 'r1');
      expect(rig.journal).toEqual([
        {
          ferret: HELPER,
          event: 'control.settings_requested',
          data: { by: 'f1', outcome: 'applied', change: { effort: 'low' } },
        },
      ]);
    });

    it('a history that cannot be written is warned about and never fails the change', async () => {
      const ports = rig.ports();
      service = new FerretSettingsService({
        ...ports,
        journal: async () => {
          throw new Error('the journal is not writable');
        },
      });
      const receipt = await service.change(SELF, 'f1', { effort: 'low' }, 'r1');
      expect(receipt.outcome).toBe('applied');
      expect(rig.warned).toEqual(['a ferret settings request could not be journalled']);
    });

    it('a held ask is recorded as held', async () => {
      await service.change(undefined, 'f1', { fast: true }, 'r1');
      await service.change(SELF, 'f1', { fast: true }, 'r2');
      expect(rig.journal.map(row => [row.event, row.data.outcome])).toEqual([
        ['control.settings_requested', 'applied'],
        ['control.settings_requested', 'held'],
      ]);
    });
  });
});

describe('FerretSettingsService: review round 2', () => {
  let rig: Rig;
  let service: FerretSettingsService;
  beforeEach(() => {
    rig = new Rig();
    service = new FerretSettingsService(rig.ports());
  });

  describe('Claude: the model is always attempted before the effort', () => {
    beforeEach(() => {
      rig.combine = false;
    });

    it('an effort already pending, then a model-and-effort change: model first, then the NEW effort', async () => {
      rig.busy = true;
      await service.change(SELF, 'f1', { effort: 'high' }, 'r1');
      await service.change(SELF, 'f1', { model: 'haiku', effort: 'low' }, 'r2');
      rig.busy = false;
      await service.turnEnded(SELF);
      expect(rig.controlled.map(c => c.request)).toEqual([
        { action: 'model', model: 'haiku' },
        { action: 'effort', effort: 'low' },
      ]);
    });

    it('a model that then fails is attempted FIRST: the effort is never applied to the old model', async () => {
      rig.busy = true;
      await service.change(SELF, 'f1', { effort: 'high' }, 'r1');
      await service.change(SELF, 'f1', { model: 'haiku' }, 'r2');
      rig.busy = false;
      rig.refuse.set('model', new RuntimeControlError('failed', 'the picker did not take it'));
      await service.turnEnded(SELF);
      expect(rig.controlled).toEqual([]);
      expect(rig.rows().map(row => [row.event, row.data.change])).toEqual([
        ['control.settings_failed', { model: 'haiku', effort: 'high' }],
      ]);
    });
  });

  describe('Codex: a model that carries its effort is not overridden by an older pending effort', () => {
    it('applies the one picker drive with the newer effort, and nothing after it', async () => {
      rig.busy = true;
      await service.change(SELF, 'f1', { effort: 'high' }, 'r1');
      await service.change(SELF, 'f1', { model: 'haiku', effort: 'low' }, 'r2');
      rig.busy = false;
      await service.turnEnded(SELF);
      expect(rig.controlled.map(c => c.request)).toEqual([{ action: 'model', model: 'haiku', effort: 'low' }]);
    });
  });

  describe('a receipt is what actually happened to THAT request', () => {
    it('an older queued control that fails drops a new request behind it: the new request fails, never "applied"', async () => {
      rig.busy = true;
      await service.change(SELF, 'f1', { model: 'haiku' }, 'r1');
      rig.busy = false;
      rig.applyRefuse.set('model', new RuntimeControlError('failed', 'the picker did not take it'));
      await expect(service.change(undefined, 'f1', { fast: false }, 'r2')).rejects.toMatchObject({
        failure: 'failed',
        message: expect.stringContaining('the picker did not take it'),
      });
      expect(rig.controlled).toEqual([]);
      // The older ask's failure is its own caller's, in the history: the new request is not journalled as applied.
      expect(rig.rows().map(row => [row.event, row.data.by])).toEqual([['control.settings_failed', 'f1']]);
    });

    it('says so in words that name the earlier failure, so the caller knows what to fix', async () => {
      rig.busy = true;
      await service.change(SELF, 'f1', { model: 'haiku' }, 'r1');
      rig.busy = false;
      rig.applyRefuse.set('model', new RuntimeControlError('failed', 'the picker did not take it'));
      const failure = await service.change(undefined, 'f1', { effort: 'low' }, 'r2').catch((error: unknown) => error);
      expect(String((failure as Error).message)).toContain('earlier');
    });

    it('a request that is only partly applied before a busy pane reports exactly what is left', async () => {
      const ports = rig.ports();
      let calls = 0;
      service = new FerretSettingsService({
        ...ports,
        control: async (...args) => {
          calls += 1;
          // r1's model applies; r2's fast switch then finds the pane busy, and so does the second look.
          if (calls === 2 || calls === 3) throw new RuntimeControlError('busy', 'busy');
          await ports.control(...args);
        },
      });
      rig.busy = true;
      await service.change(SELF, 'f1', { model: 'haiku' }, 'r1');
      rig.busy = false;
      calls = 0;
      const receipt = await service.change(undefined, 'f1', { fast: false }, 'r2');
      expect(receipt.outcome).toBe('queued');
      expect(receipt.change).toEqual({ fast: false });
      expect(rig.controlled.map(c => c.request.action)).toEqual(['model']);
    });
  });

  describe('busy work goes back before the history is touched', () => {
    it('a history write that is rejected loses nothing: the rest still applies', async () => {
      rig.combine = false;
      const ports = rig.ports();
      let calls = 0;
      service = new FerretSettingsService({
        ...ports,
        control: async (...args) => {
          calls += 1;
          // The model applies; the effort behind it finds the pane busy once.
          if (calls === 2) throw new RuntimeControlError('busy', 'busy');
          await ports.control(...args);
        },
      });
      rig.busy = true;
      await service.change(SELF, 'f1', { model: 'haiku', effort: 'low' }, 'r1');
      rig.busy = false;
      calls = 0;
      rig.journalRejects.add('control.settings_applied');
      await service.turnEnded(SELF);
      expect(rig.controlled.map(c => c.request.action)).toEqual(['model', 'effort']);
      expect(rig.warned.some(message => message.includes('journal'))).toBe(true);
    });

    it('a failure row that cannot be written is warned about, and the queue is still emptied', async () => {
      rig.busy = true;
      await service.change(SELF, 'f1', { model: 'haiku' }, 'r1');
      rig.busy = false;
      rig.refuse.set('model', new RuntimeControlError('failed', 'the picker did not take it'));
      rig.journalRejects.add('control.settings_failed');
      await service.turnEnded(SELF);
      rig.refuse.clear();
      await service.turnEnded(SELF);
      expect(rig.controlled).toEqual([]);
      expect(rig.warned.some(message => message.includes('journal'))).toBe(true);
    });

    it('an applied change whose history row is rejected is still reported applied to the one who asked', async () => {
      rig.journalRejects.add('control.settings_applied');
      const receipt = await service.change(SELF, 'f1', { effort: 'low' }, 'r1');
      expect(receipt.outcome).toBe('applied');
    });
  });
});

/** What a call came to, or `hung` when it is still waiting: no settings call may ever wait forever. */
const settles = <T>(call: Promise<T>): Promise<PromiseSettledResult<T>> =>
  Promise.race([
    call.then(
      (value): PromiseSettledResult<T> => ({ status: 'fulfilled', value }),
      (reason: unknown): PromiseSettledResult<T> => ({ status: 'rejected', reason }),
    ),
    new Promise<PromiseSettledResult<T>>(resolve =>
      setTimeout(() => resolve({ status: 'rejected', reason: new Error('hung: the call never settled') }), 300),
    ),
  ]);

const messageOf = (result: PromiseSettledResult<unknown>): string =>
  result.status === 'rejected' ? String((result.reason as Error).message) : '';

describe('FerretSettingsService: review round 3 (every call settles)', () => {
  let rig: Rig;
  let service: FerretSettingsService;
  beforeEach(() => {
    rig = new Rig();
    rig.combine = false;
    service = new FerretSettingsService(rig.ports());
  });

  /**
   * The first model control finds the pane busy, and while it does a second caller asks for an effort behind it. The second
   * call's drain waits for the first (one drain per ferret), so it is started here and settled by `secondCall`.
   */
  let second: Promise<unknown> = Promise.resolve();
  const secondCallerDuringBusy = (): void => {
    rig.busyFor = 1;
    rig.onBusy = async () => {
      rig.onBusy = undefined;
      rig.busy = true;
      second = settles(service.change(undefined, 'f1', { effort: 'high' }, 'rB'));
      await new Promise<void>(resolve => setTimeout(resolve, 5));
    };
  };

  it('a control folded away while its call still waits is settled: the rest of the request is reported, with the reason', async () => {
    secondCallerDuringBusy();
    const first = await settles(service.change(SELF, 'f1', { model: 'haiku', effort: 'low' }, 'rA'));
    expect(first.status).toBe('fulfilled');
    if (first.status !== 'fulfilled') return;
    expect(first.value.outcome).toBe('queued');
    expect(first.value.change).toEqual({ model: 'haiku' });
    expect(first.value.summary).toContain('replaced by a later request');
    expect(first.value.summary).toContain('effort high');
    await second;
  });

  it('a request whose every control was folded away fails, saying what replaced it', async () => {
    secondCallerDuringBusy();
    const first = await settles(service.change(SELF, 'f1', { effort: 'low' }, 'rA'));
    expect(first.status).toBe('rejected');
    expect(messageOf(first)).toContain('replaced by a later request');
    expect(messageOf(first)).not.toContain('hung');
    await second;
  });

  it('a ferret that stops while a control of a waiting call is queued fails that call: the ferret stopped', async () => {
    const ports = rig.ports();
    let calls = 0;
    let stopped = false;
    service = new FerretSettingsService({
      ...ports,
      control: async (...args) => {
        calls += 1;
        // rx applies; the next control finds the pane busy and goes back into the queue.
        if (calls === 2) throw new RuntimeControlError('busy', 'busy');
        await ports.control(...args);
      },
      journal: async (ferret, event, data) => {
        // The ferret stops while rx's history row is being written: what is queued goes with it.
        if (event === 'control.settings_applied' && !stopped) {
          stopped = true;
          service.dropped(ferret);
        }
        await ports.journal(ferret, event, data);
      },
    });
    rig.busy = true;
    await service.change(SELF, 'f1', { effort: 'low' }, 'rx');
    rig.busy = false;
    calls = 0;
    const second = await settles(service.change(SELF, 'f1', { fast: false }, 'ra'));
    expect(second.status).toBe('rejected');
    expect(messageOf(second)).toContain('ferret stopped');
  });

  it('a second call with the id of one still being driven is refused at once, and the original is applied once', async () => {
    const ports = rig.ports();
    let release: () => void = () => undefined;
    const gate = new Promise<void>(resolve => {
      release = resolve;
    });
    let calls = 0;
    service = new FerretSettingsService({
      ...ports,
      control: async (...args) => {
        calls += 1;
        await gate;
        await ports.control(...args);
      },
    });
    const first = service.change(SELF, 'f1', { effort: 'low' }, 'r1');
    await until(() => calls > 0);
    const retry = await settles(service.change(SELF, 'f1', { effort: 'low' }, 'r1'));
    expect(retry.status).toBe('rejected');
    expect(messageOf(retry)).toBe('request id r1 is still in progress; use a new id');
    release();
    const original = await settles(first);
    expect(original.status === 'fulfilled' && original.value.outcome).toBe('applied');
    expect(calls).toBe(1);
  });

  it('two calls with one id in the same tick: one runs, the other is refused', async () => {
    const results = await Promise.all([
      settles(service.change(SELF, 'f1', { effort: 'low' }, 'r1')),
      settles(service.change(SELF, 'f1', { effort: 'low' }, 'r1')),
    ]);
    expect(results.map(result => result.status)).toEqual(['fulfilled', 'rejected']);
    expect(rig.controlled).toHaveLength(1);
  });

  it('every path settles: applied, queued, a failed predecessor, a reused finished id', async () => {
    const applied = await settles(service.change(SELF, 'f1', { effort: 'low' }, 'p1'));
    expect(applied.status).toBe('fulfilled');

    rig.busy = true;
    const queued = await settles(service.change(SELF, 'f1', { model: 'haiku' }, 'p2'));
    expect(queued.status === 'fulfilled' && queued.value.outcome).toBe('queued');
    rig.busy = false;
    rig.applyRefuse.set('model', new RuntimeControlError('failed', 'the picker did not take it'));
    const behind = await settles(service.change(undefined, 'f1', { fast: false }, 'p3'));
    expect(behind.status).toBe('rejected');
    expect(messageOf(behind)).not.toContain('hung');
    rig.applyRefuse.clear();

    // A finished id is single-use: the second ask is refused at once.
    const again = await settles(service.change(SELF, 'f1', { effort: 'high' }, 'p4'));
    const reused = await settles(service.change(SELF, 'f1', { effort: 'low' }, 'p4'));
    expect([again.status, reused.status]).toEqual(['fulfilled', 'rejected']);
  });
});

/** Lets the service run until `done` is true (its awaits are microtasks and ports, never timers). */
const until = async (done: () => boolean): Promise<void> => {
  for (let turn = 0; turn < 200 && !done(); turn += 1) await new Promise<void>(resolve => setTimeout(resolve, 0));
};

describe('FerretSettingsService: review round 4 (who hears, who records)', () => {
  let rig: Rig;
  let service: FerretSettingsService;
  beforeEach(() => {
    rig = new Rig();
    rig.combine = false;
    service = new FerretSettingsService(rig.ports());
  });

  it('two ferrets with one request id never hear each other’s outcome', async () => {
    const ports = rig.ports();
    let started = false;
    service = new FerretSettingsService({
      ...ports,
      control: async (caller, target, request, requestId) => {
        // f1's pane is busy for good; f3's takes the change — and it does so while f1's caller is still waiting.
        if (target === SELF) {
          if (!started) {
            started = true;
            await service.change(HELPER, 'f3', { effort: 'low' }, 'same');
          }
          throw new RuntimeControlError('busy', 'busy');
        }
        await ports.control(caller, target, request, requestId);
      },
    });
    const own = await settles(service.change(SELF, 'f1', { effort: 'low' }, 'same'));
    expect(own.status).toBe('fulfilled');
    if (own.status !== 'fulfilled') return;
    expect(own.value.ferret).toBe(SELF);
    expect(own.value.outcome).toBe('queued');
  });

  it('a control a fold discards after its queued receipt went out leaves the reason in the ferret’s history', async () => {
    rig.busy = true;
    const first = await service.change(SELF, 'f1', { effort: 'low' }, 'rA');
    expect(first.outcome).toBe('queued');
    await service.change(undefined, 'f1', { effort: 'high' }, 'rB');
    const rows = rig.rows().filter(row => row.event.startsWith('control.settings_') && row.data.queued === true);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.ferret).toBe(SELF);
    expect(rows[0]?.data.by).toBe('f1');
    expect(rows[0]?.data.change).toEqual({ effort: 'low' });
    expect(String(rows[0]?.data.reason)).toContain('replaced by a later request');
  });

  it('a control a stop discards after its queued receipt went out leaves the reason in the ferret’s history', async () => {
    rig.busy = true;
    const first = await service.change(SELF, 'f1', { effort: 'low' }, 'rA');
    expect(first.outcome).toBe('queued');
    await service.dropped(SELF);
    const rows = rig.rows().filter(row => row.event.startsWith('control.settings_') && row.data.queued === true);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.data.change).toEqual({ effort: 'low' });
    expect(String(rows[0]?.data.reason)).toContain('ferret stopped');
  });
});

describe('FerretSettingsService: review round 5 (a live id is refused)', () => {
  let rig: Rig;
  let service: FerretSettingsService;
  beforeEach(() => {
    rig = new Rig();
    rig.combine = false;
    service = new FerretSettingsService(rig.ports());
  });

  it('a request id reused while its drive runs is refused at once, and the original is untouched', async () => {
    const ports = rig.ports();
    let release: () => void = () => undefined;
    const gate = new Promise<void>(resolve => {
      release = resolve;
    });
    let drives = 0;
    service = new FerretSettingsService({
      ...ports,
      control: async (...args) => {
        drives += 1;
        await gate;
        await ports.control(...args);
      },
    });
    const first = service.change(SELF, 'f1', { effort: 'low' }, 'r1');
    await until(() => drives > 0);
    const other = await settles(service.change(SELF, 'f1', { effort: 'high' }, 'r1'));
    expect(other.status).toBe('rejected');
    expect(messageOf(other)).toBe('request id r1 is still in progress; use a new id');
    release();
    const original = await settles(first);
    expect(original.status).toBe('fulfilled');
    if (original.status === 'fulfilled') {
      expect(original.value.outcome).toBe('applied');
      expect(original.value.change).toEqual({ effort: 'low' });
    }
    expect(drives).toBe(1);
    expect(rig.controlled.map(c => c.request)).toEqual([{ action: 'effort', effort: 'low' }]);
  });

  it('a request id reused while its control is queued is refused, and the queue keeps the first', async () => {
    rig.busy = true;
    const first = await service.change(SELF, 'f1', { effort: 'low' }, 'r1');
    expect(first.outcome).toBe('queued');
    const other = await settles(service.change(SELF, 'f1', { effort: 'high' }, 'r1'));
    expect(other.status).toBe('rejected');
    expect(messageOf(other)).toBe('request id r1 is still in progress; use a new id');
    rig.busy = false;
    await service.turnEnded(SELF);
    expect(rig.controlled.map(c => c.request)).toEqual([{ action: 'effort', effort: 'low' }]);
  });

  it('the same id from another ferret is its own request', async () => {
    rig.busy = true;
    await service.change(SELF, 'f1', { effort: 'low' }, 'r1');
    const other = await settles(service.change(HELPER, 'f3', { effort: 'low' }, 'r1'));
    expect(other.status).toBe('fulfilled');
  });
});

describe('FerretSettingsService: review round 6 (a split request keeps its id live)', () => {
  let rig: Rig;
  let service: FerretSettingsService;
  beforeEach(() => {
    rig = new Rig();
    rig.combine = false;
    service = new FerretSettingsService(rig.ports());
  });

  /** The pane takes the first control and is busy for every one after it, until `open` is called. */
  function splitRig(): { open: () => void } {
    const ports = rig.ports();
    let open = false;
    let taken = 0;
    service = new FerretSettingsService({
      ...ports,
      control: async (...args) => {
        taken += 1;
        if (taken > 1 && !open) throw new RuntimeControlError('busy', 'busy');
        await ports.control(...args);
      },
    });
    return {
      open: () => {
        open = true;
      },
    };
  }

  it('a split request whose model applied and effort is queued refuses a same-id ask that changes only the model', async () => {
    const pane = splitRig();
    const first = await service.change(SELF, 'f1', { model: 'haiku', effort: 'low' }, 'r1');
    expect(first.outcome).toBe('queued');
    expect(rig.controlled.map(c => [c.request, c.requestId])).toEqual([[{ action: 'model', model: 'haiku' }, 'r1:0']]);
    const other = await settles(service.change(SELF, 'f1', { model: 'opus', effort: 'low' }, 'r1'));
    expect(other.status).toBe('rejected');
    expect(messageOf(other)).toBe('request id r1 is still in progress; use a new id');
    // The refusal touched nothing: the queued effort is still there and the other model was never typed.
    pane.open();
    await service.turnEnded(SELF);
    expect(rig.controlled.map(c => [c.request, c.requestId])).toEqual([
      [{ action: 'model', model: 'haiku' }, 'r1:0'],
      [{ action: 'effort', effort: 'low' }, 'r1:1'],
    ]);
  });

  it('a finished id is spent for good: it cannot name a new change', async () => {
    const pane = splitRig();
    await service.change(SELF, 'f1', { model: 'haiku', effort: 'low' }, 'r1');
    pane.open();
    await service.turnEnded(SELF);
    const again = await settles(service.change(SELF, 'f1', { model: 'opus' }, 'r1'));
    expect(again.status).toBe('rejected');
  });
});

describe('FerretSettingsService: review round 7 (a live request id is refused, never joined)', () => {
  const IN_PROGRESS = (id: string): string => `request id ${id} is still in progress; use a new id`;
  let rig: Rig;
  let service: FerretSettingsService;
  beforeEach(() => {
    rig = new Rig();
    rig.combine = false;
    service = new FerretSettingsService(rig.ports());
  });

  it('an identical split retry is refused, and a newer queued model change is left alone', async () => {
    const ports = rig.ports();
    let open = false;
    let taken = 0;
    service = new FerretSettingsService({
      ...ports,
      control: async (...args) => {
        taken += 1;
        if (taken > 1 && !open) throw new RuntimeControlError('busy', 'busy');
        await ports.control(...args);
      },
    });
    const first = await service.change(SELF, 'f1', { model: 'haiku', effort: 'low' }, 'r1');
    expect(first.outcome).toBe('queued');
    // A newer ask queues a model change of its own behind the part of r1 that is still waiting.
    const newer = await service.change(undefined, 'f1', { model: 'opus' }, 'r2');
    expect(newer.outcome).toBe('queued');
    const retry = await settles(service.change(SELF, 'f1', { model: 'haiku', effort: 'low' }, 'r1'));
    expect(retry.status).toBe('rejected');
    expect(messageOf(retry)).toBe(IN_PROGRESS('r1'));
    open = true;
    await service.turnEnded(SELF);
    const typed = rig.controlled.map(c => [c.request, c.requestId]);
    expect(typed).toContainEqual([{ action: 'model', model: 'opus' }, 'r2:0']);
    // The settled model control of r1 was never typed a second time, so it never replaced the newer model.
    expect(typed.filter(([request]) => (request as { action: string }).action === 'model')).toEqual([
      [{ action: 'model', model: 'haiku' }, 'r1:0'],
      [{ action: 'model', model: 'opus' }, 'r2:0'],
    ]);
  });

  it('a fast-only ask under a live id is refused before it is held: no owner notice, no receipt', async () => {
    rig.busy = true;
    expect((await service.change(SELF, 'f1', { effort: 'low' }, 'r1')).outcome).toBe('queued');
    const other = await settles(service.change(SELF, 'f1', { fast: true }, 'r1'));
    expect(other.status).toBe('rejected');
    expect(messageOf(other)).toBe(IN_PROGRESS('r1'));
    expect(rig.held).toEqual([]);
    expect(rig.journal.filter(row => row.event === 'control.settings_requested')).toHaveLength(1);
    rig.busy = false;
    await service.turnEnded(SELF);
    expect(rig.controlled.map(c => c.request)).toEqual([{ action: 'effort', effort: 'low' }]);
  });
});

describe('FerretSettingsService: review round 8 (one drain at a time; an id is single-use)', () => {
  const USED = (id: string): string => `request id ${id} was already used; use a new id`;
  let rig: Rig;
  let service: FerretSettingsService;
  beforeEach(() => {
    rig = new Rig();
    rig.combine = false;
    service = new FerretSettingsService(rig.ports());
  });

  const modelsTyped = (): unknown[] =>
    rig.controlled.filter(c => c.request.action === 'model').map(c => (c.request as { model: string }).model);

  it('model A busy while model B is asked: the final model is B, A is never typed after it', async () => {
    rig.busyFor = 1;
    let second: Promise<PromiseSettledResult<unknown>> | undefined;
    rig.onBusy = async () => {
      rig.onBusy = undefined;
      // A second caller asks for B while the pane is answering busy to A; its drain must not run beside A's.
      second = settles(service.change(undefined, 'f1', { model: 'B' }, 'b1'));
      await new Promise<void>(resolve => setTimeout(resolve, 5));
    };
    const first = await settles(service.change(SELF, 'f1', { model: 'A' }, 'a1'));
    const other = await second;
    expect(modelsTyped().at(-1)).toBe('B');
    expect(modelsTyped()).not.toContain('A');
    expect(other?.status).toBe('fulfilled');
    expect(first.status).toBe('rejected');
    expect(messageOf(first)).toContain('replaced by a later request');
  });

  it('a model that fails fails the effort behind it in a second drain too, and the effort is never typed', async () => {
    const ports = rig.ports();
    let release: () => void = () => undefined;
    const gate = new Promise<void>(resolve => {
      release = resolve;
    });
    let driving = false;
    service = new FerretSettingsService({
      ...ports,
      control: async (caller, target, request, requestId) => {
        if (request.action === 'model') {
          driving = true;
          await gate;
        }
        await ports.control(caller, target, request, requestId);
      },
    });
    rig.applyRefuse.set('model', new RuntimeControlError('failed', 'the picker did not take it'));
    const model = settles(service.change(SELF, 'f1', { model: 'haiku' }, 'm1'));
    await until(() => driving);
    // The model is in flight (off the queue); an effort is asked now and gets a drain of its own.
    const effort = settles(service.change(undefined, 'f1', { effort: 'high' }, 'e1'));
    await new Promise<void>(resolve => setTimeout(resolve, 5));
    release();
    const [failedModel, failedEffort] = await Promise.all([model, effort]);
    expect(failedModel.status).toBe('rejected');
    expect(failedEffort.status).toBe('rejected');
    expect(messageOf(failedEffort)).toContain('an earlier change queued for this ferret failed');
    expect(rig.controlled).toEqual([]);
  });

  it('a finished id reused with the same payload is refused, and never answers with the old effect', async () => {
    expect((await service.change(SELF, 'f1', { effort: 'low' }, 'r1')).outcome).toBe('applied');
    const again = await settles(service.change(SELF, 'f1', { effort: 'low' }, 'r1'));
    expect(again.status).toBe('rejected');
    expect(messageOf(again)).toBe(USED('r1'));
    expect(rig.controlled).toHaveLength(1);
  });

  it('a finished id reused with a different payload is refused the same way, before a hold or a receipt row', async () => {
    await service.change(SELF, 'f1', { effort: 'low' }, 'r1');
    const other = await settles(service.change(SELF, 'f1', { effort: 'high', fast: true }, 'r1'));
    expect(other.status).toBe('rejected');
    expect(messageOf(other)).toBe(USED('r1'));
    expect(rig.held).toEqual([]);
    expect(rig.journal.filter(row => row.event === 'control.settings_requested')).toHaveLength(1);
    expect(rig.controlled).toHaveLength(1);
  });

  it('a drain that throws does not wedge the line: the next change still runs', async () => {
    const ports = rig.ports();
    let broken = true;
    service = new FerretSettingsService({
      ...ports,
      warn: (...args) => {
        if (broken) throw new Error('the log is gone');
        ports.warn(...args);
      },
    });
    rig.applyRefuse.set('effort', new RuntimeControlError('failed', 'the picker did not take it'));
    const first = await settles(service.change(SELF, 'f1', { effort: 'low' }, 'w1'));
    expect(first.status).toBe('rejected');
    rig.applyRefuse.clear();
    broken = false;
    const next = await settles(service.change(SELF, 'f1', { effort: 'high' }, 'w2'));
    expect(next.status).toBe('fulfilled');
  });

  it('the same id on another ferret is its own request', async () => {
    await service.change(SELF, 'f1', { effort: 'low' }, 'r1');
    const other = await settles(service.change(HELPER, 'f3', { effort: 'low' }, 'r1'));
    expect(other.status).toBe('fulfilled');
  });
});

describe('FerretSettingsService: review round 9 (one request at a time; the id is the request’s)', () => {
  const USED = (id: string): string => `request id ${id} was already used; use a new id`;
  const WAITING = 'a settings change is already waiting for this ferret; try again when it is applied';
  let rig: Rig;
  let service: FerretSettingsService;
  beforeEach(() => {
    rig = new Rig();
    service = new FerretSettingsService(rig.ports());
  });

  it('a fast-on-only request with a spent id is refused: no owner notice, no history row', async () => {
    await service.change(SELF, 'f1', { model: 'haiku' }, 'r1');
    const spent = await settles(service.change(SELF, 'f1', { fast: true }, 'r1'));
    expect(spent.status).toBe('rejected');
    expect(messageOf(spent)).toBe(USED('r1'));
    expect(rig.held).toEqual([]);
    expect(rig.journal.filter(row => row.event === 'control.settings_requested')).toHaveLength(1);
  });

  it('a second request while one waits is refused at once, and the first applies whole at the turn end', async () => {
    rig.busy = true;
    const first = await service.change(SELF, 'f1', { model: 'haiku', effort: 'low' }, 'r1');
    expect(first.outcome).toBe('queued');
    const second = await settles(service.change(SELF, 'f1', { model: 'sonnet' }, 'r2'));
    expect(second.status).toBe('rejected');
    expect(messageOf(second)).toBe(WAITING);
    expect(rig.checked).toEqual([{ action: 'model', model: 'haiku', effort: 'low' }]);
    rig.busy = false;
    await service.turnEnded(SELF);
    expect(rig.controlled.map(c => [c.request, c.requestId])).toEqual([
      [{ action: 'model', model: 'haiku', effort: 'low' }, 'r1:0'],
    ]);
  });

  it('a request asked while another is being applied is refused too, and the one applying finishes whole', async () => {
    rig.combine = false;
    let second: Promise<PromiseSettledResult<unknown>> | undefined;
    rig.onBusy = async () => {
      rig.onBusy = undefined;
      second = settles(service.change(undefined, 'f1', { effort: 'high' }, 'r2'));
      await new Promise<void>(resolve => setTimeout(resolve, 5));
    };
    rig.busyFor = 1;
    const first = await settles(service.change(SELF, 'f1', { model: 'haiku', effort: 'low' }, 'r1'));
    expect(first.status).toBe('fulfilled');
    expect(messageOf((await second) ?? { status: 'fulfilled', value: undefined })).toBe(WAITING);
    expect(rig.controlled.map(c => c.request)).toEqual([
      { action: 'model', model: 'haiku' },
      { action: 'effort', effort: 'low' },
    ]);
  });

  it('a split request whose model fails fails its effort too, with the model’s reason, and types neither', async () => {
    rig.combine = false;
    rig.busy = true;
    await service.change(SELF, 'f1', { model: 'haiku', effort: 'low' }, 'r1');
    rig.busy = false;
    rig.applyRefuse.set('model', new RuntimeControlError('failed', 'the picker did not take it'));
    await service.turnEnded(SELF);
    expect(rig.controlled).toEqual([]);
    expect(rig.rows()).toEqual([
      {
        ferret: SELF,
        event: 'control.settings_failed',
        data: {
          queued: true,
          change: { model: 'haiku', effort: 'low' },
          by: 'f1',
          reason: 'the picker did not take it',
        },
      },
    ]);
    // The request is over: the ferret takes a new one.
    rig.applyRefuse.clear();
    expect((await service.change(SELF, 'f1', { effort: 'high' }, 'r2')).outcome).toBe('applied');
  });
});
