import { describe, it } from 'bun:test';
import type { RuntimeControlRequest, SessionView } from '../../../../../daemon/lib/protocol/session.ts';
import should from 'should';
import type { CodexPickerCleanup } from './harness-fixture/cleanup.ts';
import { CODEX_PICKER_QUARANTINE_KIND } from './harness-fixture/quarantine.ts';
import { HarnessQuirkService } from './harness-fixture/service.ts';
import {
  fastSwitchedState,
  runtimeQuarantineState,
  SessionRuntimeControlService,
  type SessionRuntimeControlPorts,
} from '../../../../../daemon/lib/session/runtime-control/service.ts';
import { SessionRuntimeError } from '../../../../../daemon/lib/session/runtime-control/types.ts';
import { sessionView } from '../../../../support/daemon/session-view.ts';
import { harnessCatalogs } from './harness-fixture/catalogs.ts';
import {
  account,
  CLAUDE_VIEW,
  CODEX_VIEW,
  catalogCache,
  FakeAccounts,
  FailOnReentrySerial,
  FakePickerTransport,
  FakeRuntimeInjector,
  FakeRuntimePane,
  FakeRuntimeRepository,
  FakeSessionEffectLedger,
  NOW,
  RecordingSerial,
} from './support.ts';

/**
 * The decisions that used to live in `bin/fyd.ts`, where no coverage ledger reaches.
 *
 * Every case here is one of the guarantees that file asserted in prose and nothing proved: the four
 * preconditions and their order, both places a request id is spent, the catalog gate that keeps the
 * manual escape hatch alive when the catalog is what is broken, and the quarantine ordering that
 * decides whether a half-driven modal is still open after a restart.
 */

/** A cleanup that reports whatever the test wants, without a pane. */
const cleanup = (kind: 'recovered' | 'quarantined') => ({
  async dismiss() {
    return kind === 'recovered'
      ? ({ kind: 'settled' } as const)
      : ({ kind: 'unconfirmed', reason: 'the pane would not close' } as const);
  },
});

const harnessService = (recovery: 'recovered' | 'quarantined' = 'quarantined') =>
  new HarnessQuirkService(cleanup(recovery) as unknown as CodexPickerCleanup, 'fy');

/** The concrete fakes stay concrete, so a test can read what they recorded. */
interface Overrides {
  readonly repository?: FakeRuntimeRepository;
  readonly effects?: SessionRuntimeControlPorts['effects'];
  readonly pane?: FakeRuntimePane;
  readonly injector?: FakeRuntimeInjector;
  readonly serial?: SessionRuntimeControlPorts['serial'];
  readonly picker?: SessionRuntimeControlPorts['picker'];
  readonly harness?: SessionRuntimeControlPorts['harness'];
  readonly accounts?: SessionRuntimeControlPorts['accounts'];
  readonly catalog?: SessionRuntimeControlPorts['catalog'];
  readonly clock?: SessionRuntimeControlPorts['clock'];
  readonly clientName?: string;
}

function subjectWith(overrides: Overrides = {}) {
  const repository = overrides.repository ?? new FakeRuntimeRepository();
  const pane = overrides.pane ?? new FakeRuntimePane();
  const injector = overrides.injector ?? new FakeRuntimeInjector();
  const serial = overrides.serial ?? new RecordingSerial();
  const effects = overrides.effects ?? new FakeSessionEffectLedger();
  const ports: SessionRuntimeControlPorts = {
    repository,
    effects,
    pane,
    injector,
    picker: overrides.picker ?? (() => new FakePickerTransport()),
    harness: overrides.harness ?? harnessService(),
    accounts: overrides.accounts ?? (new FakeAccounts() as SessionRuntimeControlPorts['accounts']),
    catalog: overrides.catalog ?? catalogCache(async () => []),
    serial,
    sleeper: { sleep: async () => undefined },
    clock: overrides.clock ?? { now: () => NOW },
    catalogs: harnessCatalogs,
    clientName: overrides.clientName ?? 'fy',
  };
  return { effects, ports, repository, pane, injector, serial, subject: new SessionRuntimeControlService(ports) };
}

/** The refusal a call produced, as a value. */
const refusal = async (work: Promise<unknown>): Promise<SessionRuntimeError> => {
  const error = await work.then(
    () => undefined,
    (thrown: unknown) => thrown,
  );
  if (!(error instanceof SessionRuntimeError)) throw new Error(`expected a runtime refusal, got ${String(error)}`);
  return error;
};

const EFFORT: RuntimeControlRequest = { action: 'effort', effort: 'high' };
const COMPACT: RuntimeControlRequest = { action: 'compact' };
const OPEN_PICKER: RuntimeControlRequest = { action: 'model' };

describe('resolving the session a control names', () => {
  it('should tell an unusable reference apart from a session nobody holds', async () => {
    // TWO STATUSES ON THE WIRE, 400 and 404, and collapsing them would report a client's malformed
    // input as somebody's deleted session.
    // Arrange
    const { subject } = subjectWith();

    // Act
    const invalid = await refusal(subject.control('!nope', EFFORT, 'req-1'));
    const missing = await refusal(subject.control('s404', EFFORT, 'req-1'));

    // Assert
    should(invalid).match({ failure: 'invalid', message: /is not a usable session id/u });
    should(missing).match({ failure: 'not_found', message: /no session s404/u });
  });

  it('should make the same distinction when only reading the catalog', async () => {
    // Arrange
    const { subject } = subjectWith();

    // Act / Assert
    should(await refusal(subject.models('!nope'))).match({ failure: 'invalid' });
    should(await refusal(subject.models('s404'))).match({ failure: 'not_found' });
  });

  it('should fail rather than guess when a held session does not satisfy the protocol', async () => {
    // Arrange
    const repository = new FakeRuntimeRepository({ views: [undefined as unknown as SessionView] });
    const { subject } = subjectWith({ repository });

    // Act / Assert
    should(await refusal(subject.control('s1', EFFORT, 'req-1'))).match({
      failure: 'failed',
      message: /documents do not satisfy the protocol/u,
    });
  });

  it('should fail when the launch record cannot address a pane', async () => {
    // Arrange
    const repository = new FakeRuntimeRepository({ views: [CLAUDE_VIEW()], launch: undefined });
    const { subject } = subjectWith({ repository });

    // Act / Assert
    should(await refusal(subject.control('s1', EFFORT, 'req-1'))).match({
      failure: 'failed',
      message: /no readable launch record/u,
    });
  });
});

