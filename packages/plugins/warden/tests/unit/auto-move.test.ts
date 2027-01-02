import { describe, it } from 'bun:test';
import { DEFAULT_WARDEN_CONFIG, type WardenConfig } from '../../daemon/lib/protocol.ts';
import should from 'should';
import {
  readableTried,
  autoMoveHoldKey,
  chooseFailoverTarget,
  chooseMoveTarget,
  EMPTY_AUTO_MOVE_MEMORY,
  headroomRefusal,
  noFreshReading,
  movesInLastHour,
  moveTriggers,
  providerOf,
  pruneAutoMoveMemory,
  rankMoveTargets,
  parseAutoMoveMemory,
  rateLimitedSubjects,
  recordMove,
  subjectOf,
  triedLine,
} from '../../daemon/lib/auto-move.ts';
import type { WardenSessionView } from '../../daemon/lib/types.ts';
import { runtimeRefusal } from '../../daemon/lib/foreign-pack.ts';
import { credential, facts, runtime, tool } from '../support/pack.ts';

const NOW = Date.parse('2026-11-01T12:00:00.000Z');
const iso = (ms: number): string => new Date(ms).toISOString();

const config = (changes: Partial<WardenConfig['autoMove']> = {}, enabled = true): WardenConfig => ({
  ...DEFAULT_WARDEN_CONFIG,
  enabled,
  autoMove: { ...DEFAULT_WARDEN_CONFIG.autoMove, enabled: true, ...changes },
});

function session(id: string, overrides: Partial<WardenSessionView['config']> = {}, status = 'rate_limited') {
  return {
    config: { id, mode: 'auto', agent: 'claude-a-wrapper', harness: 'claude', model: 'exact-model', ...overrides },
    state: { status },
    hasLiveMonitor: true,
  } as WardenSessionView;
}

describe('moveTriggers', () => {
  it('should answer no trigger while the Warden or moving is off', () => {
    // Act
    const wardenOff = moveTriggers(config({}, false));
    const movingOff = moveTriggers(config({ enabled: false }));
    const on = moveTriggers(config({ when: ['budget_exceeded'] }));

    // Assert
    should([...wardenOff]).deepEqual([]);
    should([...movingOff]).deepEqual([]);
    should([...on]).deepEqual(['budget_exceeded']);
  });
});

describe('rateLimitedSubjects', () => {
  it('should take only live rate-limited ferrets, never a warden or one with no recorded login', () => {
    // Arrange
    const fleet = [
      session('limited'),
      session('running', {}, 'running'),
      session('warden', { label: 'fleet-warden' }),
      session('spawned-by-warden', { wardenLineage: true }),
      session('no-login', { agent: undefined }),
    ];

    // Act
    const subjects = rateLimitedSubjects(fleet, config());

    // Assert
    should(subjects).deepEqual([
      {
        id: 'limited',
        agent: 'claude-a-wrapper',
        harness: 'claude',
        model: 'exact-model',
        mode: 'auto',
        trigger: 'rate_limited',
      },
    ]);
  });

  it('should carry the reset time the limit shows, and none that is unset, zero or not a number', () => {
    // Arrange
    const at = (quota: { resetAt?: number } | undefined) =>
      ({
        ...session('limited'),
        state: { status: 'rate_limited', ...(quota === undefined ? {} : { quota }) },
      }) as WardenSessionView;

    // Act
    const known = subjectOf(at({ resetAt: NOW + 60_000 }), 'rate_limited');
    const none = [undefined, {}, { resetAt: 0 }, { resetAt: Number.NaN }].map(quota =>
      subjectOf(at(quota), 'rate_limited'),
    );

    // Assert
    should(known?.resetAt).equal(NOW + 60_000);
    for (const subject of none) should(subject).not.have.property('resetAt');
  });

  it('should take none when rate limits are not a trigger', () => {
    // Act
    const subjects = rateLimitedSubjects([session('limited')], config({ when: ['budget_exceeded'] }));

    // Assert
    should(subjects).deepEqual([]);
  });

  it('should preserve the recorded model in every move subject', () => {
    const view = session('limited', { model: 'exact-model' });
    should(subjectOf(view, 'rate_limited')?.model).equal('exact-model');
  });
});

describe('same-model move targets', () => {
  const source = { agent: 'claude-a-wrapper', harness: 'claude' as const, model: 'exact-model' };
  const input = {
    source,
    facts: facts({
      runtimes: [
        runtime('claude-a'),
        runtime('claude-b', {
          modelSet: { source: 'model-set', models: [{ id: 'other-model', available: true }] },
        }),
        runtime('claude-c', {
          modelSet: { source: 'model-set', models: [{ id: 'exact-model', available: true }] },
        }),
      ],
      credentials: ['a', 'b', 'c'].map(id => credential(`claude-${id}-login`)),
      tools: [tool('claude', true)],
    }),
    targets: [],
    minHeadroomPercent: 0,
  };

  it('should skip another model even when its login was explicitly named', () => {
    const choice = chooseMoveTarget({ ...input, targets: ['claude-b'] });
    should(choice.kind).equal('none');
    should(choice.tried[0]?.why).containEql('does not offer exact-model');
  });

  it('should choose a same-model login and refuse a verdict naming another model', () => {
    for (const choice of [chooseMoveTarget(input), chooseFailoverTarget({ ...input, named: 'claude-b' })]) {
      should(choice.kind).equal('chosen');
      should(choice.kind === 'chosen' ? choice.runtime.name : undefined).equal('claude-c');
    }
  });
});

