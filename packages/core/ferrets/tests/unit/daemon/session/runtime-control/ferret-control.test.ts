import { describe, expect, it } from 'bun:test';
import should from 'should';
import { ApiError } from '@ferretry/kernel/contract';
import {
  type FerretHarness,
  type FerretId,
  type HarnessRuntimeSwitch,
  type RuntimeControlRequest,
  type RuntimeModelCatalog,
  type RuntimeSwitchAccount,
  type RuntimeSwitchPane,
  type CodexPickerKeyExpectation,
  type RuntimeSwitchPlan,
  RuntimeControlError,
} from '../../../../../contract/index.ts';
import {
  accountOfServed,
  FerretRuntimeControl,
  type FerretRuntimeControlDeps,
  ferretRuntimePane,
} from '../../../../../daemon/lib/session/runtime-control/ferret-control.ts';
import type { RuntimeQuarantinePatch } from '../../../../../daemon/lib/session/runtime-control/types.ts';
import { CLAUDE_VIEW, CODEX_VIEW, FakeSessionEffectLedger, NOW, RecordingSerial } from './support.ts';

/**
 * The runtime control OVER A FERRET: what Ferrets adds to the ported service. The service's own decisions (the four
 * preconditions, the ledger, the picker, the quarantine order) are proved in `service.test.ts` against the same service;
 * here it is proved that a ferret reaches it through its own harness seam and its harness's own `runtimeSwitch`, that
 * who may switch whose ferret is decided before anything is read, and that a harness that offers none is refused.
 */

const FERRET = 's1' as FerretId;
const STRANGER = 'stranger' as FerretId;

/** What a pane shows: an idle prompt, or visibly mid-turn, or parked on a dialog. */
interface Screen {
  readonly promptReady: boolean;
  readonly activeWork: boolean;
  readonly blocking?: 'permission' | 'dialog';
  readonly visible?: string;
}
const IDLE: Screen = { promptReady: true, activeWork: false };

/** A ferret's harness seam that records what was typed and pressed. */
function seamOf(screen: () => Screen, typed: string[], pressed: string[], outcome: 'handled-local' | 'turn-started') {
  return {
    deliver: async (delivery: { readonly text: string }) => {
      typed.push(delivery.text);
      return { ok: true as const, value: outcome };
    },
    form: {
      capture: async () => ({
        ok: true as const,
        value: { alive: true, dead: false, history: '', visible: 'the pane', ...screen() },
      }),
      key: async (key: string) => {
        pressed.push(key);
        return { ok: true as const, value: undefined };
      },
      pickerKey: async (key: string) => {
        pressed.push(key);
        return { ok: true as const, value: undefined };
      },
      paste: async () => ({ ok: true as const, value: undefined }),
    },
  } as unknown as FerretHarness;
}

/** What a test's harness plans, and which of its catalog members it supplies. */
interface SwitchOptions {
  readonly plan?: RuntimeSwitchPlan;
  readonly quarantine?: boolean;
  readonly noLiveCatalog?: boolean;
  /** `none`: a harness that supplies a live catalog but none of the projections the service asks for. */
  readonly catalogs?: 'full' | 'none';
  readonly keys?: string[];
}

const KEY_ROW: CodexPickerKeyExpectation = { kind: 'quick-models', row: { number: 2, name: 'two' } };

/** A harness's switch that plans what a command-switched harness plans, and records its own use. */
function switchOf(
  calls: { planned: unknown[]; built: number },
  options: SwitchOptions = {},
): (pane: RuntimeSwitchPane) => HarnessRuntimeSwitch {
  return () => {
    calls.built += 1;
    return {
      quirks: {
        planSwitch: request => {
          calls.planned.push(request);
          return options.plan ?? { kind: 'inject', command: '/model', claimsOutcome: false };
        },
        recoverFromFailedDrive: async () =>
          options.quarantine
            ? {
                kind: 'quarantine',
                quarantine: {
                  reason: 'picker cleanup failed',
                  needsHuman: 'resume the ferret',
                  needsHumanKind: 'codex_picker_cleanup',
                  evidence: { driveError: 'the picker rejected a key', cleanupError: 'the picker stayed open' },
                },
              }
            : { kind: 'recovered' },
        report: () => 'a report',
      },
      catalogs:
        options.catalogs === 'none'
          ? {}
          : {
              claudeRuntimeCatalog: account => ({
                harness: 'claude',
                source: 'wrapper-inventory',
                choices: account.models.map(model => ({
                  value: model.id,
                  label: model.displayName ?? model.id,
                  reasoningEfforts: [],
                })),
              }),
              codexRuntimeCatalog: choices => ({ harness: 'codex', source: 'codex-app-server', choices: [...choices] }),
              codexSwitchContext: () => ({ choices: [] }),
              fastModeFacts: () => ({ supported: true, current: false }),
              // A driver that uses the pane transport Ferrets built, the way a harness's real one does.
              pickerDriver: transport => ({
                drive: async () => {
                  await transport.openPicker();
                  await transport.readPane();
                  await transport.sendKey('2', KEY_ROW);
                  options.keys?.push('driven');
                  await transport.sendKey('y', KEY_ROW);
                },
              }),
            },
      ...(options.noLiveCatalog
        ? {}
        : {
            liveCatalog: {
              get: async () => [{ value: 'gpt-6', label: 'GPT 6', reasoningEfforts: [{ value: 'high' }] }],
            },
          }),
    };
  };
}