describe('restating dependency failures', () => {
  it('should restate a repository view failure as a runtime failure', async () => {
    // Arrange
    const repository = new FakeRuntimeRepository();
    repository.view = async () => {
      throw new Error('the session view is unreadable');
    };
    const { subject } = subjectWith({ repository });

    // Act / Assert
    should(await refusal(subject.models('s1'))).match({
      failure: 'failed',
      message: 'the session view is unreadable',
    });
  });

  it('should restate an effect inspection failure before entering the mutation fence', async () => {
    // Arrange
    const effects = new FakeSessionEffectLedger();
    effects.inspect = async () => {
      throw new Error('the effect ledger cannot be inspected');
    };
    const serial = new RecordingSerial();
    const { subject, injector } = subjectWith({ effects, serial });

    // Act
    const failure = await refusal(subject.control('s1', COMPACT, 'req-1'));

    // Assert
    should(failure).match({ failure: 'failed', message: 'the effect ledger cannot be inspected' });
    should(serial.entered).equal(0);
    should(injector.delivered).be.empty();
  });

  it('should restate an effect admission failure without touching the harness', async () => {
    // Arrange
    const effects = new FakeSessionEffectLedger();
    effects.begin = async () => {
      throw new Error('the effect cannot be begun');
    };
    const { subject, injector, repository } = subjectWith({ effects });

    // Act
    const failure = await refusal(subject.control('s1', COMPACT, 'req-1'));

    // Assert
    should(failure).match({ failure: 'failed', message: 'the effect cannot be begun' });
    should(injector.delivered).be.empty();
    should(repository.calls).be.empty();
  });

  it.each(['conflict', 'unsettled'] as const)(
    'should refuse a request id another caller claimed after the replay check (%s)',
    async standing => {
      // Arrange: the replay inspection saw nothing, then the durable admission lost the race.
      const effects = new FakeSessionEffectLedger();
      effects.begin = async () => standing;
      const { subject, injector, repository } = subjectWith({ effects });

      // Act
      const failure = await refusal(subject.control('s1', COMPACT, 'req-1'));

      // Assert
      should(failure).match({
        failure: standing,
        message:
          standing === 'conflict'
            ? /was already spent on a different runtime control/u
            : /already began a runtime control on this session/u,
      });
      should(injector.delivered).be.empty();
      should(repository.calls).be.empty();
    },
  );

  it('should restate an effect settlement failure without repeating the completed input', async () => {
    // Arrange
    const effects = new FakeSessionEffectLedger();
    effects.settle = async () => {
      throw new Error('the effect cannot be settled');
    };
    const { subject, injector, repository } = subjectWith({ effects });

    // Act
    const failure = await refusal(subject.control('s1', COMPACT, 'req-1'));
    const retry = await refusal(subject.control('s1', COMPACT, 'req-1'));

    // Assert
    should(failure).match({ failure: 'failed', message: 'the effect cannot be settled' });
    should(retry).match({ failure: 'unsettled' });
    should(injector.delivered).deepEqual([['fy-s1', '/compact']]);
    should(repository.calls).match([{ kind: 'journal', event: 'control.session_command' }]);
  });
});

describe('the four preconditions, in order', () => {
  it('should refuse a session in a terminal status before it looks at a pane', async () => {
    // Arrange
    const repository = new FakeRuntimeRepository({ views: [CLAUDE_VIEW({ status: 'completed' })] });
    const pane = new FakeRuntimePane();
    const { subject, injector } = subjectWith({ repository, pane });

    // Act
    const failure = await refusal(subject.control('s1', EFFORT, 'req-1'));

    // Assert
    should(failure).match({ failure: 'refused', message: /requires a running session/u });
    should(pane.stopped).be.empty();
    should(injector.delivered).be.empty();
  });

  it('should refuse a session already holding the picker quarantine', async () => {
    // That quarantine exists to stop the daemon typing into a modal it could not identify, and a
    // retry of the control that caused it is the likeliest thing to do so.
    // Arrange
    const repository = new FakeRuntimeRepository({
      views: [CLAUDE_VIEW({ needsHumanKind: CODEX_PICKER_QUARANTINE_KIND, needsHuman: 'run fy resume s1' })],
    });
    const { subject, injector } = subjectWith({ repository, clientName: 'fy' });

    // Act
    const failure = await refusal(subject.control('s1', EFFORT, 'req-1'));

    // Assert: the refusal names the CLI a human types, not this daemon.
    should(failure).match({ failure: 'refused', message: /fy/u });
    should(injector.delivered).be.empty();
  });

  it('should refuse a pane whose harness has gone', async () => {
    // Arrange
    const repository = new FakeRuntimeRepository({ views: [CLAUDE_VIEW()] });
    const pane = new FakeRuntimePane({ alive: false, dead: true, promptReady: false });
    const { subject, injector } = subjectWith({ repository, pane });

    // Act / Assert
    should(await refusal(subject.control('s1', EFFORT, 'req-1'))).match({
      failure: 'refused',
      message: /requires a live harness pane/u,
    });
    should(injector.delivered).be.empty();
  });

  it('should refuse a busy pane as busy (the caller decides whether to queue)', async () => {
    // A queued control that silently applied three minutes later would apply to whatever turn was
    // running by then.
    // Arrange
    const repository = new FakeRuntimeRepository({ views: [CLAUDE_VIEW()] });
    const pane = new FakeRuntimePane({ alive: true, dead: false, promptReady: false });
    const { subject, injector } = subjectWith({ repository, pane });

    // Act / Assert
    should(await refusal(subject.control('s1', EFFORT, 'req-1'))).match({
      failure: 'busy',
      message: /waiting at an idle prompt/u,
    });
    should(injector.delivered).be.empty();
  });
});

describe('asking whether a request id is spent', () => {
  it('should say no for a free id, and yes once a control began or finished under it, whatever it carried', async () => {
    // Arrange
    const repository = new FakeRuntimeRepository({ views: [CLAUDE_VIEW(), CLAUDE_VIEW()] });
    const { subject } = subjectWith({ repository });
    should(await subject.used('s1', 'req-1')).equal(false);

    // Act: the id is spent by one control.
    await subject.control('s1', COMPACT, 'req-1');

    // Assert: the ledger holds it; another id is still free; an unusable reference is the usual refusal.
    should(await subject.used('s1', 'req-1')).equal(true);
    should(await subject.used('s1', 'req-2')).equal(false);
    should(await refusal(subject.used('!nope', 'req-1'))).match({ failure: 'invalid' });
  });

  it('should restate a ledger failure', async () => {
    const effects = new FakeSessionEffectLedger();
    effects.inspect = async () => {
      throw new Error('the effect ledger cannot be inspected');
    };
    const { subject } = subjectWith({ effects });
    should(await refusal(subject.used('s1', 'req-1'))).match({
      failure: 'failed',
      message: 'the effect ledger cannot be inspected',
    });
  });
});