describe('a login offers the model only on positive evidence', () => {
  const pick = (runtimes: ReturnType<typeof runtime>[], model: string | undefined) =>
    chooseMoveTarget({
      source: { agent: 'claude-a-wrapper', harness: 'claude', ...(model === undefined ? {} : { model }) },
      facts: facts({
        runtimes: [runtime('claude-a'), ...runtimes],
        credentials: ['a', 'b'].map(id => credential(`claude-${id}-login`)),
        tools: [tool('claude', true)],
      }),
      targets: [],
      minHeadroomPercent: 0,
    });
  const listing = (id: string, available: boolean) =>
    ({
      modelSet: { source: 'model-set', models: [{ id, available }] },
    }) as const;

  it('should refuse every login while the model the ferret runs on is not known', () => {
    const choice = pick([runtime('claude-b')], undefined);
    should(choice.kind).equal('none');
    should(choice.tried[0]?.why).containEql('is not known');
  });

  it('should refuse a row that is listed but not available', () => {
    const choice = pick([runtime('claude-b', listing('exact-model', false))], 'exact-model');
    should(choice.kind).equal('none');
  });

  it('should not take customIds, or an unlisted id, for evidence', () => {
    const custom = runtime('claude-b', {
      catalogId: 'zai',
      customIds: true,
      choices: [{ id: 'other', label: 'other', efforts: [], available: true }],
    });
    should(pick([custom], 'exact-model').kind).equal('none');
    should(pick([runtime('claude-b', { modelSet: { source: 'harness-default' } })], 'exact-model').kind).equal('none');
  });

  it('should match the exact id, so a [1m] variant is not its plain model', () => {
    should(pick([runtime('claude-b', listing('opus', true))], 'opus[1m]').kind).equal('none');
    should(pick([runtime('claude-b', listing('opus[1m]', true))], 'opus[1m]').kind).equal('chosen');
    should(
      pick(
        [
          runtime('claude-b', {
            catalogId: 'anthropic',
            choices: [{ id: 'opus[1m]', label: 'Opus 1M', efforts: [], available: true }],
          }),
        ],
        'opus[1m]',
      ).kind,
    ).equal('chosen');
  });

  for (const customIds of [false, true]) {
    it(`should require exact, available catalog evidence with customIds=${customIds}`, () => {
      const catalog = (id: string, available: boolean) =>
        runtime('claude-b', {
          catalogId: 'anthropic',
          customIds,
          choices: [{ id, label: id, efforts: ['high'], available }],
        });
      should(pick([catalog('exact-model', false)], 'exact-model').kind).equal('none');
      should(pick([catalog('exact-model', true)], 'exact-model').kind).equal('chosen');
      should(pick([catalog('opus', true)], 'opus[1m]').kind).equal('none');
      should(pick([catalog('opus[1m]', false)], 'opus[1m]').kind).equal('none');
      should(pick([catalog('opus[1m]', true)], 'opus[1m]').kind).equal('chosen');
    });
  }
});

describe('providerOf', () => {
  it('should read a catalog as its provider, a native login as its harness provider, and nothing else as shared', () => {
    // Act
    const catalogued = providerOf(
      runtime('glm', {
        catalogId: 'zai',
        choices: [{ id: 'exact-model', label: 'Exact model', efforts: [], available: true }],
      }),
    );
    const nativeClaude = providerOf(runtime('claude-a'));
    const nativeCodex = providerOf(runtime('codex-a', { harness: 'codex' }));
    const handMade = providerOf(runtime('proxy', { credential: { id: 'proxy-login', store: 'environment' } }));

    // Assert
    should(catalogued).equal('zai');
    should(nativeClaude).equal('anthropic');
    should(nativeCodex).equal('openai');
    should(handMade).equal('login:proxy-login');
  });
});

