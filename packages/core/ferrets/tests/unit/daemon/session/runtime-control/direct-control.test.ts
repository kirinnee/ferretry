import { describe, expect, it } from 'bun:test';
import should from 'should';
import { ApiError } from '@ferretry/kernel/contract';
import {
  type DirectSwitchOutcome,
  type FerretHarness,
  type FerretId,
  type HarnessDirectSwitch,
  type RuntimeControlRequest,
  type RuntimeModelCatalog,
  RuntimeControlError,
} from '../../../../../contract/index.ts';
import {
  FerretRuntimeControl,
  type FerretRuntimeControlDeps,
} from '../../../../../daemon/lib/session/runtime-control/ferret-control.ts';
import type { DirectChange } from '../../../../../daemon/lib/session/runtime-control/direct.ts';
import { FakeSessionEffectLedger, NOW, RecordingSerial } from './support.ts';
import { sessionView } from '../../../../support/daemon/session-view.ts';

/**
 * The direct runtime control: the model and thinking level of a running ferret that has no pane (an ACP agent, here a made-up
 * one named `agentx`), and the restart that stands in for it where it cannot be done live. Every row is the control as a caller
 * reaches it, through `FerretRuntimeControl`, with a harness that records what it was told.
 */

const FERRET = 's1' as FerretId;
const STRANGER = 'stranger' as FerretId;

const SERVED: RuntimeModelCatalog = {
  harness: 'agentx',
  source: 'wrapper-inventory',
  choices: [
    {
      value: 'alpha',
      label: 'Alpha',
      isDefault: true,
      reasoningEfforts: [{ value: 'low' }, { value: 'high' }],
    },
    { value: 'beta', label: 'Beta', reasoningEfforts: [{ value: 'low' }] },
    { value: 'gamma', label: 'Gamma', reasoningEfforts: [] },
  ],
};

const viewOf = (status = 'running', config: Record<string, unknown> = {}, state: Record<string, unknown> = {}) =>
  sessionView('s1', { harness: 'agentx', agent: 'agentx-run', model: 'alpha', ...config }, { status, ...state });

interface World {
  readonly control: FerretRuntimeControl;
  readonly told: unknown[];
  readonly recorded: DirectChange[];
  readonly restarted: { readonly change: DirectChange; readonly requestId: string; readonly caller: unknown }[];
  readonly journal: { readonly event: string; readonly data: Readonly<Record<string, unknown>> }[];
  readonly effects: FakeSessionEffectLedger;
  idle: 'idle' | 'busy' | 'gone';
  answer: DirectSwitchOutcome;
  running: { model: string; effort?: string };
  status: string;
  restartRefuses: string | undefined;
  /** What the agent itself reports it runs (it follows every change the agent took). */
  agentModel: string | undefined;
  /** A model an old observation still names, as a transcript reader would leave it. */
  observed: string | undefined;
  /** What the relaunched agent reports when it is not the model it was started with (it kept its own). */
  agentAfterRestart: string | undefined;
  /** What breaks or what the ledger says, for the rows that read the edges of the control. */
  servedFails: boolean;
  viewMode: 'ok' | 'throws' | 'missing';
  ledgerBreaks: { inspect?: true; begin?: true; settle?: true };
  ledgerSays: { inspect?: 'conflict' | 'unsettled' | 'settled'; begin?: 'conflict' | 'unsettled' | 'settled' };
}