interface World {
  control: FerretRuntimeControl;
  readonly typed: string[];
  readonly pressed: string[];
  readonly seamCallers: (FerretId | undefined)[];
  readonly journal: { readonly event: string; readonly data: Readonly<Record<string, unknown>> }[];
  readonly quarantines: RuntimeQuarantinePatch[];
  readonly stopped: FerretId[];
  readonly switched: { planned: unknown[]; built: number };
  readonly views: { reads: number };
  screen: Screen;
  handle: string | undefined;
  state: string;
  onInspect?: () => Promise<void>;
  readonly serial: RecordingSerial;
  readonly effects: FakeSessionEffectLedger;
  effectsBegun: number;
}

const world = (
  options: {
    readonly offers?: boolean;
    /** The ferret is archived: its harness is known from its record on disk, and asking its seam would bring it back. */
    readonly archived?: boolean;
    readonly outcome?: 'handled-local' | 'turn-started';
    readonly viewAnswer?: 'present' | 'missing';
    readonly switchOptions?: SwitchOptions;
    readonly journalFails?: boolean;
    /** What the ferret's runtime serves: a catalog, nothing, or a runtime that cannot be read. */
    readonly served?: RuntimeModelCatalog | 'fails';
    readonly claude?: boolean;
    /** Where a changed level is written; none: a host that keeps no such record. */
    readonly recorded?: unknown[];
    /** The write of a pick fails; what is said of it lands here. */
    readonly lost?: unknown[];
  } = {},
): World => {
  const state: World = {
    handle: 'pane-1',
    state: 'idle',
    serial: new RecordingSerial(),
    effects: new FakeSessionEffectLedger(),
    effectsBegun: 0,
    typed: [],
    pressed: [],
    seamCallers: [],
    journal: [],
    quarantines: [],
    stopped: [],
    switched: { planned: [], built: 0 },
    views: { reads: 0 },
    screen: IDLE,
    control: undefined as never,
  };
  const effects = state.effects;
  const begin = effects.begin.bind(effects);
  effects.begin = async (...args) => {
    state.effectsBegun += 1;
    return await begin(...args);
  };
  const inspect = effects.inspect.bind(effects);
  effects.inspect = async (...args) => {
    await state.onInspect?.();
    return await inspect(...args);
  };
  const seam = seamOf(() => state.screen, state.typed, state.pressed, options.outcome ?? 'handled-local');
  const deps: FerretRuntimeControlDeps = {
    resolve: async reference => (reference === 's1' || reference === 'alice' ? FERRET : undefined),
    seam: async (ferret, caller) => {
      state.seamCallers.push(caller);
      // Ferrets' own rule, as `FerretsService.harness` applies it: a ferret reaches itself, and nobody else.
      if (caller !== undefined && caller !== ferret)
        throw new ApiError(403, `a ferret acts only on itself and its helpers, and ${ferret} is neither`, 'forbidden');
      return seam;
    },
    ...(options.archived === true
      ? {
          archived: async (ferret, caller) => {
            if (caller !== undefined && caller !== ferret)
              throw new ApiError(403, `a ferret acts only on itself and its helpers`, 'forbidden');
            return { build: switchOf(state.switched, options.switchOptions) };
          },
        }
      : {}),
    runtimeSwitchOf: () => (options.offers === false ? undefined : switchOf(state.switched, options.switchOptions)),
    view: async () => {
      state.views.reads += 1;
      return options.viewAnswer === 'missing' ? undefined : options.claude === true ? CLAUDE_VIEW() : CODEX_VIEW();
    },
    journal: async (_id, event, data) => {
      if (options.journalFails === true) throw new Error('the journal is not writable');
      state.journal.push({ event, data });
    },
    quarantine: async (_id, patch) => {
      state.quarantines.push(patch);
    },
    effects: () => effects,
    stopHeld: async ferret => {
      state.stopped.push(ferret);
    },
    serial: state.serial,
    currentHandleOf: () => {
      expect(state.serial.depth).toBe(1);
      return state.state === 'stopped' ? undefined : state.handle;
    },
    served: async () => {
      if (options.served === 'fails') throw new Error('the runtime could not be read');
      return options.served;
    },
    clock: { now: () => NOW },
    sleeper: { sleep: async () => undefined },
    clientName: 'fy',
    ...(options.recorded === undefined
      ? {}
      : { recordChoice: async (ferret, change) => void options.recorded?.push([ferret, change]) }),
    ...(options.lost === undefined
      ? {}
      : {
          recordChoice: async () => Promise.reject(new Error('no space left')),
          pickNotKept: (ferret, error) => void options.lost?.push([ferret, (error as Error).message]),
        }),
  };
  state.control = new FerretRuntimeControl(deps);
  return state;
};

/** The refusal a call ended in, whatever its class, so a test names the taxonomy it expects. */
async function refusal(call: Promise<unknown>): Promise<unknown> {
  try {
    await call;
  } catch (error) {
    return error;
  }
  throw new Error('the call was expected to be refused and was not');
}

const MODEL: RuntimeControlRequest = { action: 'model' };