describe('chooseMoveTarget', () => {
  const claudeTool = tool('claude', true);
  const source = { agent: 'claude-a-wrapper', harness: 'claude' as const, model: 'exact-model' };
  const exhausted = credential('claude-a-login', {
    usage: { fiveHour: { usedPercent: 100, resetsAt: iso(NOW + 3_600_000) }, weekly: {} },
  });

  it('should pick the ready login of the same harness and provider with the most headroom', () => {
    // Arrange
    const known = facts({
      runtimes: [
        runtime('claude-a'),
        runtime('claude-b'),
        runtime('claude-c'),
        runtime('codex-a', { harness: 'codex' }),
        runtime('glm', {
          catalogId: 'zai',
          choices: [{ id: 'exact-model', label: 'Exact model', efforts: [], available: true }],
        }),
      ],
      credentials: [
        exhausted,
        credential('claude-b-login', { usage: { fiveHour: { usedPercent: 70 }, weekly: {} } }),
        credential('claude-c-login', { usage: { fiveHour: { usedPercent: 10 }, weekly: {} } }),
        credential('glm-login'),
      ],
      tools: [claudeTool],
      now: iso(NOW),
    });

    // Act
    const choice = chooseMoveTarget({ source, facts: known, targets: [], minHeadroomPercent: 20 });

    // Assert
    should(choice.kind).equal('chosen');
    should(choice.kind === 'chosen' ? choice.runtime.name : undefined).equal('claude-c');
    should(choice.tried).deepEqual([
      { runtime: 'glm', why: 'another provider (zai), which only a named target may reach' },
    ]);
  });

  it('should never pick a login that is switched off, over its budget, or out of quota, and say why for each', () => {
    // Arrange
    const known = facts({
      runtimes: [
        runtime('claude-a'),
        runtime('claude-off', { disabled: { source: 'runtime' }, launch: { available: false, reason: 'disabled' } }),
        runtime('claude-spent'),
        runtime('claude-held'),
      ],
      credentials: [
        exhausted,
        credential('claude-off-login'),
        credential('claude-spent-login', {
          usage: { fiveHour: { usedPercent: 100, resetsAt: iso(NOW + 3_600_000) }, weekly: {} },
        }),
        credential('claude-held-login', {
          budget: {
            level: 'over_trigger',
            daily: { level: 'over_trigger', spentUsd: 41.2, trigger: 40, resetsAt: '2026-11-02T00:00:00.000Z' },
          } as never,
        }),
      ],
      tools: [claudeTool],
      now: iso(NOW),
    });

    // Act
    const choice = chooseMoveTarget({ source, facts: known, targets: [], minHeadroomPercent: 20 });

    // Assert
    should(choice.kind).equal('none');
    should(choice.tried.map(entry => entry.runtime)).deepEqual(['claude-off', 'claude-spent', 'claude-held']);
    should(choice.tried[0]?.why).match(/disabled/);
    should(choice.tried[1]?.why).match(/out of quota|100%/);
    should(choice.tried[2]?.why).match(/daily trigger/);
  });

  it('should never move a ferret onto another runtime of the same login, which is the one out of quota', () => {
    // Arrange
    const known = facts({
      runtimes: [
        runtime('claude-a'),
        runtime('claude-a2', { credential: { id: 'claude-a-login', store: 'ferretry' } }),
      ],
      credentials: [credential('claude-a-login')],
      tools: [claudeTool],
    });

    // Act
    const choice = chooseMoveTarget({ source, facts: known, targets: [], minHeadroomPercent: 20 });

    // Assert
    should(choice).deepEqual({
      kind: 'none',
      tried: [{ runtime: 'claude-a2', why: 'it shares the login claude-a-login' }],
    });
  });

  it("should never take a second runtime on the computer's own sign-in as a way out of the first: the sign-in is one login for both", () => {
    // Arrange: two runtimes of one machine sign-in (no login record, the credential id is the harness's own key)
    const own = { id: 'claude-host', store: 'host' } as const;
    const known = facts({
      runtimes: [runtime('claude-a', { credential: own }), runtime('claude-a2', { credential: own })],
      credentials: [],
      tools: [claudeTool],
    });

    // Act
    const choice = chooseMoveTarget({ source, facts: known, targets: [], minHeadroomPercent: 20 });

    // Assert
    should(choice).deepEqual({
      kind: 'none',
      tried: [{ runtime: 'claude-a2', why: 'it shares the login claude-host' }],
    });
  });

  it("should follow the owner's list in order, crossing provider only for a login it names", () => {
    // Arrange
    const known = facts({
      runtimes: [
        runtime('claude-a'),
        runtime('claude-b'),
        runtime('glm', {
          catalogId: 'zai',
          choices: [{ id: 'exact-model', label: 'Exact model', efforts: [], available: true }],
        }),
      ],
      credentials: [
        credential('claude-a-login'),
        credential('claude-b-login', { usage: { fiveHour: { usedPercent: 1 }, weekly: {} } }),
        credential('glm-login', { usage: { fiveHour: { usedPercent: 5 }, weekly: {} } }),
      ],
      tools: [claudeTool],
    });

    // Act
    const choice = chooseMoveTarget({
      source,
      facts: known,
      targets: ['missing', 'glm', 'claude-b'],
      minHeadroomPercent: 20,
    });

    // Assert
    should(choice.kind === 'chosen' ? choice.runtime.name : undefined).equal('glm');
    should(choice.tried).deepEqual([{ runtime: 'missing', why: 'there is no runtime by that name on this machine' }]);
  });

  it('should never choose a login outside a non-empty list, whatever room the others have (work logins, both harnesses)', () => {
    // Arrange: personal logins are tight; the work logins are nearly empty.
    const tight = { usage: { fiveHour: { usedPercent: 90 }, weekly: {} } };
    const empty = { usage: { fiveHour: { usedPercent: 1 }, weekly: {} } };
    const claude = facts({
      runtimes: [runtime('claude-a'), runtime('personal-a'), runtime('claude-office')],
      credentials: [
        credential('claude-a-login'),
        credential('personal-a-login', tight),
        credential('claude-office-login', empty),
      ],
      tools: [claudeTool],
    });
    const codex = facts({
      runtimes: [
        runtime('codex-a', { harness: 'codex' }),
        runtime('codex-personal', { harness: 'codex' }),
        runtime('codex-loai', { harness: 'codex' }),
      ],
      credentials: [
        credential('codex-a-login', { harness: 'codex' }),
        credential('codex-personal-login', { harness: 'codex', ...tight }),
        credential('codex-loai-login', { harness: 'codex', ...empty }),
      ],
      tools: [tool('codex', true)],
    });

    // Act
    const anyClaude = chooseMoveTarget({ source, facts: claude, targets: [], minHeadroomPercent: 5 });
    const listedClaude = rankMoveTargets({ source, facts: claude, targets: ['personal-a'], minHeadroomPercent: 5 });
    const tightClaude = rankMoveTargets({ source, facts: claude, targets: ['personal-a'], minHeadroomPercent: 20 });
    const listedCodex = rankMoveTargets({
      source: { agent: 'codex-a-wrapper', harness: 'codex', model: 'exact-model' },
      facts: codex,
      targets: ['codex-personal'],
      minHeadroomPercent: 20,
    });
    const verdict = chooseFailoverTarget({
      source,
      facts: claude,
      targets: ['personal-a'],
      minHeadroomPercent: 5,
      named: 'claude-office',
    });

    // Assert: unlisted, the work login wins; listed, it is never even a candidate
    should(anyClaude.kind === 'chosen' ? anyClaude.runtime.name : undefined).equal('claude-office');
    should(listedClaude.ready.map(entry => entry.name)).deepEqual(['personal-a']);
    should(listedClaude.tried).deepEqual([]);
    should(tightClaude.ready).deepEqual([]);
    should(tightClaude.tried.map(entry => entry.runtime)).deepEqual(['personal-a']);
    should(listedCodex.ready).deepEqual([]);
    should(listedCodex.tried.map(entry => entry.runtime)).deepEqual(['codex-personal']);
    should(verdict.kind === 'chosen' ? verdict.runtime.name : undefined).equal('personal-a');
    should(verdict.tried[0]).match({
      runtime: 'claude-office',
      why: 'it is not in the autoMove.targets the owner set',
    });
  });

  it('should refuse a named login of another harness', () => {
    // Arrange
    const known = facts({
      runtimes: [runtime('claude-a'), runtime('codex-a', { harness: 'codex' })],
      credentials: [credential('claude-a-login'), credential('codex-a-login', { harness: 'codex' })],
      tools: [claudeTool, tool('codex', true)],
    });

    // Act
    const choice = chooseMoveTarget({ source, facts: known, targets: ['codex-a'], minHeadroomPercent: 20 });

    // Assert
    should(choice).deepEqual({ kind: 'none', tried: [{ runtime: 'codex-a', why: 'it runs codex, not claude' }] });
  });

  it('should refuse every target, named ones too, when the login the ferret is on is not a runtime here', () => {
    // Arrange
    const known = facts({ runtimes: [runtime('claude-b')], credentials: [credential('claude-b-login')] });
    const expected = {
      kind: 'none',
      tried: [{ runtime: 'gone', why: 'it is not a runtime on this machine, so its login and provider are unknown' }],
    };

    // Act
    const any = chooseMoveTarget({
      source: { agent: 'gone', harness: 'claude', model: 'exact-model' },
      facts: known,
      targets: [],
      minHeadroomPercent: 20,
    });
    const named = chooseMoveTarget({
      source: { agent: 'gone', harness: 'claude', model: 'exact-model' },
      facts: known,
      targets: ['claude-b'],
      minHeadroomPercent: 20,
    });

    // Assert
    should(any).deepEqual(expected);
    should(named).deepEqual(expected);
  });
});