function world(options: { readonly harness?: 'none' | 'present'; readonly served?: RuntimeModelCatalog } = {}): World {
  const state: World = {
    told: [],
    recorded: [],
    restarted: [],
    journal: [],
    effects: new FakeSessionEffectLedger(),
    idle: 'idle',
    answer: { kind: 'set', confirmed: { model: 'beta' } },
    running: { model: 'alpha' },
    status: 'running',
    restartRefuses: undefined,
    agentModel: undefined,
    observed: undefined,
    agentAfterRestart: undefined,
    servedFails: false,
    viewMode: 'ok',
    ledgerBreaks: {},
    ledgerSays: {},
    control: undefined as never,
  };
  const harness: HarnessDirectSwitch = {
    idle: async () => state.idle,
    reported: () => (state.agentModel === undefined ? undefined : { model: state.agentModel }),
    apply: async (_ferret, request) => {
      state.told.push(request);
      if (state.answer.kind === 'set' && state.answer.confirmed.model !== undefined)
        state.agentModel = state.answer.confirmed.model;
      return state.answer;
    },
  };
  const deps: FerretRuntimeControlDeps = {
    resolve: async reference => (reference === 's1' ? FERRET : undefined),
    seam: async (ferret, caller) => {
      if (caller !== undefined && caller !== ferret)
        throw new ApiError(403, `a ferret acts only on itself and its helpers, and ${ferret} is neither`, 'forbidden');
      return {} as FerretHarness;
    },
    currentHandleOf: () => 'handle-1',
    // No pane switch: this ferret is on the direct control.
    runtimeSwitchOf: () => undefined,
    directSwitchOf: () => (options.harness === 'none' ? undefined : harness),
    recordChoice: async (_ferret, change) => {
      state.recorded.push(change);
      state.running = {
        model: change.model ?? state.running.model,
        ...(change.effort ? { effort: change.effort } : {}),
      };
    },
    restartOn: async (_ferret, change, requestId, caller) => {
      if (state.restartRefuses !== undefined) throw new Error(state.restartRefuses);
      state.restarted.push({ change, requestId, caller });
      state.running = {
        model: change.model ?? state.running.model,
        ...(change.effort ? { effort: change.effort } : {}),
      };
      // The relaunched agent is a new process: it reports what it was started with.
      state.agentModel = state.agentAfterRestart ?? state.running.model;
    },
    view: async () => {
      if (state.viewMode === 'throws') throw new Error('the documents could not be read');
      if (state.viewMode === 'missing') return undefined;
      return viewOf(
        state.status,
        {
          model: state.running.model,
          ...(state.running.effort === undefined ? {} : { launchReasoningEffort: state.running.effort }),
        },
        state.observed === undefined ? {} : { observedModel: state.observed },
      );
    },
    journal: async (_id, event, data) => {
      state.journal.push({ event, data });
    },
    quarantine: async () => undefined,
    effects: () => ({
      inspect: async (key, fingerprint) => {
        if (state.ledgerBreaks.inspect) throw new Error('the ledger could not be read');
        return state.ledgerSays.inspect ?? (await state.effects.inspect(key, fingerprint));
      },
      begin: async (key, fingerprint) => {
        if (state.ledgerBreaks.begin) throw new Error('the ledger could not be written');
        return state.ledgerSays.begin ?? (await state.effects.begin(key, fingerprint));
      },
      settle: async (key, fingerprint) => {
        if (state.ledgerBreaks.settle) throw new Error('the ledger could not settle');
        await state.effects.settle(key, fingerprint);
      },
    }),
    stopHeld: async () => undefined,
    serial: new RecordingSerial(),
    served: async () => {
      if (state.servedFails) throw new Error('the runtime could not be asked');
      return options.served ?? SERVED;
    },
    clock: { now: () => NOW },
    sleeper: { sleep: async () => undefined },
    clientName: 'fy',
  };
  (state as { control: FerretRuntimeControl }).control = new FerretRuntimeControl(deps);
  return state;
}

const model = (value: string, effort?: string): RuntimeControlRequest => ({
  action: 'model',
  model: value,
  ...(effort === undefined ? {} : { effort }),
});

async function refusal(call: Promise<unknown>): Promise<RuntimeControlError> {
  try {
    await call;
  } catch (error) {
    if (error instanceof RuntimeControlError) return error;
    throw error;
  }
  throw new Error('the call was expected to be refused and was not');
}