it('records a level it changed in a pane, where a restart reads it, and records nothing for a refused one or another change', async () => {
  const recorded: unknown[] = [];
  const typed = { plan: { kind: 'inject', command: '/effort low', claimsOutcome: true } } as const;
  const w = world({ switchOptions: typed, recorded });
  await w.control.control(undefined, 's1', { action: 'effort', effort: 'low' }, 'r-1');
  expect(w.typed).toEqual(['/effort low']);
  expect(recorded).toEqual([[FERRET, { effort: 'low' }]]);

  const no = world({ switchOptions: { plan: { kind: 'refused', reason: 'no such level' } }, recorded });
  await refusal(no.control.control(undefined, 's1', { action: 'effort', effort: 'max' }, 'r-1'));
  const fast = world({
    switchOptions: { plan: { kind: 'inject', command: '/fast on', claimsOutcome: true } },
    recorded,
  });
  await fast.control.control(undefined, 's1', { action: 'fast', fast: true }, 'r-1');
  expect(recorded).toHaveLength(1);
  // A host that keeps no such record changes the level all the same.
  const plain = world({ switchOptions: typed });
  await plain.control.control(undefined, 's1', { action: 'effort', effort: 'low' }, 'r-1');
  expect(plain.typed).toEqual(['/effort low']);
});

it('records a model it changed in a pane, with its level when one was picked with it, and nothing for an open picker', async () => {
  const recorded: unknown[] = [];
  const typed = { plan: { kind: 'inject', command: '/model sonnet', claimsOutcome: true } } as const;
  const w = world({ switchOptions: typed, recorded });
  await w.control.control(undefined, 's1', { action: 'model', model: 'sonnet' }, 'r-1');
  await w.control.control(undefined, 's1', { action: 'model', model: 'opus', effort: 'low' }, 'r-2');
  expect(recorded).toEqual([
    [FERRET, { model: 'sonnet' }],
    [FERRET, { model: 'opus', effort: 'low' }],
  ]);

  await world({ switchOptions: typed, recorded }).control.control(undefined, 's1', MODEL, 'r-1');
  const no = world({ switchOptions: { plan: { kind: 'refused', reason: 'no such model' } }, recorded });
  await refusal(no.control.control(undefined, 's1', { action: 'model', model: 'none' }, 'r-1'));
  expect(recorded).toHaveLength(2);
});

it('answers a change that was made as made, and says it, when its write for the next restart fails', async () => {
  const lost: unknown[] = [];
  const w = world({ switchOptions: { plan: { kind: 'inject', command: '/effort low', claimsOutcome: true } }, lost });

  await w.control.control(undefined, 's1', { action: 'effort', effort: 'low' }, 'r-1');

  expect(w.typed).toEqual(['/effort low']);
  expect(lost).toEqual([[FERRET, 'no space left']]);
});

it('refuses a pinned request for another launch under the lifecycle lock, before any ledger entry or key', async () => {
  const stale = world();
  const refused = await refusal(
    stale.control.control(FERRET, 's1', { action: 'effort', effort: 'low', expectedHandle: 'old-pane' }, 'stale'),
  );
  expect(refused).toBeInstanceOf(RuntimeControlError);
  expect((refused as Error).message).toContain('stopped');
  expect(stale.effectsBegun).toBe(0);
  expect(stale.typed).toEqual([]);
});

it('refuses a stale pinned request even when no stop event reached settings', async () => {
  const w = world();
  w.onInspect = async () => {
    w.onInspect = undefined;
    await w.serial.run(FERRET, async () => {
      w.handle = 'pane-2';
    });
  };
  const error = await refusal(w.control.control(undefined, 's1', { ...MODEL, expectedHandle: 'pane-1' }, 'stale'));
  expect((error as Error).message).toContain('stopped');
  expect(w.typed).toEqual([]);
  expect(w.effectsBegun).toBe(0);
});

for (const transition of ['resume', 'stopped', 'matching'] as const) {
  it(`settings pins the admitted pane through the pre-lock ledger await: ${transition}`, async () => {
    // Arrange: real settings feature, worker and runtime control; only runner/ledger are doubles.
    const { default: feature } = await import('../../../../../daemon/features/ferret-settings.feature.ts');
    const w = world({
      claude: true,
      served: {
        harness: 'claude',
        source: 'wrapper-inventory',
        choices: [{ value: 'haiku', label: 'Haiku', reasoningEfforts: [{ value: 'low' }] }],
      },
    });
    const late: Record<string, unknown> = { runtimeControl: w.control };
    feature.register({
      kernel: { identity: { binaries: { client: 'fy' } }, clock: { sleep: async () => undefined } },
      log: { warn: () => undefined },
      late,
      ready: async () => undefined,
      resolveFerret: () => FERRET,
      appendHistory: async () => undefined,
      registry: { get: () => ({ state: w.state, handle: w.handle }) },
    } as never);
    const changed = late.ferretChanged as (payload: { ferret: FerretId; state: string }) => void;
    let paused = 0;
    w.onInspect = async () => {
      // Admission probes first; pause at the control's actual pre-lock ledger read.
      paused += 1;
      if (paused !== 2) return;
      expect(w.serial.depth).toBe(0);
      if (transition === 'matching') return;
      await w.serial.run(FERRET, async () => {
        w.state = 'stopped';
        changed({ ferret: FERRET, state: 'stopped' });
        if (transition === 'resume') {
          w.handle = 'pane-2';
          w.state = 'idle';
          changed({ ferret: FERRET, state: 'idle' });
        }
      });
    };
    const tool = late.settingsTool as (call: unknown, input: unknown) => Promise<{ text: string; isError?: boolean }>;

    // Act: count delivery AFTER the pause, not entry into the settings port.
    const result = await tool({}, { effort: 'low', ferret: 's1' });

    // Assert: a stale step never reaches the runner; a matching pane still applies.
    expect(paused).toBeGreaterThanOrEqual(2);
    expect(w.typed).toEqual(transition === 'matching' ? ['/model'] : []);
    if (transition === 'matching') expect(result.text).toContain('Applied');
    else {
      expect(result.isError).toBe(true);
      expect(result.text).toContain('the ferret stopped before this change was applied');
      expect(w.effectsBegun).toBe(0);
    }
  });
}