describe('the headroom floor', () => {
  const claudeTool = tool('claude', true);
  const source = { agent: 'claude-a-wrapper', harness: 'claude' as const, model: 'exact-model' };
  const used = (percent: number) => ({ usage: { fiveHour: { usedPercent: percent }, weekly: {} } });
  const known = facts({
    runtimes: [runtime('claude-a'), runtime('claude-b'), runtime('claude-c'), runtime('claude-d')],
    credentials: [
      credential('claude-a-login', used(100)),
      credential('claude-b-login', used(85)),
      credential('claude-c-login', used(60)),
      credential('claude-d-login'),
    ],
    tools: [claudeTool],
    now: iso(NOW),
  });

  it('should turn a login below the floor away with the share it has left, and rank the others', () => {
    // Act
    const { ready, tried } = rankMoveTargets({ source, facts: known, targets: [], minHeadroomPercent: 20 });

    // Assert
    should(ready.map(entry => entry.name)).deepEqual(['claude-c', 'claude-d']);
    should(tried).have.length(1);
    should(tried[0]?.runtime).equal('claude-b');
    should(tried[0]?.why).match(/^only 15% is left \(.*\), under the 20% the Warden settings require/);
    should(tried[0]?.why).match(/autoMove\.minHeadroomPercent/);
  });

  it('should have no floor at 0, and not hold a login with no fresh reading to one', () => {
    // Act
    const none = rankMoveTargets({ source, facts: known, targets: [], minHeadroomPercent: 0 });
    const unmeasured = headroomRefusal(runtime('claude-d'), known, 90);
    const low = headroomRefusal(runtime('claude-b'), known, 16);
    const enough = headroomRefusal(runtime('claude-b'), known, 15);

    // Assert
    should(none.ready.map(entry => entry.name)).deepEqual(['claude-c', 'claude-b', 'claude-d']);
    should(unmeasured).equal(undefined);
    should(low).match(/^only 15% is left/);
    should(enough).equal(undefined);
  });

  it('should refuse a named login below the floor too', () => {
    // Act
    const choice = chooseMoveTarget({ source, facts: known, targets: ['claude-b'], minHeadroomPercent: 20 });

    // Assert
    should(choice.kind).equal('none');
    should(choice.tried[0]?.why).match(/^only 15% is left/);
  });
});