describe('a live change on an agent with no pane', () => {
  it('tells the agent, records only what the agent confirmed, and answers the ferret as it now is', async () => {
    const w = world();
    const view = await w.control.control(undefined, 's1', model('beta'), 'r1');
    expect(w.told).toEqual([{ model: 'beta' }]);
    expect(w.recorded).toEqual([{ model: 'beta' }]);
    expect(w.restarted).toEqual([]);
    expect(view.config.model).toBe('beta');
    expect(w.journal.map(row => row.event)).toEqual(['control.runtime_model']);
    should(w.journal[0]?.data).containEql({ via: 'live', requestedModel: 'beta', confirmedModel: 'beta' });
  });

  it('waits while a turn runs: busy, the id unspent, and the same id goes through afterwards', async () => {
    const w = world();
    w.idle = 'busy';
    const refused = await refusal(w.control.control(undefined, 's1', model('beta'), 'r1'));
    expect(refused.failure).toBe('busy');
    expect(refused.message).toBe('The agent is in the middle of a turn. Try again when this turn has ended.');
    expect(w.told).toEqual([]);
    expect(await w.control.requestUsed(undefined, 's1', 'r1')).toBe(false);
    w.idle = 'idle';
    await w.control.control(undefined, 's1', model('beta'), 'r1');
    expect(w.told).toEqual([{ model: 'beta' }]);
  });

  it('is one change for one request id: the second press tells the agent nothing', async () => {
    const w = world();
    await w.control.control(undefined, 's1', model('beta'), 'r1');
    const again = await w.control.control(undefined, 's1', model('beta'), 'r1');
    expect(w.told).toHaveLength(1);
    expect(again.config.model).toBe('beta');
  });

  it('refuses a request id already spent on a different change', async () => {
    const w = world();
    await w.control.control(undefined, 's1', model('beta'), 'r1');
    const refused = await refusal(w.control.control(undefined, 's1', model('gamma'), 'r1'));
    expect(refused.failure).toBe('conflict');
  });

  it('takes no change at all when the ferret already runs it', async () => {
    const w = world();
    await w.control.control(undefined, 's1', model('alpha'), 'r1');
    expect(w.told).toEqual([]);
    expect(w.restarted).toEqual([]);
    expect(await w.control.requestUsed(undefined, 's1', 'r1')).toBe(false);
  });

  it('tells a level alone as a level alone, and judges it against the model the ferret runs', async () => {
    const w = world();
    w.answer = { kind: 'set', confirmed: { effort: 'high' } };
    await w.control.control(undefined, 's1', { action: 'effort', effort: 'high' }, 'r1');
    expect(w.told).toEqual([{ effort: 'high' }]);
    expect(w.recorded).toEqual([{ effort: 'high' }]);
    const refused = await refusal(w.control.control(undefined, 's1', { action: 'effort', effort: 'xhigh' }, 'r2'));
    expect(refused.failure).toBe('unsupported');
  });
});

describe('what the ferret may be changed to', () => {
  it('refuses a model its own runtime does not serve, naming the ones it does, before anything is told', async () => {
    const w = world();
    const refused = await refusal(w.control.control(undefined, 's1', model('delta'), 'r1'));
    expect(refused.failure).toBe('unsupported');
    expect(refused.message).toContain('alpha, beta, gamma');
    expect(w.told).toEqual([]);
    expect(await w.control.requestUsed(undefined, 's1', 'r1')).toBe(false);
  });

  it('refuses a level the new model does not take', async () => {
    const w = world();
    const refused = await refusal(w.control.control(undefined, 's1', model('beta', 'high'), 'r1'));
    expect(refused.failure).toBe('unsupported');
    expect(refused.message).toContain('low');
  });

  it('answers catalog_unavailable when its runtime lists no model', async () => {
    const w = world({ served: { ...SERVED, choices: [] } });
    expect((await refusal(w.control.control(undefined, 's1', model('beta'), 'r1'))).failure).toBe(
      'catalog_unavailable',
    );
  });

  it('offers no speed and no compacting', async () => {
    const w = world();
    expect((await refusal(w.control.control(undefined, 's1', { action: 'fast', fast: true }, 'r1'))).failure).toBe(
      'unsupported',
    );
    expect((await refusal(w.control.control(undefined, 's1', { action: 'compact' }, 'r2'))).failure).toBe(
      'unsupported',
    );
  });

  it('serves the list of the ferret’s own runtime to read', async () => {
    const w = world();
    expect((await w.control.models(undefined, 's1')).choices.map(choice => choice.value)).toEqual([
      'alpha',
      'beta',
      'gamma',
    ]);
  });

  it('refuses a ferret that is not running', async () => {
    const w = world();
    w.status = 'stopped';
    expect((await refusal(w.control.control(undefined, 's1', model('beta'), 'r1'))).failure).toBe('refused');
  });
});