describe('the runtime control over a ferret', () => {
  describe('who may switch whose ferret', () => {
    it('lets a person switch any ferret: no caller is nobody, and nothing narrows it', async () => {
      const w = world();
      await w.control.control(undefined, 's1', MODEL, 'request-1');
      should(w.seamCallers).eql([undefined]);
      should(w.typed).eql(['/model']);
    });

    it('lets a ferret switch itself', async () => {
      const w = world();
      await w.control.control(FERRET, 's1', MODEL, 'request-1');
      should(w.typed).eql(['/model']);
    });

    it('refuses a ferret that is neither the target nor an ancestor of it, before anything is read or typed', async () => {
      const w = world();
      const refused = await refusal(w.control.control(STRANGER, 's1', MODEL, 'request-1'));
      should(refused).be.instanceOf(ApiError);
      should((refused as ApiError).status).equal(403);
      should((refused as ApiError).code).equal('forbidden');
      should(w.views.reads).equal(0);
      should(w.switched.built).equal(0);
      should(w.typed).eql([]);
    });

    it('refuses the same stranger the model list too: the catalog is not for anyone who may not touch the ferret', async () => {
      const w = world();
      const refused = await refusal(w.control.models(STRANGER, 's1'));
      should((refused as ApiError).status).equal(403);
      should(w.views.reads).equal(0);
    });

    it('addresses a ferret by its name as by its id', async () => {
      const w = world();
      await w.control.control(undefined, 'alice', MODEL, 'request-1');
      should(w.typed).eql(['/model']);
    });
  });

  describe('what is refused as the contract names it', () => {
    it('answers not_found for a ferret nobody holds, before asking the seam', async () => {
      const w = world();
      const refused = await refusal(w.control.control(undefined, 'nobody', MODEL, 'request-1'));
      should(refused).be.instanceOf(RuntimeControlError);
      should((refused as RuntimeControlError).failure).equal('not_found');
      should(w.seamCallers).eql([]);
    });

    it('answers unsupported for a harness that offers no runtimeSwitch, and types nothing', async () => {
      const w = world({ offers: false });
      const control = await refusal(w.control.control(undefined, 's1', MODEL, 'request-1'));
      should((control as RuntimeControlError).failure).equal('unsupported');
      const models = await refusal(w.control.models(undefined, 's1'));
      should((models as RuntimeControlError).failure).equal('unsupported');
      should(w.typed).eql([]);
    });

    it("restates the service's own refusals in the contract's, with the same code and sentence", async () => {
      const w = world();
      w.screen = { promptReady: true, activeWork: true };
      const refused = await refusal(w.control.control(undefined, 's1', MODEL, 'request-1'));
      should(refused).be.instanceOf(RuntimeControlError);
      should((refused as RuntimeControlError).failure).equal('busy');
      should((refused as RuntimeControlError).message).match(/idle prompt/u);
      should(w.typed).eql([]);
    });

    it('answers failed, not unsupported, when the harness read the command as a message', async () => {
      const w = world({ outcome: 'turn-started' });
      const refused = await refusal(w.control.control(undefined, 's1', MODEL, 'request-1'));
      should((refused as RuntimeControlError).failure).equal('failed');
    });
  });

  describe('the ferret, through its own seam', () => {
    it('types the harness-planned native command and answers the ferret as it stands afterwards', async () => {
      const w = world();
      const view = await w.control.control(undefined, 's1', MODEL, 'request-1');
      should(w.typed).eql(['/model']);
      should(w.switched.planned).eql([{ harness: 'codex' }]);
      should(view.config.id).equal('s1');
      should(w.journal.map(entry => entry.event)).eql(['control.runtime_model']);
    });

    it('is idempotent on the request id: a retry is answered from the ledger and types nothing again', async () => {
      const w = world();
      await w.control.control(undefined, 's1', MODEL, 'request-1');
      await w.control.control(undefined, 's1', MODEL, 'request-1');
      should(w.typed).eql(['/model']);
    });

    it('refuses the same request id spent on a DIFFERENT control rather than replaying the first', async () => {
      const w = world();
      await w.control.control(undefined, 's1', MODEL, 'request-1');
      const refused = await refusal(w.control.control(undefined, 's1', { action: 'compact' }, 'request-1'));
      should((refused as RuntimeControlError).failure).equal('conflict');
      should(w.typed).eql(['/model']);
    });

    it('reads the model list from the harness catalog it supplied', async () => {
      const w = world();
      const catalog = await w.control.models(undefined, 's1');
      should(catalog.harness).equal('codex');
      should(catalog.choices.map(choice => choice.value)).eql(['gpt-6']);
    });

    it('reads the model list of an archived ferret without asking its seam, which would bring it back; a change asks it', async () => {
      const w = world({ archived: true });
      should((await w.control.models(undefined, 's1')).choices.map(choice => choice.value)).eql(['gpt-6']);
      should(w.seamCallers).eql([]);
      should(((await refusal(w.control.models(STRANGER, 's1'))) as ApiError).status).equal(403);
      await w.control.control(undefined, 's1', MODEL, 'request-1');
      should(w.seamCallers).eql([undefined]);
    });

    it('lets a failure that is not a refusal go on as it came, never dressed as one', async () => {
      const w = world({ journalFails: true });
      const failure = await refusal(w.control.control(undefined, 's1', MODEL, 'request-1'));
      should(failure).not.be.instanceOf(RuntimeControlError);
      should((failure as Error).message).equal('the journal is not writable');
    });

    it('answers failed for a ferret whose documents cannot be read', async () => {
      const w = world({ viewAnswer: 'missing' });
      const refused = await refusal(w.control.control(undefined, 's1', MODEL, 'request-1'));
      should((refused as RuntimeControlError).failure).equal('failed');
    });
  });
});