describe('spending the request id', () => {
  it('should spend BEFORE the keystrokes for compact, so a lost answer never compacts twice', async () => {
    // The bookkeeping after `/compact` can fail with the harness having already done the work.
    // Arrange — delivery succeeds, the journal write that follows it does not.
    const repository = new FakeRuntimeRepository({ views: [CLAUDE_VIEW()] });
    repository.journal = async () => {
      throw new Error('the journal is unwritable');
    };
    const { subject, injector } = subjectWith({ repository });

    // Act — the first attempt reaches the harness and then dies on its own bookkeeping.
    await subject.control('s1', COMPACT, 'req-1').catch(() => undefined);
    const retry = await refusal(subject.control('s1', COMPACT, 'req-1'));

    // Assert: told to go and look, never handed a second `/compact`.
    should(injector.delivered).deepEqual([['fy-s1', '/compact']]);
    should(retry).match({ failure: 'unsettled' });
  });

  it('should leave the id UNSPENT when the plan is refused, so the caller may fix and reuse it', async () => {
    // Everything before the first keystroke is decision and refusal; nothing has touched the pane.
    // Arrange — an effort-only switch a picker harness cannot express.
    const repository = new FakeRuntimeRepository({ views: [CODEX_VIEW(), CODEX_VIEW(), CODEX_VIEW()] });
    const { subject, injector } = subjectWith({ repository });

    // Act
    const refused = await refusal(subject.control('s1', EFFORT, 'req-1'));
    const reused = await refusal(subject.control('s1', EFFORT, 'req-1'));

    // Assert: the same honest refusal both times, never `unsettled`.
    should(refused).match({ failure: 'unsupported' });
    should(reused).match({ failure: 'unsupported' });
    should(injector.delivered).be.empty();
  });

  it('should answer a genuine retry from a fresh view without touching the harness again', async () => {
    // Arrange — each read is visibly newer, so replaying a cached projection would fail.
    const repository = new FakeRuntimeRepository({
      views: [
        sessionView('s1', { turn: 1 }, { status: 'running' }),
        sessionView('s1', { turn: 2 }, { status: 'running' }),
        sessionView('s1', { turn: 3 }, { status: 'running' }),
      ],
    });
    const { subject, injector } = subjectWith({ repository });

    // Act
    const first = await subject.control('s1', COMPACT, 'req-1');
    const second = await subject.control('s1', COMPACT, 'req-1');

    // Assert
    should(first.config.turn).equal(2);
    should(second.config.turn).equal(3);
    should(second === first).equal(false);
    should(injector.delivered).have.length(1);
  });

  it('should refuse an id reused for a different control', async () => {
    // Arrange
    const repository = new FakeRuntimeRepository({ views: [CLAUDE_VIEW()] });
    const { subject } = subjectWith({ repository });

    // Act
    await subject.control('s1', COMPACT, 'req-1');
    const failure = await refusal(subject.control('s1', EFFORT, 'req-1'));

    // Assert
    should(failure).match({ failure: 'conflict' });
  });

  it('should serialise controls per session, so two drives never share one modal', async () => {
    // Arrange
    const repository = new FakeRuntimeRepository({ views: [CLAUDE_VIEW()] });
    const serial = new RecordingSerial();
    const { subject } = subjectWith({ repository, serial });

    // Act
    await Promise.all([subject.control('s1', COMPACT, 'a'), subject.control('s1', COMPACT, 'b')]);

    // Assert: the queue was entered twice and never held by two at once.
    should(serial.entered).equal(2);
    should(serial.peak).equal(1);
  });

  it('should enter a caller-held startup fence without re-entering it, while public control acquires it', async () => {
    // Arrange: this serial throws on same-key recursion, turning the production executor's deadlock
    // mode into an immediate assertion. Startup sees `starting`; mounted control sees `running`.
    const startupSerial = new FailOnReentrySerial();
    const startupRepository = new FakeRuntimeRepository({ views: [CLAUDE_VIEW({ status: 'starting' })] });
    const startup = subjectWith({ repository: startupRepository, serial: startupSerial });
    const publicSerial = new FailOnReentrySerial();
    const mounted = subjectWith({ serial: publicSerial });

    // Act
    await startupSerial.run('s1', async () => {
      await startup.subject.startupWhileHeld('s1', EFFORT, 'startup-1');
    });
    await mounted.subject.control('s1', COMPACT, 'public-1');

    // Assert: startup used only the caller's entry; mounted control made its own single entry.
    should(startupSerial.requested).deepEqual(['s1']);
    should(startupSerial.entered).deepEqual(['s1']);
    should(startup.injector.delivered).deepEqual([['fy-s1', '/effort high']]);
    should(startup.repository.calls.filter(call => call.kind === 'journal')).have.length(1);
    should(publicSerial.requested).deepEqual(['s1']);
    should(publicSerial.entered).deepEqual(['s1']);
    should(mounted.injector.delivered).deepEqual([['fy-s1', '/compact']]);
  });
});