describe('a change and straight back', () => {
  it('A to B and back to A tells the agent both times, however old an observation of A is', async () => {
    const w = world();
    w.observed = 'alpha';
    w.agentModel = 'alpha';
    w.answer = { kind: 'set', confirmed: { model: 'beta' } };
    await w.control.control(undefined, 's1', model('beta'), 'r1');
    w.answer = { kind: 'set', confirmed: { model: 'alpha' } };
    await w.control.control(undefined, 's1', model('alpha'), 'r2');
    expect(w.told).toEqual([{ model: 'beta' }, { model: 'alpha' }]);
    expect(w.agentModel).toBe('alpha');
    expect(w.recorded).toEqual([{ model: 'beta' }, { model: 'alpha' }]);
  });

  it('is judged against what the agent reports, not what was recorded', async () => {
    const w = world();
    w.agentModel = 'beta';
    w.answer = { kind: 'set', confirmed: { model: 'alpha' } };
    await w.control.control(undefined, 's1', model('alpha'), 'r1');
    expect(w.told).toEqual([{ model: 'alpha' }]);
  });
});

describe('who may change whose', () => {
  it('lets a ferret change itself, and refuses another ferret before anything is read', async () => {
    const w = world();
    await w.control.control(FERRET, 's1', model('beta'), 'r1');
    expect(w.told).toHaveLength(1);
    let refused: unknown;
    try {
      await w.control.control(STRANGER, 's1', model('gamma'), 'r2');
    } catch (error) {
      refused = error;
    }
    expect(refused).toBeInstanceOf(ApiError);
    expect(w.told).toHaveLength(1);
  });
});

describe('what the agent says it now runs', () => {
  it('records what it reports and says it was not taken when that is another model', async () => {
    const w = world();
    w.answer = { kind: 'set', confirmed: { model: 'alpha' } };
    const refused = await refusal(w.control.control(undefined, 's1', model('beta'), 'r1'));
    expect(refused.failure).toBe('failed');
    expect(refused.message).toBe('The agent kept running alpha; it did not take beta.');
    expect(w.recorded).toEqual([{ model: 'alpha' }]);
  });

  it('claims nothing when the agent confirms nothing: the ferret is restarted with the model', async () => {
    const w = world();
    w.answer = { kind: 'set', confirmed: {} };
    const view = await w.control.control(undefined, 's1', model('beta'), 'r1');
    expect(w.recorded).toEqual([]);
    expect(w.restarted).toEqual([{ change: { model: 'beta' }, requestId: 'r1', caller: undefined }]);
    expect(view.config.model).toBe('beta');
  });
});

describe('when it cannot be done live, the ferret is restarted on its own conversation', () => {
  it('restarts when the agent refuses', async () => {
    const w = world();
    w.answer = { kind: 'restart' };
    await w.control.control(undefined, 's1', model('beta', 'low'), 'r1');
    expect(w.restarted).toEqual([{ change: { model: 'beta', effort: 'low' }, requestId: 'r1', caller: undefined }]);
    expect(w.journal.at(-1)?.data).toMatchObject({ via: 'restart', requestedModel: 'beta' });
  });

  it('restarts when the harness has no direct switch, and when the agent is not running as an agent', async () => {
    const none = world({ harness: 'none' });
    await none.control.control(undefined, 's1', model('beta'), 'r1');
    expect(none.restarted).toHaveLength(1);
    const gone = world();
    gone.idle = 'gone';
    await gone.control.control(undefined, 's1', model('beta'), 'r1');
    expect(gone.restarted).toHaveLength(1);
    expect(gone.told).toEqual([]);
  });

  it('says why in words when the restart is refused, and changes nothing', async () => {
    const w = world();
    w.answer = { kind: 'restart' };
    w.restartRefuses = 'work that would be lost is running';
    const refused = await refusal(w.control.control(undefined, 's1', model('beta'), 'r1'));
    expect(refused.failure).toBe('refused');
    expect(refused.message).toBe('work that would be lost is running');
    expect(w.recorded).toEqual([]);
    // The same id is not read as done: the model was not changed.
    const again = await refusal(w.control.control(undefined, 's1', model('beta'), 'r1'));
    expect(again.failure).toBe('refused');
  });

  it('carries the caller to the restart, so a lead restarting its helper is judged as that caller', async () => {
    const w = world();
    w.answer = { kind: 'restart' };
    await w.control.control(FERRET, 's1', model('beta'), 'r1');
    expect(w.restarted[0]?.caller).toBe(FERRET);
  });
});