const SERVED: RuntimeModelCatalog = {
  harness: 'claude',
  source: 'wrapper-inventory',
  choices: [
    {
      value: 'claude-opus-5-5',
      label: 'Opus 5.5',
      tier: 'best',
      context: 200_000,
      isDefault: true,
      reasoningEfforts: [{ value: 'high' }, { value: 'max' }],
      defaultReasoningEffort: 'high',
    },
    { value: 'claude-sonnet-5-5', label: 'Sonnet 5.5', reasoningEfforts: [] },
  ],
  catalog: { id: 'anthropic', label: 'Anthropic', customIds: false },
};

describe('the account a switch reads is what the ferret’s own runtime serves', () => {
  it('builds one account from a served catalog: its models and levels, the default, the custom-id say, never a path or a token', () => {
    const account: RuntimeSwitchAccount = accountOfServed(SERVED, 'claude-auto');
    should(account).eql({
      agent: 'claude-auto',
      available: true,
      unavailableReason: null,
      defaultModel: 'claude-opus-5-5',
      models: [
        {
          id: 'claude-opus-5-5',
          displayName: 'Opus 5.5',
          tier: 'best',
          context: 200_000,
          efforts: ['high', 'max'],
          defaultEffort: 'high',
          available: true,
        },
        { id: 'claude-sonnet-5-5', displayName: 'Sonnet 5.5', efforts: [], available: true },
      ],
      modelCatalog: { id: 'anthropic', label: 'Anthropic', customIds: false },
    });
  });

  it('reads a catalog with no model as an account that is down, and one with no default as no default', () => {
    const down = accountOfServed({ ...SERVED, choices: [] }, 'claude-auto');
    should(down.available).equal(false);
    should(down.unavailableReason).match(/serves no model/u);
    const noDefault = accountOfServed(
      { harness: 'claude', source: 'wrapper-inventory', choices: [{ value: 'm', label: 'M', reasoningEfforts: [] }] },
      'a',
    );
    should(noDefault.defaultModel).equal(null);
    should(noDefault).not.have.property('modelCatalog');
  });

  it('lists a Claude ferret’s models from what its runtime serves, through its harness’s own projection', async () => {
    const w = world({ claude: true, served: SERVED });
    const catalog = await w.control.models(undefined, 's1');
    should(catalog.harness).equal('claude');
    should(catalog.choices.map(choice => choice.value)).eql(['claude-opus-5-5', 'claude-sonnet-5-5']);
  });

  it('refuses as catalog_unavailable, naming nothing it did not read, when its runtime serves nothing, cannot say, or is down', async () => {
    for (const served of [undefined, 'fails' as const, { ...SERVED, choices: [] }]) {
      const w = world({ claude: true, served });
      const failure = (await refusal(w.control.models(undefined, 's1'))) as RuntimeControlError;
      should(failure).be.instanceOf(RuntimeControlError);
      should(failure.failure).equal('catalog_unavailable');
    }
  });
});

describe('what a harness that supplies only part of the switch is asked for', () => {
  it('refuses a missing live model catalog before touching the pane', async () => {
    const w = world({ switchOptions: { noLiveCatalog: true } });
    should(await refusal(w.control.models(undefined, 's1'))).match({
      failure: 'catalog_unavailable',
      message: "this ferret's harness does not offer a live model catalog",
    });
    should(w.typed).eql([]);
  });
  const bare = (control: RuntimeControlRequest | 'models') => {
    const w = world({ switchOptions: { catalogs: 'none' } });
    return {
      w,
      call:
        control === 'models' ? w.control.models(undefined, 's1') : w.control.control(undefined, 's1', control, 'r-1'),
    };
  };

  it('answers unsupported for a model list when its live catalog cannot be projected', async () => {
    const { call } = bare('models');
    should(((await refusal(call)) as RuntimeControlError).failure).equal('unsupported');
  });

  it('answers unsupported for a targeted switch it has no switch context for, with nothing typed', async () => {
    const { w, call } = bare({ action: 'model', model: 'gpt-6', effort: 'high' });
    should(((await refusal(call)) as RuntimeControlError).failure).equal('unsupported');
    should(w.typed).eql([]);
  });

  it('answers unsupported for a fast switch it has no fast facts for', async () => {
    const { call } = bare({ action: 'fast', fast: true });
    should(((await refusal(call)) as RuntimeControlError).failure).equal('unsupported');
  });

  it('asks the harness that supplies them for the switch context and the fast facts, then types its plan', async () => {
    const w = world({
      switchOptions: { plan: { kind: 'inject', command: '/fast', requestedFast: true, claimsOutcome: true } },
    });
    await w.control.control(undefined, 's1', { action: 'model', model: 'gpt-6', effort: 'high' }, 'r-1');
    await w.control.control(undefined, 's1', { action: 'fast', fast: true }, 'r-2');
    should(w.typed).eql(['/fast', '/fast']);
  });

  it('answers unsupported for a drive of a picker it has no driver for, with nothing pressed', async () => {
    const w = world({
      switchOptions: { catalogs: 'none', plan: { kind: 'drive_picker', target: { model: 'gpt-6' } } },
    });
    const refused = await refusal(
      w.control.control(undefined, 's1', { action: 'model', model: 'gpt-6', effort: 'high' }, 'r-1'),
    );
    should((refused as RuntimeControlError).failure).equal('unsupported');
    should(w.pressed).eql([]);
  });
});