describe('reading the catalog a switch is planned against', () => {
  it('should refuse an empty Claude catalog rather than answer a blank sheet', async () => {
    // `servableModels` empties for an account the manifest declared down, and the browser's
    // native-picker escape hatch is Codex-only — a `200` with no choices explains nothing.
    // Arrange
    const repository = new FakeRuntimeRepository({ views: [CLAUDE_VIEW()] });
    const accounts = new FakeAccounts([account({ available: true, models: [] })]);
    const { subject } = subjectWith({ repository, accounts: accounts as SessionRuntimeControlPorts['accounts'] });

    // Act / Assert
    should(await refusal(subject.models('s1'))).match({
      failure: 'catalog_unavailable',
      message: /publishes no available model/u,
    });
  });

  it('should say WHY an unavailable account cannot be switched into', async () => {
    // Arrange
    const repository = new FakeRuntimeRepository({ views: [CLAUDE_VIEW()] });
    const accounts = new FakeAccounts([
      account({ available: false, unavailableReason: 'quota exhausted', models: [] }),
    ]);
    const { subject } = subjectWith({ repository, accounts: accounts as SessionRuntimeControlPorts['accounts'] });

    // Act / Assert
    should(await refusal(subject.models('s1'))).match({
      failure: 'catalog_unavailable',
      message: /unavailable \(quota exhausted\)/u,
    });
  });

  it('should refuse when no account is published under the session executable', async () => {
    // Arrange
    const repository = new FakeRuntimeRepository({ views: [CLAUDE_VIEW()] });
    const accounts = new FakeAccounts([account({ agent: 'somebody-else' })]);
    const { subject } = subjectWith({ repository, accounts: accounts as SessionRuntimeControlPorts['accounts'] });

    // Act / Assert
    should(await refusal(subject.models('s1'))).match({
      failure: 'catalog_unavailable',
      message: /no account is published under claude-auto/u,
    });
  });

  it('should restate an inventory that could not be read at all', async () => {
    // Arrange
    const repository = new FakeRuntimeRepository({ views: [CLAUDE_VIEW()] });
    const accounts = new FakeAccounts(new Error('the manifest is unreadable'));
    const { subject } = subjectWith({ repository, accounts: accounts as SessionRuntimeControlPorts['accounts'] });

    // Act / Assert
    should(await refusal(subject.models('s1'))).match({
      failure: 'catalog_unavailable',
      message: /the manifest is unreadable/u,
    });
  });

  it('should answer a Claude catalog from the published account', async () => {
    // Arrange
    const repository = new FakeRuntimeRepository({ views: [CLAUDE_VIEW()] });
    const { subject } = subjectWith({ repository });

    // Act
    const catalog = await subject.models('s1');

    // Assert
    should(catalog).match({ harness: 'claude', source: 'wrapper-inventory' });
    should(catalog.choices.map(choice => choice.value)).deepEqual(['opus']);
  });

  it('should answer a Codex catalog from the account probe, in the order its picker renders', async () => {
    // Arrange
    const repository = new FakeRuntimeRepository({ views: [CODEX_VIEW()] });
    const catalog = catalogCache(async () => [
      { value: 'gpt-5.6-codex', label: 'Codex', reasoningEfforts: [{ value: 'high' }] },
      { value: 'gpt-5.6-mini', label: 'Mini', reasoningEfforts: [{ value: 'low' }] },
    ]);
    const { subject } = subjectWith({ repository, catalog });

    // Act
    const answer = await subject.models('s1');

    // Assert
    should(answer).match({ harness: 'codex', source: 'codex-app-server' });
    should(answer.choices.map(choice => choice.value)).deepEqual(['gpt-5.6-codex', 'gpt-5.6-mini']);
  });

  it('should restate a Codex probe that failed', async () => {
    // Arrange
    const repository = new FakeRuntimeRepository({ views: [CODEX_VIEW()] });
    const catalog = catalogCache(async () => {
      throw new Error('the probe timed out after 10s');
    });
    const { subject } = subjectWith({ repository, catalog });

    // Act / Assert
    should(await refusal(subject.models('s1'))).match({
      failure: 'catalog_unavailable',
      message: /timed out after 10s/u,
    });
  });

  it('should NOT read a catalog for a bare picker open, so the escape hatch survives a broken one', async () => {
    // This is the case the manual escape hatch exists for: probing here would make it fail exactly
    // when the catalog is the thing that is broken.
    // Arrange
    let probes = 0;
    const repository = new FakeRuntimeRepository({ views: [CODEX_VIEW()] });
    const catalog = catalogCache(async () => {
      probes += 1;
      throw new Error('the probe is broken');
    });
    const { subject, injector } = subjectWith({ repository, catalog });

    // Act
    await subject.control('s1', OPEN_PICKER, 'req-1');

    // Assert
    should(probes).equal(0);
    should(injector.delivered).deepEqual([['fy-s1', '/model']]);
  });

  it('should refuse a TARGETED Codex switch when the catalog cannot be read', async () => {
    // Arrange
    const repository = new FakeRuntimeRepository({ views: [CODEX_VIEW()] });
    const catalog = catalogCache(async () => {
      throw new Error('the probe is broken');
    });
    const { subject, injector } = subjectWith({ repository, catalog });

    // Act / Assert
    should(
      await refusal(subject.control('s1', { action: 'model', model: 'gpt-5.6-codex', effort: 'high' }, 'req-1')),
    ).match({ failure: 'catalog_unavailable' });
    should(injector.delivered).be.empty();
  });
});