describe('a model taken and a level refused', () => {
  it('records the model before the restart, and keeps it when the restart is refused', async () => {
    const w = world();
    w.answer = { kind: 'set', confirmed: { model: 'beta' } };
    w.restartRefuses = 'work that would be lost is running';
    const refused = await refusal(w.control.control(undefined, 's1', model('beta', 'low'), 'r1'));
    expect(refused.failure).toBe('refused');
    expect(w.recorded).toEqual([{ model: 'beta' }]);
    expect(w.running.model).toBe('beta');
  });

  it('restarts for the level and the answer is the ferret as it now is', async () => {
    const w = world();
    w.answer = { kind: 'set', confirmed: { model: 'beta' } };
    await w.control.control(undefined, 's1', model('beta', 'low'), 'r1');
    expect(w.recorded).toEqual([{ model: 'beta' }]);
    expect(w.restarted.map(row => row.change)).toEqual([{ model: 'beta', effort: 'low' }]);
  });
});

describe('what the agent says it runs after a change', () => {
  const kept = 'The agent kept running alpha; it did not take beta.';

  it('after a restart: the model it ran BEFORE means the change was not taken, said, and recorded as it is', async () => {
    const w = world();
    w.answer = { kind: 'restart' };
    w.agentAfterRestart = 'alpha';
    const refused = await refusal(w.control.control(undefined, 's1', model('beta'), 'r1'));
    expect(refused.failure).toBe('failed');
    expect(refused.message).toBe(kept);
    expect(w.recorded).toEqual([{ model: 'alpha' }]);
  });

  it('after a restart: a third word (asked for "auto", it says which it picked) is the change taken: no error, the journal keeps the word', async () => {
    const w = world();
    w.answer = { kind: 'restart' };
    w.agentAfterRestart = 'picked-for-auto';
    const view = await w.control.control(undefined, 's1', model('beta'), 'r1');
    expect(view.config.model).toBe('beta');
    expect(w.recorded).toEqual([]);
    should(w.journal.at(-1)?.data).containEql({
      via: 'restart',
      requestedModel: 'beta',
      confirmedModel: 'picked-for-auto',
    });
  });

  it('live: the model it ran before means the change was not taken, said, and recorded as it is', async () => {
    const w = world();
    w.answer = { kind: 'set', confirmed: { model: 'alpha' } };
    const refused = await refusal(w.control.control(undefined, 's1', model('beta'), 'r1'));
    expect(refused.message).toBe(kept);
    expect(w.recorded).toEqual([{ model: 'alpha' }]);
  });

  it('live: a third word is the change taken: no error, what the person asked for is recorded, the journal keeps the word', async () => {
    const w = world();
    w.answer = { kind: 'set', confirmed: { model: 'picked-for-auto' } };
    const view = await w.control.control(undefined, 's1', model('beta'), 'r1');
    expect(w.recorded).toEqual([{ model: 'beta' }]);
    expect(view.config.model).toBe('beta');
    should(w.journal.at(-1)?.data).containEql({
      via: 'live',
      requestedModel: 'beta',
      confirmedModel: 'picked-for-auto',
    });
  });
});