describe('the picker transport Ferrets builds over a ferret pane', () => {
  it('quarantines a failed cleanup and stops the same ferret through its held stop port', async () => {
    const w = world({
      switchOptions: {
        plan: { kind: 'drive_picker', target: { model: 'gpt-6', effort: 'high' } },
        quarantine: true,
      },
    });
    should(
      await refusal(w.control.control(undefined, 's1', { action: 'model', model: 'gpt-6', effort: 'high' }, 'r1')),
    ).match({ failure: 'failed' });
    should(w.quarantines).match([
      { status: 'failed', health: 'crashed', promptReady: false, reason: 'picker cleanup failed' },
    ]);
    should(w.stopped).eql([FERRET]);
    should(w.journal.map(row => row.event)).eql(['session.codex_picker_quarantined']);
  });
  const drive = () =>
    world({ switchOptions: { plan: { kind: 'drive_picker', target: { model: 'gpt-6', effort: 'high' } }, keys: [] } });

  it('opens the picker with the harness command, reads a frame, and presses only a key of the closed set', async () => {
    const w = drive();
    const refused = await refusal(
      w.control.control(undefined, 's1', { action: 'model', model: 'gpt-6', effort: 'high' }, 'r-1'),
    );
    // The test driver presses a row's digit (allowed), then a key outside the closed set (refused), which fails the drive.
    should((refused as RuntimeControlError).failure).equal('failed');
    should(w.typed).eql(['/model']);
    should(w.pressed).eql(['2']);
  });
});

describe('a ferret pane as a harness reaches it', () => {
  const paneOf = (screen: Screen, outcome: 'handled-local' | 'turn-started' = 'handled-local') => {
    const typed: string[] = [];
    const pressed: string[] = [];
    let stopped = 0;
    const pane = ferretRuntimePane(
      seamOf(() => screen, typed, pressed, outcome),
      async () => {
        stopped += 1;
      },
    );
    return { pane, typed, pressed, stopped: () => stopped };
  };

  it('reads a pane at work as NOT at an idle prompt even when a prompt is drawn, so a control is refused, not queued', async () => {
    const frame = await paneOf({ promptReady: true, activeWork: true }).pane.observe();
    should(frame.promptReady).equal(false);
  });

  it('reads a pane parked on a dialog as not at an idle prompt', async () => {
    const frame = await paneOf({ promptReady: true, activeWork: false, blocking: 'permission' }).pane.observe();
    should(frame.promptReady).equal(false);
  });

  it('reads an idle pane as ready, with its screen', async () => {
    const frame = await paneOf(IDLE).pane.observe();
    should(frame).eql({ alive: true, dead: false, promptReady: true, visible: 'the pane' });
  });

  it('types a command through the seam and answers how the harness took it', async () => {
    const { pane, typed } = paneOf(IDLE, 'handled-local');
    should(await pane.command('/model')).equal('handled-local');
    should(typed).eql(['/model']);
    should(await paneOf(IDLE, 'turn-started').pane.command('/model')).equal('turn-started');
  });

  it('presses a navigation key and a picker row digit through their own seam members, and stops through the stop it was given', async () => {
    const { pane, pressed, stopped } = paneOf(IDLE);
    await pane.key('Tab');
    await pane.pickerKey('3');
    await pane.stop();
    should(pressed).eql(['Tab', '3']);
    should(stopped()).equal(1);
  });

  it('answers the confirm after a typed model change through the form, and says so when it cannot', async () => {
    const asked: string[] = [];
    const seam = (answer: unknown) =>
      ({
        deliver: async () => ({ ok: true as const, value: 'handled-local' as const }),
        form: { answerModelSwitch: answer },
      }) as unknown as FerretHarness;
    const answered = ferretRuntimePane(
      seam(async (requested: string) => {
        asked.push(requested);
        return { ok: true as const, value: 'answered' as const };
      }),
      async () => undefined,
    );
    should(await answered.answerModelSwitch!('sonnet-5-5')).equal('answered');
    should(asked).eql(['sonnet-5-5']);

    const failing = ferretRuntimePane(
      seam(async () => ({ ok: false as const, error: { refused: 'held' } })),
      async () => undefined,
    );
    should(((await refusal(failing.answerModelSwitch!('x'))) as Error).message).match(/refused: held/u);

    // No form, or a form with no such member: nothing to answer with, and nothing pressed.
    const none = ferretRuntimePane(
      {
        deliver: async () => ({ ok: true as const, value: 'handled-local' as const }),
        form: {},
      } as unknown as FerretHarness,
      async () => undefined,
    );
    const off = ferretRuntimePane(
      {
        deliver: async () => ({ ok: true as const, value: 'handled-local' as const }),
        form: undefined,
      } as unknown as FerretHarness,
      async () => undefined,
    );
    should([await none.answerModelSwitch!('x'), await off.answerModelSwitch!('x')]).eql(['absent', 'absent']);
  });

  it('says so, without a sentence of its own, when the failure is no closed code at all', async () => {
    const seam = {
      deliver: async () => ({ ok: true as const, value: 'handled-local' as const }),
      form: {
        capture: async () => ({ ok: false as const, error: {} }),
        key: async () => ({ ok: false as const, error: 'nothing' }),
        pickerKey: async () => ({ ok: false as const, error: 'nothing' }),
      },
    } as unknown as FerretHarness;
    const pane = ferretRuntimePane(seam, async () => undefined);
    should(((await refusal(pane.observe())) as Error).message).match(/it could not be done/u);
    should(((await refusal(pane.key('Enter'))) as Error).message).match(/it could not be done/u);
    should(((await refusal(pane.pickerKey('3'))) as Error).message).match(/it could not be done/u);
  });

  it('says so when it could not type: a refusal reads as one sentence with its closed code, and never pane text', async () => {
    const seam = {
      deliver: async () => ({ ok: false as const, error: { refused: 'held' } }),
      form: undefined,
    } as unknown as FerretHarness;
    const pane = ferretRuntimePane(seam, async () => undefined);
    const typed = await refusal(pane.command('/model'));
    should((typed as Error).message).match(/refused: held/u);
    const read = await refusal(pane.observe());
    should((read as Error).message).match(/runner/u);
    should(((await refusal(pane.pickerKey('3'))) as Error).message).match(/runner/u);
  });

  it('has no picker key when the runner offers none: the form is there, the digit member is not', async () => {
    const seam = {
      deliver: async () => ({ ok: true as const, value: 'handled-local' as const }),
      form: {},
    } as unknown as FerretHarness;
    const pane = ferretRuntimePane(seam, async () => undefined);
    should(((await refusal(pane.pickerKey('3'))) as Error).message).match(/runner/u);
  });
});