describe('performing the plan', () => {
  it('should inject a native effort command and answer with a RE-READ view', async () => {
    // The daemon must not claim the switch took; the harness's own transcript says so on the next read.
    // Arrange — the second read is a different view, so a projected answer would be visible.
    const after = sessionView('s1', { harness: 'claude' }, { status: 'running', observedModel: 'opus-5' });
    const repository = new FakeRuntimeRepository({ views: [CLAUDE_VIEW(), after] });
    const { subject, injector } = subjectWith({ repository });

    // Act
    const view = await subject.control('s1', EFFORT, 'req-1');

    // Assert
    should(injector.delivered).deepEqual([['fy-s1', '/effort high']]);
    should(view.state.observedModel).equal('opus-5');
    should(repository.calls).match([
      { kind: 'journal', event: 'control.runtime_model', data: { harness: 'claude', requestedEffort: 'high' } },
    ]);
  });

  describe('the harness question a typed command can raise (afterInject)', () => {
    const MODEL: RuntimeControlRequest = { action: 'model', model: 'claude-sonnet-5-5' };
    /** A harness that plans a Claude-style typed switch and records what it was asked to settle. */
    const asking = (
      settled: unknown[],
      options: { reject?: boolean; awaiting?: string } = {},
    ): SessionRuntimeControlPorts['harness'] => {
      const base = harnessService();
      return {
        planSwitch: () => ({
          kind: 'inject',
          command: '/model claude-sonnet-5-5',
          requestedModel: 'claude-sonnet-5-5',
          claimsOutcome: true,
        }),
        recoverFromFailedDrive: async (session, failure) => await base.recoverFromFailedDrive(session, failure),
        report: (quarantine, stop) => base.report(quarantine, stop),
        afterInject: async plan => {
          settled.push(plan);
          if (options.reject === true) throw new Error('the pane is gone');
          return options.awaiting === undefined ? undefined : { awaiting: options.awaiting };
        },
      };
    };

    it('should let the harness settle the typed command after it was typed, for the model asked for', async () => {
      const settled: unknown[] = [];
      const repository = new FakeRuntimeRepository({ views: [CLAUDE_VIEW()] });
      const { subject, injector } = subjectWith({ repository, harness: asking(settled) });

      await subject.control('s1', MODEL, 'req-1');

      should(injector.delivered).deepEqual([['fy-s1', '/model claude-sonnet-5-5']]);
      should(settled).match([{ kind: 'inject', requestedModel: 'claude-sonnet-5-5' }]);
    });

    it('should ignore a harness that fails while settling: the switch was still typed', async () => {
      const settled: unknown[] = [];
      const repository = new FakeRuntimeRepository({ views: [CLAUDE_VIEW()] });
      const { subject } = subjectWith({ repository, harness: asking(settled, { reject: true }) });

      await subject.control('s1', MODEL, 'req-1');

      should(settled).have.length(1);
    });

    it('should report a confirm the harness left waiting as a failure, not as a done switch, and journal nothing', async () => {
      const repository = new FakeRuntimeRepository({ views: [CLAUDE_VIEW()] });
      const { subject } = subjectWith({
        repository,
        harness: asking([], { awaiting: 'a Switch model? confirm is waiting on the screen' }),
      });

      should(await refusal(subject.control('s1', MODEL, 'req-1'))).match({
        failure: 'failed',
        message: 'a Switch model? confirm is waiting on the screen',
      });
      should(repository.calls.filter(call => call.kind === 'journal')).have.length(0);
    });

    it("should NOT settle a command whose typing failed: no Submit of ours went, so a person's own confirm is never answered", async () => {
      const settled: unknown[] = [];
      const repository = new FakeRuntimeRepository({ views: [CLAUDE_VIEW()] });
      const injector = new FakeRuntimeInjector();
      injector.deliver = async () => {
        throw new Error('a prompt came up before Enter');
      };
      const { subject } = subjectWith({ repository, injector, harness: asking(settled) });

      should(await refusal(subject.control('s1', MODEL, 'req-1'))).match({ failure: 'failed' });
      should(settled).have.length(0);
    });

    it('should NOT settle a command the harness read as a model turn: it is refused and nothing is answered', async () => {
      const settled: unknown[] = [];
      const repository = new FakeRuntimeRepository({ views: [CLAUDE_VIEW()] });
      const injector = new FakeRuntimeInjector();
      injector.deliver = async () => 'turn-started';
      const { subject } = subjectWith({ repository, injector, harness: asking(settled) });

      should(await refusal(subject.control('s1', MODEL, 'req-1'))).match({ failure: 'failed' });
      should(settled).have.length(0);
    });
  });

  it('should journal a compact as its own command rather than as a model switch', async () => {
    // Arrange
    const repository = new FakeRuntimeRepository({ views: [CLAUDE_VIEW()] });
    const { subject } = subjectWith({ repository });

    // Act
    await subject.control('s1', COMPACT, 'req-1');

    // Assert
    should(repository.calls).match([
      { kind: 'journal', event: 'control.session_command', data: { harness: 'claude', command: 'compact' } },
    ]);
  });

  it('should claim nothing about a bare picker open, because the daemon made no choice', async () => {
    // Arrange
    const repository = new FakeRuntimeRepository({ views: [CODEX_VIEW()] });
    const { subject } = subjectWith({ repository });

    // Act
    await subject.control('s1', OPEN_PICKER, 'req-1');

    // Assert
    should(repository.calls).match([{ kind: 'journal', event: 'control.runtime_model', data: { picker: true } }]);
  });

  it('should refuse when the harness read a native command as a model turn', async () => {
    // Arrange
    const repository = new FakeRuntimeRepository({ views: [CLAUDE_VIEW()] });
    const injector = new FakeRuntimeInjector('turn-started');
    const { subject } = subjectWith({ repository, injector });

    // Act / Assert
    should(await refusal(subject.control('s1', EFFORT, 'req-1'))).match({
      failure: 'failed',
      message: /as a model turn instead of a native runtime control/u,
    });
  });

  it('should restate a delivery that threw', async () => {
    // Arrange
    const repository = new FakeRuntimeRepository({ views: [CLAUDE_VIEW()] });
    const injector = new FakeRuntimeInjector(new Error('the pane is gone'));
    const { subject } = subjectWith({ repository, injector });

    // Act / Assert
    should(await refusal(subject.control('s1', EFFORT, 'req-1'))).match({
      failure: 'failed',
      message: /the pane is gone/u,
    });
  });

  it('should refuse a model this wrapper may not switch to', async () => {
    // Arrange
    const repository = new FakeRuntimeRepository({ views: [CLAUDE_VIEW()] });
    const { subject } = subjectWith({ repository });

    // Act / Assert
    should(await refusal(subject.control('s1', { action: 'model', model: 'sonnet' }, 'req-1'))).match({
      failure: 'unsupported',
      message: /not available on wrapper claude-auto/u,
    });
  });
});