describe('the edges of the control', () => {
  it('says so when the runtime cannot be asked what it serves', async () => {
    const w = world();
    w.servedFails = true;
    expect((await refusal(w.control.control(undefined, 's1', model('beta'), 'r1'))).failure).toBe(
      'catalog_unavailable',
    );
  });

  it('check: takes what control would take, and refuses what it would refuse, touching nothing', async () => {
    const w = world();
    await w.control.check(undefined, 's1', model('beta'));
    expect((await refusal(w.control.check(undefined, 's1', model('nonesuch')))).failure).toBe('unsupported');
    w.status = 'stopped';
    expect((await refusal(w.control.check(undefined, 's1', model('beta')))).failure).toBe('refused');
    expect(w.told).toEqual([]);
  });

  it('a request that names no model is refused in words', async () => {
    const w = world();
    expect((await refusal(w.control.control(undefined, 's1', { action: 'model' }, 'r1'))).failure).toBe('unsupported');
  });

  it('a level the model does not take is said with the levels it does', async () => {
    const w = world();
    const none = await refusal(w.control.control(undefined, 's1', model('gamma', 'low'), 'r1'));
    expect(none.message).toBe('Gamma takes no thinking level');
    const some = await refusal(w.control.control(undefined, 's1', model('beta', 'high'), 'r2'));
    expect(some.message).toBe('Beta takes these thinking levels: low');
  });

  it('a ferret that stopped before the change was applied is not changed', async () => {
    const w = world();
    const refused = await refusal(
      w.control.control(undefined, 's1', { ...model('beta'), expectedHandle: 'another' }, 'r1'),
    );
    expect(refused.failure).toBe('refused');
    expect(w.told).toEqual([]);
  });

  it('documents that cannot be read, or are not there, are a failure said in words', async () => {
    const w = world();
    w.viewMode = 'throws';
    expect((await refusal(w.control.control(undefined, 's1', model('beta'), 'r1'))).failure).toBe('failed');
    w.viewMode = 'missing';
    const gone = await refusal(w.control.control(undefined, 's1', model('beta'), 'r2'));
    expect(gone.message).toContain('do not satisfy the protocol');
  });

  it('a level the agent kept is said as such', async () => {
    const w = world();
    w.answer = { kind: 'set', confirmed: { model: 'beta', effort: 'low' } };
    const refused = await refusal(w.control.control(undefined, 's1', model('alpha', 'high'), 'r1'));
    expect(refused.message).toBe('The agent kept its thinking level at low; it did not take high.');
  });

  it('a turn that began while the change was on its way: nothing changed, the caller asks again', async () => {
    const w = world();
    w.answer = { kind: 'busy' };
    const refused = await refusal(w.control.control(undefined, 's1', model('beta'), 'r1'));
    expect(refused.message).toBe('a turn began while the change was on its way; nothing was changed. Try again.');
  });

  it('the request ledger: broken, spent on another change, begun and not settled', async () => {
    const w = world();
    w.ledgerBreaks = { begin: true };
    expect((await refusal(w.control.control(undefined, 's1', model('beta'), 'r1'))).failure).toBe('failed');
    w.ledgerBreaks = {};
    w.ledgerSays = { begin: 'conflict' };
    expect((await refusal(w.control.control(undefined, 's1', model('beta'), 'r2'))).failure).toBe('conflict');
    w.ledgerSays = { begin: 'unsettled' };
    expect((await refusal(w.control.control(undefined, 's1', model('beta'), 'r3'))).failure).toBe('unsettled');
    w.ledgerSays = { begin: 'settled' };
    expect((await w.control.control(undefined, 's1', model('beta'), 'r4')).config.model).toBe('alpha');
    expect(w.told).toEqual([]);
  });

  it('a ledger that cannot be settled or read is a failure, in words', async () => {
    const w = world();
    w.ledgerBreaks = { settle: true };
    expect((await refusal(w.control.control(undefined, 's1', model('beta'), 'r1'))).failure).toBe('failed');
    w.ledgerBreaks = { inspect: true };
    expect((await refusal(w.control.control(undefined, 's1', model('beta'), 'r2'))).failure).toBe('failed');
    expect((await refusal(w.control.requestUsed(undefined, 's1', 'r2'))).failure).toBe('failed');
  });

  it('a settled id whose change never reached the ferret is not read as done', async () => {
    const w = world();
    w.ledgerSays = { inspect: 'settled' };
    expect((await refusal(w.control.control(undefined, 's1', model('beta'), 'r1'))).failure).toBe('refused');
    expect(
      (await refusal(w.control.control(undefined, 's1', { action: 'effort', effort: 'high' }, 'r2'))).failure,
    ).toBe('refused');
    w.ledgerSays = { inspect: 'unsettled' };
    expect((await refusal(w.control.control(undefined, 's1', model('beta'), 'r3'))).failure).toBe('unsettled');
  });
});

describe('a harness outside Claude and Codex', () => {
  it('takes a model and its level in one change', async () => {
    const w = world();
    expect(await w.control.takesEffortWithModel(FERRET)).toBe(true);
  });
});