describe('checking a change before it is queued', () => {
  const CHANGE: RuntimeControlRequest = { action: 'effort', effort: 'high' };

  it('passes a change the harness can express even while the pane is busy, and types and presses nothing', async () => {
    const w = world({ switchOptions: { plan: { kind: 'inject', command: '/effort high', claimsOutcome: true } } });
    w.screen = { promptReady: true, activeWork: true };
    await w.control.check(undefined, 's1', CHANGE);
    should(w.typed).eql([]);
    should(w.pressed).eql([]);
  });

  it("refuses what the harness cannot express, as the contract's unsupported with the harness's words", async () => {
    const w = world({ switchOptions: { plan: { kind: 'refused', reason: 'Haiku has no such effort' } } });
    const refused = await refusal(w.control.check(undefined, 's1', CHANGE));
    should(refused).be.instanceOf(RuntimeControlError);
    should(refused).match({ failure: 'unsupported', message: 'Haiku has no such effort' });
  });

  it('is asked by the same rule as a control: a stranger is refused before anything is read', async () => {
    const w = world();
    const refused = await refusal(w.control.check(STRANGER, 's1', CHANGE));
    should((refused as ApiError).status).equal(403);
    should(w.views.reads).equal(0);
  });

  it('answers not_found for a ferret nobody holds, and unsupported for a harness that offers no switch', async () => {
    should(((await refusal(world().control.check(undefined, 'nobody', CHANGE))) as RuntimeControlError).failure).equal(
      'not_found',
    );
    should(
      ((await refusal(world({ offers: false }).control.check(undefined, 's1', CHANGE))) as RuntimeControlError).failure,
    ).equal('unsupported');
  });
});

describe('whether a request id is spent', () => {
  it('is the ledger’s own answer: free until a control used it, then spent', async () => {
    const w = world();
    should(await w.control.requestUsed(FERRET, 's1', 'request-1')).equal(false);
    await w.control.control(FERRET, 's1', MODEL, 'request-1');
    should(await w.control.requestUsed(FERRET, 's1', 'request-1')).equal(true);
    should(await w.control.requestUsed(undefined, 'alice', 'request-2')).equal(false);
  });

  it('is asked by the same rule as a control: a stranger is refused', async () => {
    const refused = await refusal(world().control.requestUsed(STRANGER, 's1', 'request-1'));
    should((refused as ApiError).status).equal(403);
  });
});