describe('a picker drive that failed part way', () => {
  const drivingCodex = (harness: HarnessQuirkService, picker: () => FakePickerTransport) => {
    const repository = new FakeRuntimeRepository({ views: [CODEX_VIEW(), CODEX_VIEW()] });
    const catalog = catalogCache(async () => [
      { value: 'gpt-5.6-codex', label: 'Codex', reasoningEfforts: [{ value: 'high' }, { value: 'max' }] },
    ]);
    return subjectWith({ repository, catalog, harness, picker });
  };

  it('should quarantine, journal, then stop — in that order, and durably before the stop', async () => {
    // A decision held only in memory is undone by the next restart, which is exactly when nobody is
    // watching. So a stop that also fails still leaves the input gates closed.
    // Arrange — the picker never opens, and cleanup cannot close it either.
    const { subject, repository, pane } = drivingCodex(harnessService('quarantined'), () => new FakePickerTransport());

    // Act
    const failure = await refusal(
      subject.control('s1', { action: 'model', model: 'gpt-5.6-codex', effort: 'max' }, 'req-1'),
    );

    // Assert
    should(repository.calls.map(call => call.kind)).deepEqual(['quarantine', 'journal']);
    should(repository.calls[0]).match({
      kind: 'quarantine',
      patch: { status: 'failed', health: 'crashed', promptReady: false, finishedAt: NOW },
    });
    should(repository.calls[1]).match({ kind: 'journal', event: 'session.codex_picker_quarantined' });
    should(pane.stopped).deepEqual(['fy-s1']);
    should(failure).match({ failure: 'failed' });
  });

  it('should still report when the stop ALSO failed', async () => {
    // Arrange
    const pane = new FakeRuntimePane({ alive: true, dead: false, promptReady: true }, new Error('tmux would not stop'));
    const repository = new FakeRuntimeRepository({ views: [CODEX_VIEW(), CODEX_VIEW()] });
    const catalog = catalogCache(async () => [
      { value: 'gpt-5.6-codex', label: 'Codex', reasoningEfforts: [{ value: 'high' }, { value: 'max' }] },
    ]);
    const { subject } = subjectWith({
      repository,
      catalog,
      pane,
      harness: harnessService('quarantined'),
      picker: () => new FakePickerTransport(),
    });

    // Act
    const failure = await refusal(
      subject.control('s1', { action: 'model', model: 'gpt-5.6-codex', effort: 'max' }, 'req-1'),
    );

    // Assert: the quarantine still landed, and the report survives the second failure.
    should(repository.calls.map(call => call.kind)).deepEqual(['quarantine', 'journal']);
    should(failure).match({ failure: 'failed' });
  });

  it('should NOT quarantine a drive the cleanup recovered from', async () => {
    // A picker that closed cleanly leaves a usable session; failing it is honest, quarantining is not.
    // Arrange
    const { subject, repository, pane } = drivingCodex(harnessService('recovered'), () => new FakePickerTransport());

    // Act
    const failure = await refusal(
      subject.control('s1', { action: 'model', model: 'gpt-5.6-codex', effort: 'max' }, 'req-1'),
    );

    // Assert
    should(repository.calls).be.empty();
    should(pane.stopped).be.empty();
    should(failure).match({ failure: 'failed' });
  });

  it('should merge only safe quarantine fields over a standing failed-stop verdict', () => {
    // Arrange
    const patch = {
      status: 'failed',
      health: 'crashed',
      promptReady: false,
      finishedAt: NOW,
      reason: 'picker recovery failed',
      needsHuman: 'run fy resume s1',
      needsHumanKind: CODEX_PICKER_QUARANTINE_KIND,
    } as const;

    // Act
    const protectedState = runtimeQuarantineState(
      {
        id: 's1',
        status: 'kill_failed',
        reason: 'operator stop: tmux refused',
        finishedAt: '2026-08-05T00:00:00.000Z',
        exitCode: 137,
      },
      patch,
    );
    const ordinaryState = runtimeQuarantineState({ id: 's1', status: 'running', reason: 'old' }, patch);

    // Assert
    should(protectedState).deepEqual({
      id: 's1',
      status: 'kill_failed',
      reason: 'operator stop: tmux refused',
      finishedAt: '2026-08-05T00:00:00.000Z',
      exitCode: 137,
      health: 'crashed',
      promptReady: false,
      needsHuman: 'run fy resume s1',
      needsHumanKind: CODEX_PICKER_QUARANTINE_KIND,
    });
    should(ordinaryState).containDeep({
      status: 'failed',
      reason: 'picker recovery failed',
      finishedAt: NOW,
      health: 'crashed',
      promptReady: false,
    });
  });
});

describe('a login with a model catalog (docs/model-catalog.md)', () => {
  it('should switch a Claude session to a typed id when its login takes any id', async () => {
    // Arrange
    const repository = new FakeRuntimeRepository({ views: [CLAUDE_VIEW(), CLAUDE_VIEW()] });
    const accounts = new FakeAccounts([
      account({ modelCatalog: { id: 'openrouter', label: 'OpenRouter', customIds: true } }),
    ]) as never;
    const { subject, injector } = subjectWith({ repository, accounts });

    // Act
    await subject.control('s1', { action: 'model', model: '~openai/gpt-sol-latest' }, 'req-1');

    // Assert
    should(injector.delivered).deepEqual([['fy-s1', '/model ~openai/gpt-sol-latest']]);
  });

  it("should give a Codex session's advertised models their catalog tier, and nothing when no account is found", async () => {
    // Arrange
    const repository = new FakeRuntimeRepository({ views: [CODEX_VIEW(), CODEX_VIEW()] });
    const catalog = catalogCache(async () => [{ value: 'gpt-6.1-sol', label: 'sol', reasoningEfforts: [] }]);
    const described = new FakeAccounts([
      account({
        agent: 'codex-auto',
        models: [{ id: 'gpt-6.1-sol', displayName: 'GPT-6.1 Sol', tier: 'balanced', available: true }],
        modelCatalog: { id: 'openai', label: 'OpenAI', customIds: false },
      }),
    ]) as never;
    const broken = new FakeAccounts(new Error('manifest unreadable')) as never;

    // Act
    const answer = await subjectWith({ repository, catalog, accounts: described }).subject.models('s1');
    const plain = await subjectWith({ repository, catalog, accounts: broken }).subject.models('s1');

    // Assert
    should(answer.choices[0]).match({ label: 'GPT-6.1 Sol', tier: 'balanced' });
    should(answer.catalog?.id).equal('openai');
    should(plain.choices[0]).deepEqual({ value: 'gpt-6.1-sol', label: 'sol', reasoningEfforts: [] });
  });
});

