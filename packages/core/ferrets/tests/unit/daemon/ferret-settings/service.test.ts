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
  /** Runs while the id lookup is awaited, while a control is typed (after the pane took it), and while a history row is written. */
  onUsed: (() => Promise<void>) | undefined;
  onControl: (() => Promise<void>) | undefined;
  onJournal: ((event: string) => Promise<void>) | undefined;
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
        await this.onControl?.();
        this.controlled.push({ caller, target, request, requestId });
      },
      check: async (_caller, _target, request) => {
        await this.onCheck?.();
        const refused = this.refuse.get(request.action);
        if (refused !== undefined) throw refused;
        this.checked.push(request);
      },
      journal: async (ferret, event, data) => {
        await this.onJournal?.(event);
        if (this.journalRejects.has(event)) throw new Error('the history is not writable');
        this.journal.push({ ferret, event, data });
      },
      // The runtime effect ledger holds an id from the moment a control is typed, finished or not: the stand-in is the same lookup.
      used: async (_caller, target, requestId) => {
        await this.onUsed?.();
        return this.controlled.some(c => c.target === target && c.requestId === requestId);
      },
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
        // The edge fires while the first apply holds the request's steps: its drain waits for that one (one drain per
        // ferret) and then reads the request afresh. It is not awaited from inside the first.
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

  describe('a request keeps the caller that asked for it', () => {
    it('a request whose caller lost its reach fails as that caller, and the rest of it is not typed', async () => {
      rig.combine = false;
      rig.busy = true;
      await service.change(SELF, 'f1', { model: 'haiku', effort: 'high' }, 'r1');
      rig.busy = false;
      rig.refuse.set('model', new RuntimeControlError('refused', 'forbidden'));
      await service.turnEnded(SELF);
      expect(rig.rows().map(row => [row.event, row.data.by, row.data.change])).toEqual([
        ['control.settings_failed', 'f1', { model: 'haiku', effort: 'high' }],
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

describe('FerretSettingsService: a request applies whole and in its own order', () => {
  let rig: Rig;
  let service: FerretSettingsService;
  beforeEach(() => {
    rig = new Rig();
    service = new FerretSettingsService(rig.ports());
  });

  describe('Claude: the model is attempted before the effort, and a model that fails fails the effort too', () => {
    beforeEach(() => {
      rig.combine = false;
    });

    it('a split request whose model fails fails its effort too, with the model’s reason, and types neither', async () => {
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
    });

    it('the call that waits hears the model’s own reason, and the effort is never typed', async () => {
      rig.applyRefuse.set('model', new RuntimeControlError('failed', 'the picker did not take it'));
      await expect(service.change(SELF, 'f1', { model: 'haiku', effort: 'low' }, 'r1')).rejects.toMatchObject({
        failure: 'failed',
        message: 'the picker did not take it',
      });
      expect(rig.controlled).toEqual([]);
    });
  });

  describe('a failed or finished request leaves the ferret free for the next one', () => {
    it('a request that failed at the turn end is over: the next one is taken', async () => {
      rig.busy = true;
      await service.change(SELF, 'f1', { model: 'haiku' }, 'r1');
      rig.busy = false;
      rig.applyRefuse.set('model', new RuntimeControlError('failed', 'the picker did not take it'));
      await service.turnEnded(SELF);
      rig.applyRefuse.clear();
      expect((await service.change(SELF, 'f1', { effort: 'high' }, 'r2')).outcome).toBe('applied');
    });

    it('a request refused before anything was written is over too', async () => {
      rig.refuse.set('model', new RuntimeControlError('unsupported', 'no such model'));
      await expect(service.change(SELF, 'f1', { model: 'nope' }, 'r1')).rejects.toThrow('no such model');
      rig.refuse.clear();
      expect((await service.change(SELF, 'f1', { model: 'haiku' }, 'r2')).outcome).toBe('applied');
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

    it('a failure row that cannot be written is warned about, and the request is still over', async () => {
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

/** Lets the service run until `done` is true (its awaits are microtasks and ports, never timers). */
const until = async (done: () => boolean): Promise<void> => {
  for (let turn = 0; turn < 200 && !done(); turn += 1) await new Promise<void>(resolve => setTimeout(resolve, 0));
};

describe('FerretSettingsService: every call settles, and the history says what no call heard', () => {
  let rig: Rig;
  let service: FerretSettingsService;
  beforeEach(() => {
    rig = new Rig();
    rig.combine = false;
    service = new FerretSettingsService(rig.ports());
  });

  it('a ferret that stops while its request is half applied fails the call that waits: the ferret stopped', async () => {
    const ports = rig.ports();
    let calls = 0;
    service = new FerretSettingsService({
      ...ports,
      control: async (...args) => {
        calls += 1;
        // The model applies; the effort finds the pane busy, and the ferret stops while it does.
        if (calls === 2) {
          await service.dropped(SELF);
          throw new RuntimeControlError('busy', 'busy');
        }
        await ports.control(...args);
      },
    });
    const call = await settles(service.change(SELF, 'f1', { model: 'haiku', effort: 'low' }, 'r1'));
    expect(call.status).toBe('rejected');
    expect(messageOf(call)).toContain('ferret stopped');
    await service.turnEnded(SELF);
    expect(rig.controlled.map(c => c.request.action)).toEqual(['model']);
    // What did apply is in the history, and the ferret takes a new request.
    expect(rig.rows().map(row => [row.event, row.data.change])).toEqual([
      ['control.settings_applied', { model: 'haiku' }],
    ]);
    calls = 0;
    expect((await service.change(SELF, 'f1', { effort: 'high' }, 'r2')).outcome).toBe('applied');
  });

  it('every path settles: applied, queued, failed at the turn end, and a reused finished id', async () => {
    const applied = await settles(service.change(SELF, 'f1', { effort: 'low' }, 'p1'));
    expect(applied.status).toBe('fulfilled');

    rig.busy = true;
    const queued = await settles(service.change(SELF, 'f1', { model: 'haiku' }, 'p2'));
    expect(queued.status === 'fulfilled' && queued.value.outcome).toBe('queued');
    rig.busy = false;
    rig.applyRefuse.set('model', new RuntimeControlError('failed', 'the picker did not take it'));
    await service.turnEnded(SELF);
    rig.applyRefuse.clear();

    const again = await settles(service.change(SELF, 'f1', { effort: 'high' }, 'p4'));
    const reused = await settles(service.change(SELF, 'f1', { effort: 'low' }, 'p4'));
    expect([again.status, reused.status]).toEqual(['fulfilled', 'rejected']);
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

  it('a request a stop discards after its queued receipt went out leaves the reason in the ferret’s history', async () => {
    rig.busy = true;
    const first = await service.change(SELF, 'f1', { effort: 'low' }, 'rA');
    expect(first.outcome).toBe('queued');
    await service.dropped(SELF);
    const rows = rig.rows().filter(row => row.event.startsWith('control.settings_') && row.data.queued === true);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.data.change).toEqual({ effort: 'low' });
    expect(String(rows[0]?.data.reason)).toContain('ferret stopped');
  });

  it('a drain that throws does not wedge the line or the ferret: the next change still runs', async () => {
    const ports = rig.ports();
    let broken = false;
    service = new FerretSettingsService({
      ...ports,
      warn: (...args) => {
        if (broken) throw new Error('the log is gone');
        ports.warn(...args);
      },
    });
    rig.busy = true;
    await service.change(SELF, 'f1', { effort: 'low' }, 'w1');
    rig.busy = false;
    // Nobody waits for the request any more, so its failure is warned about — and the log is broken: the drain throws.
    rig.applyRefuse.set('effort', new RuntimeControlError('failed', 'the picker did not take it'));
    broken = true;
    await expect(service.turnEnded(SELF)).rejects.toThrow('the log is gone');
    rig.applyRefuse.clear();
    broken = false;
    const next = await settles(service.change(SELF, 'f1', { effort: 'high' }, 'w2'));
    expect(next.status).toBe('fulfilled');
  });
});

describe('FerretSettingsService: one change at a time', () => {
  const WAITING = 'a settings change is already waiting for this ferret; try again when it is applied';
  let rig: Rig;
  let service: FerretSettingsService;
  beforeEach(() => {
    rig = new Rig();
    service = new FerretSettingsService(rig.ports());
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

  it('the refusal comes whoever asks and whatever the new request is: a person, a fast-on ask, the same id', async () => {
    rig.busy = true;
    await service.change(SELF, 'f1', { effort: 'low' }, 'r1');
    for (const [caller, change, id] of [
      [undefined, { effort: 'high' }, 'r2'],
      [SELF, { fast: true }, 'r3'],
      [SELF, { effort: 'low' }, 'r1'],
    ] as const) {
      const refused = await settles(service.change(caller, 'f1', change, id));
      expect(messageOf(refused)).toBe(WAITING);
    }
    expect(rig.held).toEqual([]);
    expect(rig.journal.filter(row => row.event === 'control.settings_requested')).toHaveLength(1);
    rig.busy = false;
    await service.turnEnded(SELF);
    expect(rig.controlled.map(c => c.request)).toEqual([{ action: 'effort', effort: 'low' }]);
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

  it('a request asked while another is being driven is refused at once, and the original is applied once', async () => {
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
    expect(messageOf(retry)).toBe(WAITING);
    release();
    const original = await settles(first);
    expect(original.status === 'fulfilled' && original.value.outcome).toBe('applied');
    expect(calls).toBe(1);
  });

  it('two calls in the same tick: one runs, the other is refused', async () => {
    const results = await Promise.all([
      settles(service.change(SELF, 'f1', { effort: 'low' }, 'r1')),
      settles(service.change(SELF, 'f1', { effort: 'high' }, 'r2')),
    ]);
    expect(results.map(result => result.status)).toEqual(['fulfilled', 'rejected']);
    expect(messageOf(results[1]!)).toBe(WAITING);
    expect(rig.controlled).toHaveLength(1);
  });

  it('a request half applied and waiting for the pane keeps the ferret until the rest is applied', async () => {
    rig.combine = false;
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
    expect(first.change).toEqual({ effort: 'low' });
    expect(messageOf(await settles(service.change(SELF, 'f1', { model: 'opus' }, 'r2')))).toBe(WAITING);
    open = true;
    await service.turnEnded(SELF);
    expect(rig.controlled.map(c => [c.request, c.requestId])).toEqual([
      [{ action: 'model', model: 'haiku' }, 'r1:0'],
      [{ action: 'effort', effort: 'low' }, 'r1:1'],
    ]);
    expect((await service.change(SELF, 'f1', { model: 'opus' }, 'r2')).outcome).toBe('applied');
  });

  it('another ferret has its own request', async () => {
    rig.busy = true;
    await service.change(SELF, 'f1', { effort: 'low' }, 'r1');
    const other = await settles(service.change(HELPER, 'f3', { effort: 'low' }, 'r1'));
    expect(other.status).toBe('fulfilled');
  });
});

describe('FerretSettingsService: the request id is the request’s, judged once before any side effect', () => {
  const USED = (id: string): string => `request id ${id} was already used; use a new id`;
  let rig: Rig;
  let service: FerretSettingsService;
  beforeEach(() => {
    rig = new Rig();
    rig.combine = false;
    service = new FerretSettingsService(rig.ports());
  });

  it('a fast-on-only request with a spent id is refused: no owner notice, no history row', async () => {
    await service.change(SELF, 'f1', { model: 'haiku' }, 'r1');
    const spent = await settles(service.change(SELF, 'f1', { fast: true }, 'r1'));
    expect(spent.status).toBe('rejected');
    expect(messageOf(spent)).toBe(USED('r1'));
    expect(rig.held).toEqual([]);
    expect(rig.checked.filter(request => request.action === 'fast')).toEqual([]);
    expect(rig.journal.filter(row => row.event === 'control.settings_requested')).toHaveLength(1);
  });

  it('a fast-on ask with a fresh id is still held for the owner', async () => {
    await service.change(SELF, 'f1', { model: 'haiku' }, 'r1');
    const receipt = await service.change(SELF, 'f1', { fast: true }, 'r2');
    expect(receipt.outcome).toBe('held');
    expect(rig.held).toHaveLength(1);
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

  it('a split request that finished at the turn end spends its id for good', async () => {
    rig.busy = true;
    await service.change(SELF, 'f1', { model: 'haiku', effort: 'low' }, 'r1');
    rig.busy = false;
    await service.turnEnded(SELF);
    const again = await settles(service.change(SELF, 'f1', { model: 'opus' }, 'r1'));
    expect(messageOf(again)).toBe(USED('r1'));
  });

  it('the same id on another ferret is its own request', async () => {
    await service.change(SELF, 'f1', { effort: 'low' }, 'r1');
    const other = await settles(service.change(HELPER, 'f3', { effort: 'low' }, 'r1'));
    expect(other.status).toBe('fulfilled');
  });
});

describe('FerretSettingsService: the request has an explicit life, and its slot is released once, when it is done', () => {
  const WAITING = 'a settings change is already waiting for this ferret; try again when it is applied';
  let rig: Rig;
  let service: FerretSettingsService;
  beforeEach(() => {
    rig = new Rig();
    service = new FerretSettingsService(rig.ports());
  });

  /** The idle event arrives at the worst moment of the admission, then the pane answers busy. */
  const idleDuring = (step: 'validation' | 'id'): void => {
    const idle = async (): Promise<void> => {
      rig.onCheck = undefined;
      rig.onUsed = undefined;
      await service.turnEnded(SELF);
    };
    if (step === 'validation') rig.onCheck = idle;
    else rig.onUsed = idle;
  };

  for (const step of ['validation', 'id'] as const) {
    describe(`an idle event while the request is still being admitted (${step})`, () => {
      beforeEach(() => {
        rig.busy = true;
        idleDuring(step);
      });

      it('leaves the slot held: the receipt says queued and a second request is refused', async () => {
        const first = await service.change(SELF, 'f1', { model: 'haiku' }, 'r1');
        expect(first.outcome).toBe('queued');
        expect(messageOf(await settles(service.change(SELF, 'f1', { effort: 'low' }, 'r2')))).toBe(WAITING);
      });

      it('a later idle applies the queued steps', async () => {
        await service.change(SELF, 'f1', { model: 'haiku' }, 'r1');
        rig.busy = false;
        await service.observed({ ferret: SELF, state: 'idle' });
        expect(rig.controlled.map(c => [c.request, c.requestId])).toEqual([
          [{ action: 'model', model: 'haiku' }, 'r1:0'],
        ]);
        expect((await service.change(SELF, 'f1', { effort: 'low' }, 'r2')).outcome).toBe('applied');
      });

      it('a stop instead writes the discard row', async () => {
        await service.change(SELF, 'f1', { model: 'haiku' }, 'r1');
        await service.observed({ ferret: SELF, state: 'stopped' });
        const rows = rig.rows().filter(row => row.event === 'control.settings_discarded');
        expect(rows).toHaveLength(1);
        expect(rows[0]?.data.change).toEqual({ model: 'haiku' });
        expect(rig.controlled).toEqual([]);
      });

      it('a same-id retry meanwhile is refused as waiting, and never reaches the runtime', async () => {
        let retry: Promise<PromiseSettledResult<unknown>> | undefined;
        const idle = step === 'validation' ? rig.onCheck : rig.onUsed;
        const wrapped = async (): Promise<void> => {
          await idle?.();
          retry = settles(service.change(SELF, 'f1', { model: 'haiku' }, 'r1'));
        };
        if (step === 'validation') rig.onCheck = wrapped;
        else rig.onUsed = wrapped;
        const first = await service.change(SELF, 'f1', { model: 'haiku' }, 'r1');
        expect(first.outcome).toBe('queued');
        expect(messageOf((await retry) ?? { status: 'fulfilled', value: undefined })).toBe(WAITING);
        expect(rig.controlled).toEqual([]);
      });
    });
  }

  describe('an idle drain that holds the controls while the caller’s change() returns', () => {
    /** The caller's history row is being written when the pane frees up and the turn-end drain takes the steps. */
    const drainHoldsWhileCallerReturns = async (): Promise<{
      finish: () => Promise<void>;
      first: () => Promise<unknown>;
    }> => {
      rig.busy = true;
      let release: () => void = () => undefined;
      const gate = new Promise<void>(resolve => {
        release = resolve;
      });
      let drain: Promise<void> | undefined;
      rig.onJournal = async event => {
        if (event !== 'control.settings_requested') return;
        rig.onJournal = undefined;
        rig.busy = false;
        rig.onControl = async () => await gate;
        drain = service.turnEnded(SELF);
        await new Promise<void>(resolve => setTimeout(resolve, 5));
      };
      const first = service.change(SELF, 'f1', { model: 'haiku' }, 'r1');
      return {
        first: async () => await first,
        finish: async () => {
          release();
          await drain;
        },
      };
    };

    it('keeps the slot until the drain finishes: a second request and a same-id retry are refused', async () => {
      const held = await drainHoldsWhileCallerReturns();
      expect(((await held.first()) as { outcome: string }).outcome).toBe('queued');
      expect(messageOf(await settles(service.change(SELF, 'f1', { effort: 'low' }, 'r2')))).toBe(WAITING);
      expect(messageOf(await settles(service.change(SELF, 'f1', { model: 'haiku' }, 'r1')))).toBe(WAITING);
      await held.finish();
      expect(rig.controlled.map(c => c.requestId)).toEqual(['r1:0']);
      expect((await service.change(SELF, 'f1', { effort: 'low' }, 'r2')).outcome).toBe('applied');
    });
  });

  it('a stop while the request is being admitted fails it as stopped: nothing is typed or queued, and the slot is free', async () => {
    rig.onCheck = async () => {
      rig.onCheck = undefined;
      await service.observed({ ferret: SELF, state: 'stopped' });
    };
    await expect(service.change(SELF, 'f1', { model: 'haiku' }, 'r1')).rejects.toMatchObject({
      failure: 'failed',
      message: expect.stringContaining('ferret stopped'),
    });
    expect(rig.controlled).toEqual([]);
    expect((await service.change(SELF, 'f1', { effort: 'low' }, 'r2')).outcome).toBe('applied');
  });

  describe('after every terminal outcome the slot is free', () => {
    const nextWorks = async (): Promise<void> => {
      rig.refuse.clear();
      rig.applyRefuse.clear();
      rig.busy = false;
      rig.onCheck = undefined;
      rig.onUsed = undefined;
      expect((await service.change(SELF, 'f1', { effort: 'low' }, 'next')).outcome).toBe('applied');
    };

    it('applied', async () => {
      expect((await service.change(SELF, 'f1', { model: 'haiku' }, 'r1')).outcome).toBe('applied');
      await nextWorks();
    });

    it('applied at the turn end', async () => {
      rig.busy = true;
      await service.change(SELF, 'f1', { model: 'haiku' }, 'r1');
      rig.busy = false;
      await service.turnEnded(SELF);
      await nextWorks();
    });

    it('failed', async () => {
      rig.applyRefuse.set('model', new RuntimeControlError('failed', 'the picker failed'));
      await expect(service.change(SELF, 'f1', { model: 'haiku' }, 'r1')).rejects.toMatchObject({ failure: 'failed' });
      await nextWorks();
    });

    it('failed at the turn end', async () => {
      rig.busy = true;
      await service.change(SELF, 'f1', { model: 'haiku' }, 'r1');
      rig.busy = false;
      rig.applyRefuse.set('model', new RuntimeControlError('failed', 'the picker failed'));
      await service.turnEnded(SELF);
      await nextWorks();
    });

    it('discarded by a stop', async () => {
      rig.busy = true;
      await service.change(SELF, 'f1', { model: 'haiku' }, 'r1');
      await service.dropped(SELF);
      await nextWorks();
    });

    it('held only (fast on, zero controls)', async () => {
      expect((await service.change(SELF, 'f1', { fast: true }, 'r1')).outcome).toBe('held');
      await nextWorks();
    });

    it('refused in admission: a bad bundle, a spent id, a validation refusal, a lookup that throws', async () => {
      await expect(service.change(SELF, 'f1', { model: 'haiku', fast: true }, 'r1')).rejects.toMatchObject({
        failure: 'invalid',
      });
      await nextWorks();
      await expect(service.change(SELF, 'f1', { effort: 'low' }, 'next')).rejects.toMatchObject({ failure: 'invalid' });
      rig.refuse.set('effort', new RuntimeControlError('unsupported', 'no such level'));
      await expect(service.change(SELF, 'f1', { effort: 'max' }, 'r3')).rejects.toMatchObject({
        failure: 'unsupported',
      });
      rig.refuse.clear();
      rig.onUsed = async () => {
        rig.onUsed = undefined;
        throw new Error('the ledger is unreadable');
      };
      await expect(service.change(SELF, 'f1', { effort: 'low' }, 'r4')).rejects.toThrow('the ledger is unreadable');
      expect((await service.change(SELF, 'f1', { effort: 'low' }, 'r5')).outcome).toBe('applied');
    });
  });
});

/**
 * The request's life as a table, one test per row (the same table is in the PR body). A request is in one of four phases:
 * admitting, applying, queued, done. The slot is held in every phase but done, and `#done` is the only code that frees it.
 * "slot held" is observed the way a caller sees it: a probe request (fast mode on: held for the owner, so it types nothing)
 * is refused ALREADY_WAITING while the slot is held and accepted, and itself over at once, when it is free.
 */
describe('FerretSettingsService: the request lifecycle table, one test per row', () => {
  const WAITING = 'a settings change is already waiting for this ferret; try again when it is applied';
  let rig: Rig;
  let service: FerretSettingsService;
  let ids = 0;
  const probes = (): number => {
    ids += 1;
    return ids;
  };
  beforeEach(() => {
    rig = new Rig();
    rig.combine = false;
    service = new FerretSettingsService(rig.ports());
    ids = 0;
  });
  const tick = async (): Promise<void> => await new Promise<void>(resolve => setTimeout(resolve, 5));
  /** True when the ferret's slot is held (the probe was refused); false when it was free (the probe held and finished). */
  const slotHeld = async (): Promise<boolean> =>
    messageOf(await settles(service.change(SELF, 'f1', { fast: true }, `probe-${probes()}`))) === WAITING;
  const gateControl = (): { release: () => void } => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>(resolve => {
      release = resolve;
    });
    rig.onControl = async () => {
      rig.onControl = undefined;
      await gate;
    };
    return { release };
  };
  const failModel = (): void => {
    rig.applyRefuse.set('model', new RuntimeControlError('failed', 'the picker failed'));
  };

  it('row 1 — admitting, admission refused (bad bundle, spent id, validation, a throw) → done: the slot is free', async () => {
    await service.change(SELF, 'f1', { effort: 'low' }, 'spent');
    const refusals: Array<() => Promise<unknown>> = [
      async () => await service.change(SELF, 'f1', { model: 'haiku', fast: true }, 'a1'),
      async () => await service.change(SELF, 'f1', { effort: 'low' }, 'spent'),
      async () => {
        rig.refuse.set('model', new RuntimeControlError('unsupported', 'no such model'));
        return await service.change(SELF, 'f1', { model: 'nope' }, 'a3');
      },
      async () => {
        rig.refuse.clear();
        rig.onUsed = async () => {
          rig.onUsed = undefined;
          throw new Error('the ledger is unreadable');
        };
        return await service.change(SELF, 'f1', { effort: 'low' }, 'a4');
      },
    ];
    for (const refuse of refusals) {
      await expect(refuse()).rejects.toThrow();
      expect(await slotHeld()).toBe(false);
    }
  });

  it('row 2 — admitting, admission ok, zero controls (fast mode on only) → done: the slot is free', async () => {
    expect((await service.change(SELF, 'f1', { fast: true }, 'r1')).outcome).toBe('held');
    expect(await slotHeld()).toBe(false);
  });

  it('row 3 — admitting, admission ok with controls → applying: the slot is held while the step is typed', async () => {
    const gate = gateControl();
    const first = service.change(SELF, 'f1', { effort: 'low' }, 'r1');
    await tick();
    expect(await slotHeld()).toBe(true);
    gate.release();
    expect((await first).outcome).toBe('applied');
  });

  it('row 4 — admitting, idle signal → admitting: ignored, nothing drained, the slot still held', async () => {
    let during: boolean | undefined;
    rig.onCheck = async () => {
      rig.onCheck = undefined;
      await service.turnEnded(SELF);
      during = await slotHeld();
    };
    const receipt = await service.change(SELF, 'f1', { effort: 'low' }, 'r1');
    expect(during).toBe(true);
    expect(receipt.outcome).toBe('applied');
    expect(rig.controlled.map(c => c.requestId)).toEqual(['r1:0']);
  });

  it('row 5 — admitting, stop → done: the slot is free and the caller is told the ferret stopped', async () => {
    let during: boolean | undefined;
    rig.onCheck = async () => {
      rig.onCheck = undefined;
      await service.dropped(SELF);
      during = await slotHeld();
    };
    await expect(service.change(SELF, 'f1', { effort: 'low' }, 'r1')).rejects.toThrow('ferret stopped');
    expect(during).toBe(false);
    expect(rig.controlled).toEqual([]);
  });

  it('row 6 — applying, every step ok → done: the slot is free', async () => {
    expect((await service.change(SELF, 'f1', { model: 'haiku', effort: 'low' }, 'r1')).outcome).toBe('applied');
    expect(await slotHeld()).toBe(false);
  });

  it('row 7 — applying, pane busy → queued: the steps are put back and the slot is held', async () => {
    rig.busy = true;
    expect((await service.change(SELF, 'f1', { effort: 'low' }, 'r1')).outcome).toBe('queued');
    expect(await slotHeld()).toBe(true);
    expect(rig.controlled).toEqual([]);
  });

  it('row 8 — applying, a step failed → done: the rest of the request failed and the slot is free', async () => {
    failModel();
    await expect(service.change(SELF, 'f1', { model: 'haiku', effort: 'low' }, 'r1')).rejects.toThrow(
      'the picker failed',
    );
    expect(rig.controlled).toEqual([]);
    expect(await slotHeld()).toBe(false);
  });

  it('row 9 — applying, idle signal → applying: it waits behind the drain, types nothing twice, the slot stays held', async () => {
    const gate = gateControl();
    const first = service.change(SELF, 'f1', { effort: 'low' }, 'r1');
    await tick();
    const idle = service.turnEnded(SELF);
    await tick();
    expect(await slotHeld()).toBe(true);
    gate.release();
    expect((await first).outcome).toBe('applied');
    await idle;
    expect(rig.controlled.map(c => c.requestId)).toEqual(['r1:0']);
    expect(await slotHeld()).toBe(false);
  });

  it('row 10 — applying, stop → done: the waiting call is told the ferret stopped, the rest is never typed', async () => {
    const gate = gateControl();
    const first = settles(service.change(SELF, 'f1', { model: 'haiku', effort: 'low' }, 'r1'));
    await tick();
    await service.dropped(SELF);
    rig.busy = true;
    gate.release();
    expect(messageOf(await first)).toContain('ferret stopped');
    expect(rig.controlled.map(c => c.requestId)).toEqual(['r1:0']);
    expect(await slotHeld()).toBe(false);
  });

  it('row 11 — applying, the caller returns while a drain holds the steps → applying: the slot stays held until the drain ends', async () => {
    rig.busy = true;
    const gate = gateControl();
    let drain: Promise<void> | undefined;
    rig.onJournal = async event => {
      if (event !== 'control.settings_requested') return;
      rig.onJournal = undefined;
      rig.busy = false;
      drain = service.turnEnded(SELF);
      await tick();
    };
    expect((await service.change(SELF, 'f1', { effort: 'low' }, 'r1')).outcome).toBe('queued');
    expect(await slotHeld()).toBe(true);
    gate.release();
    await drain;
    expect(await slotHeld()).toBe(false);
  });

  it('row 12 — queued, idle signal and the pane takes every step → done: the slot is free', async () => {
    rig.busy = true;
    await service.change(SELF, 'f1', { model: 'haiku', effort: 'low' }, 'r1');
    rig.busy = false;
    await service.turnEnded(SELF);
    expect(rig.controlled.map(c => c.requestId)).toEqual(['r1:0', 'r1:1']);
    expect(await slotHeld()).toBe(false);
  });

  it('row 13 — queued, idle signal and the pane is busy again → queued: the slot is held', async () => {
    rig.busy = true;
    await service.change(SELF, 'f1', { effort: 'low' }, 'r1');
    await service.turnEnded(SELF);
    expect(await slotHeld()).toBe(true);
    expect(rig.controlled).toEqual([]);
  });

  it('row 14 — queued, idle signal and a step fails → done: a failure row is written and the slot is free', async () => {
    rig.busy = true;
    await service.change(SELF, 'f1', { model: 'haiku', effort: 'low' }, 'r1');
    rig.busy = false;
    failModel();
    await service.turnEnded(SELF);
    expect(rig.rows().map(row => row.event)).toEqual(['control.settings_failed']);
    expect(await slotHeld()).toBe(false);
  });

  it('row 15 — queued, stop → done: the discard row is written and the slot is free', async () => {
    rig.busy = true;
    await service.change(SELF, 'f1', { effort: 'low' }, 'r1');
    await service.dropped(SELF);
    expect(rig.rows().map(row => row.event)).toEqual(['control.settings_discarded']);
    expect(await slotHeld()).toBe(false);
  });

  it('row 16 — queued, the caller returns with its queued receipt → queued: the slot is held for the idle that applies it', async () => {
    rig.busy = true;
    expect((await service.change(SELF, 'f1', { effort: 'low' }, 'r1')).outcome).toBe('queued');
    expect(await slotHeld()).toBe(true);
    rig.busy = false;
    await service.observed({ ferret: SELF, state: 'idle' });
    expect(rig.controlled.map(c => c.requestId)).toEqual(['r1:0']);
  });

  it('row 17 — any phase but done, a new request (a person, another id, the same id) → refused, the phase unchanged', async () => {
    const refusedWhile = async (): Promise<string[]> => [
      messageOf(await settles(service.change(undefined, 'f1', { model: 'opus' }, 'other'))),
      messageOf(await settles(service.change(SELF, 'f1', { effort: 'low' }, 'r1'))),
    ];
    let admitting: string[] = [];
    rig.onCheck = async () => {
      rig.onCheck = undefined;
      admitting = await refusedWhile();
    };
    const gate = gateControl();
    const first = service.change(SELF, 'f1', { effort: 'low' }, 'r1');
    await tick();
    const applying = await refusedWhile();
    gate.release();
    expect((await first).outcome).toBe('applied');
    expect(admitting).toEqual([WAITING, WAITING]);
    expect(applying).toEqual([WAITING, WAITING]);
    rig.busy = true;
    await service.change(SELF, 'f1', { effort: 'high' }, 'r2');
    expect(await refusedWhile()).toEqual([WAITING, WAITING]);
  });

  it('row 18 — done, a new request → accepted: a finished request never blocks the next', async () => {
    await service.change(SELF, 'f1', { effort: 'low' }, 'r1');
    expect((await service.change(SELF, 'f1', { effort: 'high' }, 'r2')).outcome).toBe('applied');
  });
});

/**
 * REDESIGN RED TESTS (review round 10). Each of these failed on fc42eaa19d: the request had three owners and was driven by
 * edges, so an edge that fell in the wrong place was lost, and a stop was only noticed by the path that happened to look.
 */
describe('FerretSettingsService: round 10, the holes an edge-triggered queue left', () => {
  /** A clock the test moves: `sleep` resolves only when time is advanced past it. */
  class FakeClock {
    now = 0;
    readonly #timers: Array<{ at: number; wake: () => void }> = [];
    readonly sleep = async (ms: number): Promise<void> =>
      await new Promise<void>(resolve => {
        this.#timers.push({ at: this.now + ms, wake: resolve });
      });

    async advance(ms: number): Promise<void> {
      const target = this.now + ms;
      for (;;) {
        await new Promise(resolve => setImmediate(resolve));
        const due = this.#timers.filter(timer => timer.at <= target).sort((a, b) => a.at - b.at)[0];
        if (due === undefined) break;
        this.#timers.splice(this.#timers.indexOf(due), 1);
        this.now = due.at;
        due.wake();
      }
      this.now = target;
      await new Promise(resolve => setImmediate(resolve));
    }
  }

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

  const heard = async (work: Promise<unknown>): Promise<unknown> =>
    await work.then(
      value => value,
      (error: unknown) => error,
    );

  it('r10 #1: an idle event that fell during admission is not the only chance: a timer applies it with no further events', async () => {
    // Arrange — the ferret is idle already; its idle event fires while the harness check is blocked; then the pane answers
    // busy twice (the prompt is not up yet) and is ok afterwards. No other event ever arrives.
    const rig = new Rig();
    const clock = new FakeClock();
    const service = new FerretSettingsService({ ...rig.ports(), sleep: clock.sleep });
    const gate = latch();
    rig.onCheck = async () => {
      rig.onCheck = undefined;
      void service.observed({ ferret: SELF, state: 'idle' });
      gate.entered();
      await gate.open;
    };
    rig.busyFor = 2;
    const call = service.change(SELF, 'f1', { effort: 'high' }, 'r1');
    await gate.reached;
    gate.release();

    // Act
    const receipt = await call;
    for (let minute = 0; minute < 3; minute += 1) await clock.advance(30_000);

    // Assert
    expect(receipt.outcome).toBe('queued');
    expect(rig.controlled.map(c => c.request)).toEqual([{ action: 'effort', effort: 'high' }]);
    expect(rig.rows().map(row => row.event)).toEqual(['control.settings_applied']);
  });

  it('r10 #2a: a stop that lands during admission ends the request: STOPPED, nothing held, nobody told', async () => {
    // Arrange — a ferret asks for fast on (held for the owner); it stops while the harness check is blocked.
    const rig = new Rig();
    const service = new FerretSettingsService(rig.ports());
    const gate = latch();
    rig.onCheck = async () => {
      gate.entered();
      await gate.open;
    };
    const call = heard(service.change(SELF, 'f1', { fast: true }, 'r1'));
    await gate.reached;
    await service.dropped(SELF);
    gate.release();

    // Act
    const outcome = await call;

    // Assert
    expect(outcome).toBeInstanceOf(RuntimeControlError);
    expect((outcome as Error).message).toContain('stopped');
    expect(rig.held).toEqual([]);
  });

  it('r10 #2b: a stop while step 0 is being typed: step 0 completes, step 1 is never sent, the caller hears STOPPED', async () => {
    // Arrange — Claude takes the model and the effort as two controls; the ferret stops while the first is typed.
    const rig = new Rig();
    rig.combine = false;
    const service = new FerretSettingsService(rig.ports());
    const gate = latch();
    rig.onControl = async () => {
      rig.onControl = undefined;
      gate.entered();
      await gate.open;
    };
    const call = heard(service.change(SELF, 'f1', { model: 'haiku', effort: 'low' }, 'r1'));
    await gate.reached;
    await service.dropped(SELF);
    gate.release();

    // Act
    const outcome = await call;

    // Assert
    expect(rig.controlled.map(c => c.request.action)).toEqual(['model']);
    expect(outcome).toBeInstanceOf(RuntimeControlError);
    expect((outcome as Error).message).toContain('stopped');
  });

  it('r10 #2c: step 0 ok, the ferret stops before step 1: no further control is sent, and nothing says applied', async () => {
    // Arrange — the stop lands in the look at the confirmation dialog that follows the model switch.
    const rig = new Rig();
    rig.combine = false;
    let service: FerretSettingsService;
    service = new FerretSettingsService({
      ...rig.ports(),
      sleep: async () => {
        await service.dropped(SELF);
      },
    });

    // Act
    const outcome = await heard(service.change(SELF, 'f1', { model: 'haiku', effort: 'low' }, 'r1'));

    // Assert
    expect(rig.controlled.map(c => c.request.action)).toEqual(['model']);
    expect(outcome).toBeInstanceOf(RuntimeControlError);
    expect(rig.rows().some(row => row.event === 'control.settings_applied' && row.data.change.effort === 'low')).toBe(
      false,
    );
  });
});