describe('what a settings change asks of the harness beyond the control itself', () => {
  describe('whether the harness takes a model and its effort together', () => {
    it('Codex does (one picker drive), Claude does not (a model, then an effort)', async () => {
      should(await world().control.takesEffortWithModel(FERRET)).equal(true);
      should(await world({ claude: true }).control.takesEffortWithModel(FERRET)).equal(false);
    });

    it('a harness this does not know is not asked to combine', async () => {
      const w = world({ claude: true });
      const unknown = new FerretRuntimeControl({
        ...(w.control as unknown as { deps: FerretRuntimeControlDeps }).deps,
        view: async () => ({ ...CLAUDE_VIEW(), config: { ...CLAUDE_VIEW().config, harness: 'some-other-harness' } }),
      });
      should(await unknown.takesEffortWithModel(FERRET)).equal(false);
    });

    it('a ferret that cannot be read is not asked to combine', async () => {
      should(await world({ viewAnswer: 'missing' }).control.takesEffortWithModel(FERRET)).equal(false);
    });
  });

  describe('whether a model switch is waiting at Claude’s “Switch model?” confirmation', () => {
    const DIALOG = 'Switch model?\n  1. Yes, switch\n  2. No, keep the current model';

    it('says so when the pane shows it, and says nothing is typed or pressed to find out', async () => {
      const w = world({ claude: true });
      w.screen = { promptReady: false, activeWork: false, blocking: 'dialog', visible: DIALOG };
      should(await w.control.modelConfirmOpen(FERRET, 's1')).equal(true);
      should(w.typed).eql([]);
      should(w.pressed).eql([]);
    });

    it('says no for an ordinary prompt', async () => {
      should(await world({ claude: true }).control.modelConfirmOpen(FERRET, 's1')).equal(false);
    });

    it('is asked by the same rule as a control: a stranger is refused before anything is read', async () => {
      const w = world({ claude: true });
      const refused = await refusal(w.control.modelConfirmOpen(STRANGER, 's1'));
      should((refused as ApiError).status).equal(403);
    });

    it('a pane that cannot be read says no rather than failing the change', async () => {
      const w = world({ claude: true });
      for (const form of [
        undefined,
        {
          capture: async () => {
            throw new Error('capture unavailable');
          },
        },
      ]) {
        const unreadable = new FerretRuntimeControl({
          ...(w.control as unknown as { deps: FerretRuntimeControlDeps }).deps,
          seam: async () => ({ form, deliver: async () => ({ ok: true, value: 'handled-local' }) }) as never,
        });
        should(await unreadable.modelConfirmOpen(FERRET, 's1')).equal(false);
      }
    });

    it('a ferret nobody holds says no', async () => {
      should(await world({ claude: true }).control.modelConfirmOpen(undefined, 'nobody')).equal(false);
    });
  });
});

/**
 * THE THREE SECURITY ROWS of a ferret changing its own settings, through the real settings feature over the real runtime
 * control (only the pane, the ledger and the harness plan are doubles), called with a FERRET's own credential:
 *  1. a ferret never changes a ferret that is not itself or its helper;
 *  2. a ferret never raises model or effort past what the runtime serves: the harness refuses in its own words, at once, and
 *     nothing waits even while the ferret is mid-turn;
 *  3. what was accepted shows where the owner looks: a `control.settings_requested` row in the target's history naming the
 *     caller, outcome and change (the `fleet.configured:ferret-settings` audit row is the descriptor, pinned in
 *     `ferret-settings-feature.test.ts` "declared, audited and idempotent").
 */
describe('a ferret changing its own settings keeps the owner’s bounds', () => {
  const ferretCall = (ferret: FerretId) => ({ credential: { tokenClass: 'ferret', ferret } });
  const setup = (options: Parameters<typeof world>[0] = {}) => {
    const w = world({
      claude: true,
      served: {
        harness: 'claude',
        source: 'wrapper-inventory',
        choices: [{ value: 'haiku', label: 'Haiku', reasoningEfforts: [{ value: 'low' }] }],
      },
      ...options,
    });
    const history: { event: string; data: Readonly<Record<string, unknown>> }[] = [];
    const late: Record<string, unknown> = { runtimeControl: w.control };
    return import('../../../../../daemon/features/ferret-settings.feature.ts').then(({ default: feature }) => {
      feature.register({
        kernel: { identity: { binaries: { client: 'fy' } }, clock: { sleep: async () => undefined } },
        log: { warn: () => undefined },
        late,
        ready: async () => undefined,
        resolveFerret: () => FERRET,
        appendHistory: async (_ferret: FerretId, event: string, data: Readonly<Record<string, unknown>>) => {
          history.push({ event, data });
        },
        registry: { get: () => ({ state: w.state, handle: w.handle }) },
      } as never);
      const tool = late.settingsTool as (call: unknown, input: unknown) => Promise<{ text: string; isError?: boolean }>;
      return { w, history, tool };
    });
  };

  it('row 1: a ferret that is neither the target nor its lead is refused by Ferrets’ own rule, and nothing is typed, spent or queued', async () => {
    const { w, history, tool } = await setup();
    w.state = 'working';
    const refused = await tool(ferretCall(STRANGER), { effort: 'low', ferret: 's1' });
    expect(refused.isError).toBe(true);
    expect(refused.text).toContain('a ferret acts only on itself and its helpers');
    expect(refused.text).not.toContain('Queued');
    expect(w.typed).toEqual([]);
    expect(w.effectsBegun).toBe(0);
    expect(history).toEqual([]);
  });

  it('row 2: a model or effort the runtime does not serve is refused in the harness’s words, even mid-turn, and nothing waits', async () => {
    const { w, history, tool } = await setup({
      switchOptions: { plan: { kind: 'refused', reason: 'model opus is not available on wrapper claude-auto' } },
    });
    w.state = 'working';
    for (const input of [{ model: 'opus' }, { effort: 'ultra' }]) {
      const refused = await tool(ferretCall(FERRET), input);
      expect(refused).toEqual({ text: 'model opus is not available on wrapper claude-auto', isError: true });
    }
    expect(w.typed).toEqual([]);
    expect(w.effectsBegun).toBe(0);
    expect(history).toEqual([]);
  });

  it('row 3: an accepted change leaves one history row naming who asked, the outcome and the change', async () => {
    const { w, history, tool } = await setup();
    const applied = await tool(ferretCall(FERRET), { effort: 'low' });
    expect(applied.text).toContain('Applied');
    expect(w.typed).toEqual(['/model']);
    expect(history).toEqual([
      { event: 'control.settings_requested', data: { by: FERRET, outcome: 'applied', change: { effort: 'low' } } },
    ]);
  });
});