describe('switching fast mode', () => {
  const opus = () =>
    new FakeAccounts([
      account({
        agent: 'claude-auto',
        defaultModel: 'claude-opus-5-5',
        models: [
          { id: 'claude-opus-5-5', displayName: 'Opus 5.5', available: true },
          { id: 'claude-sonnet-5-5', displayName: 'Sonnet 5.5', available: true },
        ],
      }),
    ]) as never;

  it('should type the named state into a Claude session on a model that has it, and journal what was asked', async () => {
    // Arrange
    const repository = new FakeRuntimeRepository({
      views: [CLAUDE_VIEW({ observedModel: 'claude-opus-5-5' }), CLAUDE_VIEW({ observedFast: true })],
    });
    const { subject, injector } = subjectWith({ repository, accounts: opus() });

    // Act
    const view = await subject.control('s1', { action: 'fast', fast: true }, 'req-1');

    // Assert
    should(injector.delivered).deepEqual([['fy-s1', '/fast on']]);
    should(view.state.observedFast).equal(true);
    should(repository.calls).match([
      { kind: 'journal', event: 'control.runtime_model', data: { harness: 'claude', requestedFast: true } },
    ]);
  });

  it('should refuse a Claude model with no fast mode before a key is pressed, and leave the id unspent', async () => {
    // Arrange
    const repository = new FakeRuntimeRepository({ views: [CLAUDE_VIEW({ observedModel: 'claude-sonnet-5-5' })] });
    const { subject, injector, effects } = subjectWith({ repository, accounts: opus() });

    // Act
    const refused = await refusal(subject.control('s1', { action: 'fast', fast: true }, 'req-1'));

    // Assert
    should(refused).match({ failure: 'unsupported', message: 'Sonnet 5.5 has no fast mode' });
    should(injector.delivered).deepEqual([]);
    should(await effects.inspect({ sessionId: 's1' as never, effectId: 'runtime:req-1' }, 'x')).equal('unclaimed');
  });

  it('should flip a Codex session with a bare /fast only when the state differs, from what the harness reported', async () => {
    // Arrange — the harness itself reported fast ON, so turning it OFF is a flip.
    const repository = new FakeRuntimeRepository({
      views: [
        CODEX_VIEW({ observedModel: 'gpt-6-sol', observedFast: true }),
        CODEX_VIEW({ observedModel: 'gpt-6-sol', observedFast: true }),
      ],
    });
    const catalog = catalogCache(async () => [
      { value: 'gpt-6-sol', label: 'GPT-6-Sol', reasoningEfforts: [], fast: true, fastDefault: true },
    ]);
    const { subject, injector } = subjectWith({ repository, catalog });

    // Act
    await subject.control('s1', { action: 'fast', fast: false }, 'req-1');

    // Assert
    should(injector.delivered).deepEqual([['fy-s1', '/fast']]);
  });

  it('should type nothing and spend nothing when a Codex session is already as asked', async () => {
    // Arrange — the harness itself reported it on.
    const repository = new FakeRuntimeRepository({
      views: [CODEX_VIEW({ observedModel: 'gpt-6-astra', observedFast: true }), CODEX_VIEW({ observedFast: true })],
    });
    const catalog = catalogCache(async () => [
      { value: 'gpt-6-astra', label: 'GPT-6-Astra', reasoningEfforts: [], fast: true },
    ]);
    const { subject, injector, effects } = subjectWith({ repository, catalog });

    // Act
    const view = await subject.control('s1', { action: 'fast', fast: true }, 'req-1');

    // Assert
    should(injector.delivered).deepEqual([]);
    should(view.state.observedFast).equal(true);
    should(repository.calls).deepEqual([]);
    should(await effects.inspect({ sessionId: 's1' as never, effectId: 'runtime:req-1' }, 'x')).equal('unclaimed');
  });

  it('should refuse a Codex model whose service tiers do not include fast, naming it by its label', async () => {
    // Arrange
    const repository = new FakeRuntimeRepository({ views: [CODEX_VIEW({ observedModel: 'gpt-daybreak' })] });
    const catalog = catalogCache(async () => [
      { value: 'gpt-daybreak', label: 'Daybreak Blue', reasoningEfforts: [], fast: false },
    ]);
    const { subject, injector } = subjectWith({ repository, catalog });

    // Act
    const refused = await refusal(subject.control('s1', { action: 'fast', fast: true }, 'req-1'));

    // Assert
    should(refused).match({ failure: 'unsupported', message: 'Daybreak Blue has no fast mode' });
    should(injector.delivered).deepEqual([]);
  });

  it('should refuse a flip it cannot place when the model is not in the catalog and nothing was reported', async () => {
    // Arrange
    const repository = new FakeRuntimeRepository({ views: [CODEX_VIEW()] });
    const catalog = catalogCache(async () => [{ value: 'other', label: 'Other', reasoningEfforts: [] }]);
    const { subject, injector } = subjectWith({ repository, catalog });

    // Act
    const refused = await refusal(subject.control('s1', { action: 'fast', fast: true }, 'req-1'));

    // Assert
    should(refused).match({ failure: 'unsupported', message: /not known yet/u });
    should(injector.delivered).deepEqual([]);
  });

  it('should refuse when the catalog cannot be read, rather than type at a model that might not have it', async () => {
    // Arrange
    const repository = new FakeRuntimeRepository({ views: [CODEX_VIEW({ observedModel: 'gpt-6-sol' })] });
    const catalog = catalogCache(async () => {
      throw new Error('app-server would not start');
    });
    const { subject, injector } = subjectWith({ repository, catalog });

    // Act
    const refused = await refusal(subject.control('s1', { action: 'fast', fast: true }, 'req-1'));

    // Assert
    should(refused.failure).equal('catalog_unavailable');
    should(injector.delivered).deepEqual([]);
  });
});

describe('checking a control without touching the pane', () => {
  const opus = () =>
    new FakeAccounts([
      account({
        agent: 'claude-auto',
        defaultModel: 'claude-opus-5-5',
        models: [
          { id: 'claude-opus-5-5', displayName: 'Opus 5.5', available: true },
          { id: 'claude-sonnet-5-5', displayName: 'Sonnet 5.5', available: true },
        ],
      }),
    ]) as never;

  it('should say nothing for a control the harness can express, and touch neither the pane nor the id', async () => {
    // Arrange
    const repository = new FakeRuntimeRepository({ views: [CLAUDE_VIEW({ observedModel: 'claude-opus-5-5' })] });
    const pane = new FakeRuntimePane({ alive: true, dead: false, promptReady: false });
    const { subject, injector, effects } = subjectWith({ repository, pane, accounts: opus() });

    // Act
    await subject.check('s1', { action: 'fast', fast: true });

    // Assert
    should(injector.delivered).deepEqual([]);
    should(repository.calls).be.empty();
    should(await effects.inspect({ sessionId: 's1' as never, effectId: 'runtime:req-1' }, 'x')).equal('unclaimed');
  });

  it("should refuse what the harness cannot express, in the harness's own words", async () => {
    // Arrange
    const repository = new FakeRuntimeRepository({ views: [CLAUDE_VIEW({ observedModel: 'claude-sonnet-5-5' })] });
    const { subject } = subjectWith({ repository, accounts: opus() });

    // Act / Assert
    should(await refusal(subject.check('s1', { action: 'fast', fast: true }))).match({
      failure: 'unsupported',
      message: 'Sonnet 5.5 has no fast mode',
    });
    should(await refusal(subject.check('s1', { action: 'model', model: 'sonnet' }))).match({
      failure: 'unsupported',
      message: /not available on wrapper claude-auto/u,
    });
  });

  it('should refuse a session that is not running, as a control would', async () => {
    // Arrange
    const repository = new FakeRuntimeRepository({ views: [CLAUDE_VIEW({ status: 'completed' })] });
    const { subject } = subjectWith({ repository });

    // Act / Assert
    should(await refusal(subject.check('s1', EFFORT))).match({
      failure: 'refused',
      message: /requires a running session/u,
    });
  });

  it('should accept a compact, which is not a switch and has no plan to check', async () => {
    // Arrange
    const { subject } = subjectWith();

    // Act / Assert
    await subject.check('s1', COMPACT);
  });

  it('should name a reference that is not a session before anything else', async () => {
    // Arrange
    const { subject } = subjectWith();

    // Act / Assert
    should(await refusal(subject.check('!nope', EFFORT))).match({ failure: 'invalid' });
  });
});