describe('chooseFailoverTarget', () => {
  const claudeTool = tool('claude', true);
  const source = { agent: 'claude-a-wrapper', harness: 'claude' as const, model: 'exact-model' };
  const used = (percent: number) => ({ usage: { fiveHour: { usedPercent: percent }, weekly: {} } });
  const known = facts({
    runtimes: [
      runtime('claude-a'),
      runtime('claude-b'),
      runtime('claude-c'),
      runtime('claude-spent'),
      runtime('glm', {
        catalogId: 'zai',
        choices: [{ id: 'exact-model', label: 'Exact model', efforts: [], available: true }],
      }),
    ],
    credentials: [
      credential('claude-a-login', used(100)),
      credential('claude-b-login', used(10)),
      credential('claude-c-login', used(50)),
      credential('claude-spent-login', used(100)),
      credential('glm-login'),
    ],
    tools: [claudeTool],
    now: iso(NOW),
  });
  const choose = (named: string, targets: readonly string[] = []) =>
    chooseFailoverTarget({ source, facts: known, targets, minHeadroomPercent: 20, named });

  it('should take the login the verdict named when the rules allow it', () => {
    // Act
    const choice = choose('claude-c');

    // Assert
    should(choice.kind === 'chosen' ? choice.runtime.name : undefined).equal('claude-c');
    should(choice.kind === 'chosen' ? choice.refusedNamed : 'none').equal(undefined);
  });

  it('should fall back to the best login when the named one has no quota, and say what was refused', () => {
    // Act
    const choice = choose('claude-spent');

    // Assert
    should(choice.kind === 'chosen' ? choice.runtime.name : undefined).equal('claude-b');
    should(choice.kind === 'chosen' ? choice.refusedNamed?.runtime : undefined).equal('claude-spent');
    should(choice.tried[0]?.runtime).equal('claude-spent');
    should(choice.tried.filter(entry => entry.runtime === 'claude-spent')).have.length(1);
  });

  it('should refuse a name that is no runtime here, and a login of another provider the owner did not name', () => {
    // Act
    const missing = choose('nowhere');
    const foreign = choose('glm');
    const allowed = choose('glm', ['glm']);

    // Assert
    should(missing.kind === 'chosen' ? missing.refusedNamed?.why : undefined).equal(
      'there is no runtime by that name on this machine',
    );
    should(foreign.kind === 'chosen' ? foreign.refusedNamed?.runtime : undefined).equal('glm');
    should(allowed.kind === 'chosen' ? allowed.runtime.name : undefined).equal('glm');
  });

  it('should keep a verdict inside the list the owner set, same provider or not', () => {
    // Act
    const unlisted = choose('claude-c', ['claude-b']);
    const listed = choose('claude-b', ['claude-b']);

    // Assert
    should(unlisted.kind === 'chosen' ? unlisted.runtime.name : undefined).equal('claude-b');
    should(unlisted.kind === 'chosen' ? unlisted.refusedNamed?.why : undefined).equal(
      'it is not in the autoMove.targets the owner set',
    );
    should(listed.kind === 'chosen' ? listed.refusedNamed : 'none').equal(undefined);
  });

  it('should refuse with every reason when nothing qualifies, and when the ferret is on no known login', () => {
    // Arrange
    const bare = facts({
      runtimes: [runtime('claude-a'), runtime('claude-spent')],
      credentials: [credential('claude-a-login', used(100)), credential('claude-spent-login', used(100))],
      tools: [claudeTool],
      now: iso(NOW),
    });

    // Act
    const none = chooseFailoverTarget({
      source,
      facts: bare,
      targets: [],
      minHeadroomPercent: 20,
      named: 'claude-spent',
    });
    const unknown = chooseFailoverTarget({
      source: { agent: 'gone', harness: 'claude', model: 'exact-model' },
      facts: bare,
      targets: [],
      minHeadroomPercent: 20,
      named: 'claude-spent',
    });

    // Assert
    should(none.kind).equal('none');
    should(none.tried.map(entry => entry.runtime)).deepEqual(['claude-spent']);
    should(unknown.kind).equal('none');
    should(unknown.tried[0]?.runtime).equal('gone');
  });
});

describe('triedLine', () => {
  it('should say every login tried and why, in one line', () => {
    // Act
    const line = triedLine([
      { runtime: 'claude-b', why: 'its login is out of quota' },
      { runtime: 'glm', why: 'another provider (zai), which only a named target may reach' },
    ]);
    const none = triedLine([]);

    // Assert
    should(line).equal(
      'Tried claude-b (its login is out of quota); glm (another provider (zai), which only a named target may reach).',
    );
    should(none).equal('No other login of the same kind is set up on this machine.');
  });
});

describe('the move ledger', () => {
  it('should count only the moves of the last hour', () => {
    // Arrange
    let memory = recordMove(EMPTY_AUTO_MOVE_MEMORY, 's1', NOW - 2 * 3_600_000);
    memory = recordMove(memory, 's1', NOW - 10 * 60_000);

    // Act
    const count = movesInLastHour(memory, 's1', NOW);
    const other = movesInLastHour(memory, 's2', NOW);

    // Assert
    should(count).equal(1);
    should(other).equal(0);
  });

  it('should forget ferrets that are gone and moves older than an hour', () => {
    // Arrange
    let memory = recordMove(EMPTY_AUTO_MOVE_MEMORY, 'gone', NOW);
    memory = recordMove(memory, 'live', NOW - 2 * 3_600_000);
    memory = recordMove(memory, 'live', NOW - 60_000);

    // Act
    const pruned = pruneAutoMoveMemory(memory, new Set(['live']), NOW);

    // Assert
    should(Object.keys(pruned.sessions)).deepEqual(['live']);
    should(pruned.sessions.live?.moves).deepEqual([iso(NOW - 60_000)]);
  });

  it('should drop a live ferret that has nothing left to remember', () => {
    // Arrange: its only move is older than an hour, and it holds no stay, ask, hold, approval, resume or wait.
    const memory = recordMove(EMPTY_AUTO_MOVE_MEMORY, 'idle', NOW - 2 * 3_600_000);

    // Act
    const pruned = pruneAutoMoveMemory(memory, new Set(['idle']), NOW);

    // Assert
    should(pruned.sessions).deepEqual({});
  });

  it('should keep a ferret that has only its resume at a reset to remember, and read it back from storage', () => {
    // Arrange
    const stored = { sessions: { s1: { moves: [], resumed: iso(NOW) } } };

    // Act
    const parsed = parseAutoMoveMemory(stored);
    const pruned = pruneAutoMoveMemory(parsed ?? EMPTY_AUTO_MOVE_MEMORY, new Set(['s1']), NOW);

    // Assert
    should(parsed?.sessions.s1?.resumed).equal(iso(NOW));
    should(pruned.sessions.s1?.resumed).equal(iso(NOW));
  });

  it('should key a hold by trigger, login and reason, so a standing reason is told once', () => {
    // Act
    const key = autoMoveHoldKey({ trigger: 'rate_limited', agent: 'claude-a' }, 'no_target');

    // Assert
    should(key).equal('rate_limited|claude-a|no_target');
  });
});