/**
 * "OFF MUST NEVER TURN IT ON" (review round 10, #3). Codex's `/fast` FLIPS the tier and the control never sees the new one,
 * so a toggle is decided only from a tier the harness reported AFTER the last toggle. The durable marker that says when the
 * last toggle was typed (`fastSwitchedAt`) is written inside the session's fence, BEFORE the id is spent and BEFORE the key.
 */
describe('toggling Codex fast mode only from a tier observed after the last toggle', () => {
  const ASTRA = [{ value: 'gpt-6-astra', label: 'GPT-6-Astra', reasoningEfforts: [], fast: true }];
  const OBSERVED_BEFORE_NOW = '2026-08-05T00:00:00.000Z';
  const OBSERVED_AFTER_NOW = '2026-08-07T00:00:00.000Z';

  /** A repository whose view carries the marker once it was written, and whose every write lands in one shared order. */
  class MarkingRepository extends FakeRuntimeRepository {
    switchedAt: string | undefined;
    failMarker = false;
    state: Record<string, unknown> = {
      observedModel: 'gpt-6-astra',
      observedFast: true,
      observedModelAt: OBSERVED_BEFORE_NOW,
    };

    constructor(readonly order: string[]) {
      super();
    }

    override async view(): Promise<SessionView | undefined> {
      return CODEX_VIEW({
        ...this.state,
        ...(this.switchedAt === undefined ? {} : { fastSwitchedAt: this.switchedAt }),
      });
    }

    override async markFastSwitched(_id: unknown, at: string): Promise<void> {
      this.order.push('marker');
      if (this.failMarker) throw new Error('the state document is not writable');
      this.switchedAt = at;
    }
  }

  const rig = () => {
    const order: string[] = [];
    const repository = new MarkingRepository(order);
    const injector = new FakeRuntimeInjector('handled-local', () => order.push('inject'));
    const { subject, effects } = subjectWith({
      repository,
      injector,
      catalog: catalogCache(async () => ASTRA),
    });
    return { order, repository, injector, subject, effects };
  };

  it('should write the marker BEFORE the key is typed, then type exactly one /fast', async () => {
    // Arrange — fast was observed ON after the last (never) toggle, so OFF is a flip.
    const { subject, injector, order } = rig();

    // Act
    await subject.control('s1', { action: 'fast', fast: false }, 'req-1');

    // Assert
    should(order).deepEqual(['marker', 'inject']);
    should(injector.delivered).deepEqual([['fy-s1', '/fast']]);
  });

  it('should write the marker before the id is spent', async () => {
    // Arrange — the marker write fails, so the id must stay unspent as well as the pane untouched.
    const { subject, repository, effects } = rig();
    repository.failMarker = true;

    // Act
    await subject.control('s1', { action: 'fast', fast: false }, 'req-1').catch(() => undefined);

    // Assert
    should(await effects.inspect({ sessionId: 's1' as never, effectId: 'runtime:req-1' }, 'x')).equal('unclaimed');
  });

  it('should type nothing when the marker cannot be written', async () => {
    // Arrange
    const { subject, repository, injector } = rig();
    repository.failMarker = true;

    // Act
    const failed = await refusal(subject.control('s1', { action: 'fast', fast: false }, 'req-1'));

    // Assert
    should(failed.failure).equal('failed');
    should(injector.delivered).deepEqual([]);
  });

  it('should refuse an immediate second off: the tier was not observed after the toggle, so exactly one /fast is typed', async () => {
    // Arrange
    const { subject, injector } = rig();
    await subject.control('s1', { action: 'fast', fast: false }, 'req-1');

    // Act — the same stale observation (fast ON, seen before the toggle) would flip it back ON.
    const refused = await refusal(subject.control('s1', { action: 'fast', fast: false }, 'req-2'));

    // Assert
    should(refused).match({ failure: 'unsupported', message: /not known yet/u });
    should(injector.delivered).deepEqual([['fy-s1', '/fast']]);
  });

  it('should treat off as unchanged, typing nothing, once Codex reports the tier after the toggle', async () => {
    // Arrange
    const { subject, repository, injector } = rig();
    await subject.control('s1', { action: 'fast', fast: false }, 'req-1');
    repository.state = { observedModel: 'gpt-6-astra', observedFast: false, observedModelAt: OBSERVED_AFTER_NOW };

    // Act
    await subject.control('s1', { action: 'fast', fast: false }, 'req-2');

    // Assert
    should(injector.delivered).deepEqual([['fy-s1', '/fast']]);
  });

  it('should journal a Codex fast toggle as unconfirmed: delivered, never claimed', async () => {
    // Arrange
    const { subject, repository } = rig();

    // Act
    await subject.control('s1', { action: 'fast', fast: false }, 'req-1');

    // Assert
    should(repository.calls).match([
      { kind: 'journal', event: 'control.runtime_model', data: { requestedFast: false, unconfirmed: true } },
    ]);
  });
});

describe('the toggle marker as a state document change', () => {
  it('should add the instant and keep every other field, and write a document that was not an object as just the marker', () => {
    should(fastSwitchedState({ id: 's1', status: 'running' }, NOW)).deepEqual({
      id: 's1',
      status: 'running',
      fastSwitchedAt: NOW,
    });
    should(fastSwitchedState(null, NOW)).deepEqual({ fastSwitchedAt: NOW });
  });
});