describe('a login with no fresh reading', () => {
  const claudeTool = tool('claude', true);
  const source = { agent: 'claude-a-wrapper', harness: 'claude' as const, model: 'exact-model' };
  const fresh = (percent: number) => ({
    usage: { at: iso(NOW - 5_000), fiveHour: { usedPercent: percent }, weekly: {} },
  });
  /** Read 31 s ago: one second past the 30 s a reading may be. */
  const stale = (percent: number) => ({
    usage: { at: iso(NOW - 31_000), fiveHour: { usedPercent: percent }, weekly: {} },
  });
  const world = (credentials: ReturnType<typeof credential>[], extra: readonly string[] = []) =>
    facts({
      runtimes: [runtime('claude-a'), ...['claude-b', 'claude-c', ...extra].map(name => runtime(name))],
      credentials: [credential('claude-a-login', fresh(100)), ...credentials],
      tools: [claudeTool],
      now: iso(NOW),
    });
  const names = (entries: readonly { readonly name: string }[]) => entries.map(entry => entry.name);

  it('should never outrank a measured login, however empty the stale reading said it was', () => {
    // Arrange: b was read 31 s ago at 0 % used; c is fresh and only 60 % free.
    const known = world([credential('claude-b-login', stale(0)), credential('claude-c-login', fresh(40))]);

    // Act
    const { ready } = rankMoveTargets({ source, facts: known, targets: [], minHeadroomPercent: 20 });
    const choice = chooseMoveTarget({ source, facts: known, targets: [], minHeadroomPercent: 20 });

    // Assert
    should(names(ready)).deepEqual(['claude-c', 'claude-b']);
    should(choice.kind === 'chosen' ? choice.runtime.name : undefined).equal('claude-c');
    should(choice.kind === 'chosen' ? choice.reading : 'none').equal(undefined);
  });

  it('should rank a never-read login below a measured one with little room, too', () => {
    // Arrange: c has a fresh 25 % left (over the floor); b was never read.
    const known = world([credential('claude-b-login'), credential('claude-c-login', fresh(75))]);

    // Act
    const { ready } = rankMoveTargets({ source, facts: known, targets: [], minHeadroomPercent: 20 });

    // Assert
    should(names(ready)).deepEqual(['claude-c', 'claude-b']);
  });

  it('should be chosen only when no measured login can take the ferret, and say why', () => {
    // Arrange: c is measured but under the floor; b has no fresh reading.
    const known = world([credential('claude-b-login', stale(10)), credential('claude-c-login', fresh(95))]);

    // Act
    const choice = chooseMoveTarget({ source, facts: known, targets: [], minHeadroomPercent: 20 });

    // Assert
    should(choice.kind).equal('chosen');
    should(choice.kind === 'chosen' ? choice.runtime.name : undefined).equal('claude-b');
    should(choice.kind === 'chosen' ? choice.reading : undefined).equal(
      'no fresh reading: unknown (last read 1 min ago)',
    );
    should(choice.tried[0]?.why).match(/^only 5% is left/);
  });

  it('should not be turned away by a floor its old reading cannot prove it is under, nor be told a number it does not have', () => {
    // Arrange: 5 % used 31 s ago can have at most 95 % left now, which is over a floor of 90.
    const known = world([credential('claude-b-login', stale(5)), credential('claude-c-login')]);

    // Act
    const refusal = headroomRefusal(runtime('claude-b'), known, 90);
    const choice = chooseMoveTarget({ source, facts: known, targets: [], minHeadroomPercent: 90 });

    // Assert
    should(refusal).equal(undefined);
    should(choice.kind === 'chosen' ? choice.reading : '').not.match(/\d+\s?%/);
    should(choice.kind === 'chosen' ? choice.reading : '').equal('no fresh reading: unknown (last read 1 min ago)');
  });

  it('should still be refused by the floor when its old reading proves it has too little: an old reading only loses room', () => {
    // Arrange: b was read 31 s ago at 10 % left, 60 % left on c; the floor is 20 %, and 80 % on d.
    const known = world(
      [
        credential('claude-b-login', stale(90)),
        credential('claude-c-login', stale(40)),
        credential('claude-d-login', stale(20)),
      ],
      ['claude-d'],
    );

    // Act
    const refused = headroomRefusal(runtime('claude-b'), known, 20);
    const choice = chooseMoveTarget({ source, facts: known, targets: [], minHeadroomPercent: 20 });

    // Assert: b (10 %) is refused with the ceiling in words; c (60 %) and d (80 %) are not, and stay unknown.
    should(refused).equal(
      'at most 10% can be left (unknown (last read 1 min ago)), under the 20% the Warden settings require (autoMove.minHeadroomPercent)',
    );
    should(headroomRefusal(runtime('claude-c'), known, 20)).equal(undefined);
    should(headroomRefusal(runtime('claude-d'), known, 20)).equal(undefined);
    should(choice.kind === 'chosen' ? choice.runtime.name : undefined).equal('claude-c');
    should(choice.tried.map(entry => entry.runtime)).deepEqual(['claude-b']);
    should(headroomRefusal(runtime('claude-b'), known, 0)).equal(undefined);
  });

  it('should never be chosen when its old reading had it out of quota, and never when it has no other choice either', () => {
    // Arrange: b was read 31 s ago with the 5-hour window full and a reset an hour away; c is measured with room.
    const full = {
      usage: {
        at: iso(NOW - 31_000),
        fiveHour: { usedPercent: 100, resetsAt: iso(NOW + 3_600_000) },
        weekly: {},
      },
    };
    const alone = world([credential('claude-b-login', full)]);
    const both = world([credential('claude-b-login', full), credential('claude-c-login', fresh(40))]);

    // Act
    const aloneChoice = chooseMoveTarget({ source, facts: alone, targets: [], minHeadroomPercent: 20 });
    const bothChoice = chooseMoveTarget({ source, facts: both, targets: [], minHeadroomPercent: 20 });

    // Assert
    should(aloneChoice.kind === 'chosen' ? aloneChoice.runtime.name : 'none').not.equal('claude-b');
    should(aloneChoice.tried.find(entry => entry.runtime === 'claude-b')?.why).match(
      /out of quota until .* \(last read 1 min ago\)/,
    );
    should(bothChoice.kind === 'chosen' ? bothChoice.runtime.name : undefined).equal('claude-c');
  });

  it('should say a never-read login was never read', () => {
    // Arrange
    const known = world([credential('claude-b-login'), credential('claude-c-login')]);

    // Act
    const choice = chooseMoveTarget({ source, facts: known, targets: ['claude-c'], minHeadroomPercent: 20 });

    // Assert
    should(choice.kind === 'chosen' ? choice.reading : undefined).equal('no fresh reading: unknown (never read)');
  });

  it('should keep the owner’s order within each group, with measured logins first', () => {
    // Arrange: the owner listed c (unknown), then d (fresh), then b (fresh).
    const known = world(
      [credential('claude-b-login', fresh(50)), credential('claude-c-login'), credential('claude-d-login', fresh(10))],
      ['claude-d'],
    );

    // Act
    const { ready } = rankMoveTargets({
      source,
      facts: known,
      targets: ['claude-c', 'claude-d', 'claude-b'],
      minHeadroomPercent: 20,
    });

    // Assert
    should(names(ready)).deepEqual(['claude-d', 'claude-b', 'claude-c']);
  });

  it('should prefer a measured login with room over a verdict’s named login that has no fresh reading', () => {
    // Arrange: the verdict names b (no fresh reading); c is measured and has room.
    const known = world([credential('claude-b-login', stale(10)), credential('claude-c-login', fresh(50))]);

    // Act
    const named = chooseFailoverTarget({
      source,
      facts: known,
      targets: [],
      minHeadroomPercent: 20,
      named: 'claude-b',
    });

    // Assert: c is taken with no reading to hedge; b is on the record as turned down, and why.
    should(named.kind === 'chosen' ? named.runtime.name : undefined).equal('claude-c');
    should(named.kind === 'chosen' ? named.reading : 'x').equal(undefined);
    should('refusedNamed' in named ? named.refusedNamed?.runtime : undefined).equal('claude-b');
    should('refusedNamed' in named ? named.refusedNamed?.why : undefined).match(
      /^no fresh reading: unknown \(last read .*a measured login with room was preferred/,
    );
  });

  it('should still take a verdict’s named login that has no fresh reading when no measured login can take the ferret', () => {
    // Arrange: b has no fresh reading; c is measured but below the 20 % floor.
    const known = world([credential('claude-b-login', stale(10)), credential('claude-c-login', fresh(95))]);

    // Act
    const named = chooseFailoverTarget({
      source,
      facts: known,
      targets: [],
      minHeadroomPercent: 20,
      named: 'claude-b',
    });

    // Assert: chosen, and the reading is said (the owner is asked, never moved without asking).
    should(named.kind === 'chosen' ? named.runtime.name : undefined).equal('claude-b');
    should(named.kind === 'chosen' ? named.reading : undefined).match(/^no fresh reading: unknown \(last read /);
    should('refusedNamed' in named).be.false();
  });

  it('should keep a verdict’s named login that is measured, and replace a refused one by the best measured login', () => {
    // Arrange
    const known = world([credential('claude-b-login', fresh(10)), credential('claude-c-login', fresh(50))]);

    // Act
    const named = chooseFailoverTarget({
      source,
      facts: known,
      targets: [],
      minHeadroomPercent: 20,
      named: 'claude-c',
    });
    const other = chooseFailoverTarget({
      source,
      facts: known,
      targets: [],
      minHeadroomPercent: 20,
      named: 'claude-a',
    });

    // Assert
    should(named.kind === 'chosen' ? named.runtime.name : undefined).equal('claude-c');
    should(other.kind === 'chosen' ? other.runtime.name : undefined).equal('claude-b');
    should(other.kind === 'chosen' ? other.reading : 'x').equal(undefined);
  });

  it('should keep to the owner’s list when it prefers a measured login over an unread named one', () => {
    // Arrange: the list holds b (named, unread) and c (measured); d is measured but NOT listed.
    const known = world(
      [
        credential('claude-b-login', stale(10)),
        credential('claude-c-login', fresh(50)),
        credential('claude-d-login', fresh(5)),
      ],
      ['claude-d'],
    );

    // Act
    const named = chooseFailoverTarget({
      source,
      facts: known,
      targets: ['claude-b', 'claude-c'],
      minHeadroomPercent: 20,
      named: 'claude-b',
    });

    // Assert
    should(named.kind === 'chosen' ? named.runtime.name : undefined).equal('claude-c');
  });

  it('should carry the reason of a fallback with no fresh reading, once the named login is refused', () => {
    // Arrange: only b is left, and it has no fresh reading; the verdict named the login the ferret is on.
    const known = world([credential('claude-b-login', stale(10)), credential('claude-c-login', fresh(99))]);

    // Act
    const choice = chooseFailoverTarget({
      source,
      facts: known,
      targets: [],
      minHeadroomPercent: 20,
      named: 'claude-a',
    });

    // Assert
    should(choice.kind === 'chosen' ? choice.runtime.name : undefined).equal('claude-b');
    should(choice.kind === 'chosen' ? choice.reading : undefined).match(/^no fresh reading/);
    should('refusedNamed' in choice ? choice.refusedNamed?.runtime : undefined).equal('claude-a');
  });

  it('should not be refused as out of quota on an old claim of room, and say it has no fresh reading', () => {
    // Arrange: a stale reading of 30 % used.
    const known = world([credential('claude-b-login', stale(30))]);

    // Assert
    should(runtimeRefusal(runtime('claude-b'), undefined, known)).equal(undefined);
    should(noFreshReading(runtime('claude-b'), known)).equal('no fresh reading: unknown (last read 1 min ago)');
    should(noFreshReading(runtime('claude-a'), known)).equal(undefined);
  });

  it('should be refused as out of quota on an old reading of 100 % used, as it cannot be better now', () => {
    // Arrange: 100 % used 31 s ago with no reset known: it stays exhausted, and is no unknown.
    const known = world([credential('claude-b-login', stale(100))]);

    // Assert
    should(runtimeRefusal(runtime('claude-b'), undefined, known)?.code).equal('out_of_quota');
    should(noFreshReading(runtime('claude-b'), known)).equal(undefined);
  });

  it('should rank a reading stamped in the future as unknown, like a stale one', () => {
    // Arrange: b was read "10 s from now" (a clock that stepped back); c is fresh.
    const known = world([
      credential('claude-b-login', { usage: { at: iso(NOW + 10_000), fiveHour: { usedPercent: 0 }, weekly: {} } }),
      credential('claude-c-login', fresh(40)),
    ]);

    // Act
    const { ready } = rankMoveTargets({ source, facts: known, targets: [], minHeadroomPercent: 20 });

    // Assert
    should(names(ready)).deepEqual(['claude-c', 'claude-b']);
    should(noFreshReading(runtime('claude-b'), known)).equal('no fresh reading: unknown (read in the future)');
  });

  it('should honour the setting: a looser age keeps the reading, a tighter one drops it', () => {
    // Arrange
    const credentials = [credential('claude-b-login', stale(10)), credential('claude-c-login', fresh(10))];
    const base = world(credentials);

    // Assert
    should(noFreshReading(runtime('claude-b'), { ...base, staleAfterMs: 60_000 })).equal(undefined);
    should(noFreshReading(runtime('claude-c'), { ...base, staleAfterMs: 1_000 })).match(/^no fresh reading/);
  });
});

describe('approval ledger identity', () => {
  it('should preserve the exact approval, stay and quiet Activity episode through parsing', () => {
    const ledger = {
      sessions: {
        s1: {
          moves: [],
          stay: { from: 'claude-a-wrapper', since: iso(NOW) },
          vetoTold: 'rate_limited|claude-a-wrapper|limit|rejected',
          proposed: {
            at: iso(NOW),
            from: 'claude-a-wrapper',
            trigger: 'verdict',
            askId: 'A17',
            rejected: true,
            rejectedAt: iso(NOW + 1),
          },
        },
      },
    };
    should(parseAutoMoveMemory(ledger)).deepEqual(ledger);
    // A file written before the owner's Yes and No by login existed has neither field and reads as it did: nothing is lost, nothing invented.
    const older = parseAutoMoveMemory({ sessions: { s1: { stay: { from: 'claude-a-wrapper', since: iso(NOW) } } } });
    should(older).not.be.undefined();
    should(older?.loginYes).be.undefined();
    should(older?.loginNo).be.undefined();
    should(
      parseAutoMoveMemory({
        sessions: {},
        loginYes: { 'claude-a-wrapper|e3': { to: 'claude-b-wrapper', at: iso(NOW) } },
        loginNo: { 'claude-a-wrapper|e4': { at: iso(NOW) } },
      }),
    ).deepEqual({
      sessions: {},
      loginYes: { 'claude-a-wrapper|e3': { to: 'claude-b-wrapper', at: iso(NOW) } },
      loginNo: { 'claude-a-wrapper|e4': { at: iso(NOW) } },
    });
    should(
      parseAutoMoveMemory({ sessions: { s1: { proposed: { ...ledger.sessions.s1.proposed, rejected: false } } } }),
    ).be.undefined();
  });
});

describe('what a person reads of a refusal', () => {
  it('should say "has hit" and give the time of the computer\'s own zone, not UTC', () => {
    const said = readableTried(
      "Tried claude-a (claude-a's login (claude-a-login) is hit its usage limit until Jan 2 03:00Z.)",
      Date.parse('2027-01-01T20:00:00.000Z'),
    );

    should(said).containEql('has hit its usage limit');
    should(said).not.containEql('is hit');
    should(said).containEql('until Jan 1, 7:00 PM PST');
    should(said).not.containEql('03:00Z');
  });
});
