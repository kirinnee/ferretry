/**
 * What a runtime's login does to a Claude launch: its compaction trigger, as a `compact` part from the facts `start.decide`
 * checked. The gate never touches the login's ENVIRONMENT: a project's own `.claude` env wins over it (v4 before 4.291.9;
 * owner, ^A500), so it reads no folder, pins nothing and refuses no start over a key a folder sets. The parts source reads
 * nothing again and is required.
 */
import { describe, it } from 'bun:test';
import { LaunchPartsRefusal, type LaunchSpec, type StartDecideInput } from '@ferretry/core-ferrets/contract';
import should from 'should';
import { factsByFormerName, LaunchGate, type RuntimeLaunchFactsSource } from '../../../daemon/lib/launch-gate.ts';
import { FleetManifestUnreadableError } from '../../../daemon/lib/manifest-reading.ts';

const FACTS = {
  kind: 'claude' as const,
  windows: { defaultModel: 'm', models: [{ id: 'm', context: 1_000_000 }] },
};
const source = (facts: typeof FACTS | undefined): RuntimeLaunchFactsSource => ({ facts: async () => facts });
const input = (more: Partial<StartDecideInput> = {}): StartDecideInput =>
  ({
    ferret: 'f1',
    name: 'a',
    role: 'lead',
    harness: 'claude-code',
    runtime: 'work',
    folder: '/work/a',
    by: 'owner',
    ...more,
  }) as unknown as StartDecideInput;
const spec = (more: Partial<LaunchSpec> = {}): Omit<LaunchSpec, 'parts'> =>
  ({ ferret: 'f1', harness: 'claude-code', runtime: 'work', ...more }) as unknown as Omit<LaunchSpec, 'parts'>;
const gate = (facts: typeof FACTS | undefined) => new LaunchGate({ source: source(facts) });

describe('LaunchGate.decide', () => {
  it('should refuse when the published runtimes cannot be read', async () => {
    const answer = await new LaunchGate({
      source: {
        facts: async () => {
          throw new Error('damaged');
        },
      },
    }).decide(input());

    should(answer.allow).be.false();
    should((answer as { reason: string }).reason).containEql('could not be read');
  });

  it('should refuse a start over an unreadable manifest with the retryable sentence, naming the runtime and the file', async () => {
    const answer = await new LaunchGate({
      source: {
        facts: async () => {
          throw new FleetManifestUnreadableError('/fleet/manifest.json');
        },
      },
    }).decide(input());

    should(answer.allow).be.false();
    const reason = (answer as { reason: string }).reason;
    should(reason).containEql('runtime work was not started');
    should(reason).containEql('/fleet/manifest.json');
    should(reason).containEql('try again');
    should(reason).not.containEql('compaction trigger cannot be checked');
  });

  it('should allow a Claude start of a published runtime: it needs no folder, so none is ever read or refused', async () => {
    // The gate has no folder reader (a project’s `.claude` env wins over a login’s: owner, ^A500), so nothing a folder
    // sets, a `${secret:}` key or a bare $OTHER key included, can be a reason to refuse.
    should((await gate(FACTS).decide(input())).allow).be.true();
  });

  it('should allow a start on another harness, one on no runtime and one on an unpublished runtime', async () => {
    const decide = gate(FACTS).decide;
    const nothing = gate(undefined).decide;

    should((await decide(input())).allow).be.true();
    should((await decide(input({ harness: 'codex' }))).allow).be.true();
    should((await decide(input({ runtime: undefined }))).allow).be.true();
    should((await nothing(input())).allow).be.true();
  });
});

describe('LaunchGate.decide: a start’s OWN compaction trigger (v4 checkCompactAt)', () => {
  const SMALL = { ...FACTS, windows: { defaultModel: 'm', models: [{ id: 'm', context: 128_000 }] } };
  const refusal = (answer: Awaited<ReturnType<LaunchGate['decide']>>) => (answer as { reason: string }).reason;

  it('should refuse a number larger than the model’s window with v4’s sentence, before anything is written', async () => {
    const answer = await gate(SMALL).decide(input({ compactAt: 200_000 }));

    should(answer.allow).be.false();
    should(refusal(answer)).equal(
      "200k is larger than this model's 128k window, so it could never trigger. Pick 128k or less.",
    );
  });

  it('should judge the model the start NAMED, and a [1m] selector as 1M', async () => {
    should((await gate(SMALL).decide(input({ compactAt: 400_000, model: 'm[1m]' }))).allow).be.true();
    should((await gate(FACTS).decide(input({ compactAt: 2_000_000 }))).allow).be.false();
  });

  it('should accept a number equal to the window, and auto', async () => {
    should((await gate(SMALL).decide(input({ compactAt: 128_000 }))).allow).be.true();
    should((await gate(SMALL).decide(input({ compactAt: 'auto' }))).allow).be.true();
  });

  it('should not guess a window for a model that states none: only the floor is checked', async () => {
    const unstated = { ...FACTS, windows: { defaultModel: 'm', models: [{ id: 'm' }] } };
    should((await gate(unstated as never).decide(input({ compactAt: 200_000 }))).allow).be.true();
    should((await gate(unstated as never).decide(input({ compactAt: 900_000 }))).allow).be.true();
    should((await gate(unstated as never).decide(input({ compactAt: 1_000 }))).allow).be.false();
  });

  it('should judge a codex start against the usable 95 %, and the owner’s own number over the list', async () => {
    const codex = {
      ...FACTS,
      kind: 'codex',
      windows: { defaultModel: 'sol', models: [{ id: 'sol', context: 500_000 }] },
    };
    should((await gate(codex as never).decide(input({ harness: 'codex', compactAt: 475_000 }))).allow).be.true();
    should((await gate(codex as never).decide(input({ harness: 'codex', compactAt: 475_001 }))).allow).be.false();
    const owned = {
      ...codex,
      windows: { defaultModel: 'sol', models: [{ id: 'sol', context: 300_000, contextOwn: true }] },
    };
    should((await gate(owned as never).decide(input({ harness: 'codex', compactAt: 300_000 }))).allow).be.true();
    should((await gate(owned as never).decide(input({ harness: 'codex', compactAt: 300_001 }))).allow).be.false();
  });

  it('should refuse on another harness too, where the old gate said nothing', async () => {
    const answer = await gate({ ...SMALL, kind: 'codex' } as never).decide(
      input({ harness: 'codex', compactAt: 500_000 }),
    );

    should(answer.allow).be.false();
    should(refusal(answer)).containEql('larger than this model');
  });

  it('should never refuse a RELAUNCH: a resume carries no explicit trigger, and any other falls back to Auto at launch', async () => {
    should((await gate(SMALL).decide(input({ by: 'resume', compactAt: 500_000 }))).allow).be.true();
    should((await gate(SMALL).decide(input())).allow).be.true();
  });

  it('should judge an EXPLICIT start on no runtime, or an unpublished one, by the floor only: its window is unknown', async () => {
    // No runtime and an unpublished runtime state no window: a guessed 200k would refuse a number a 1M model can hold.
    should((await gate(SMALL).decide(input({ compactAt: 500_000, runtime: undefined }))).allow).be.true();
    should((await gate(undefined).decide(input({ compactAt: 500_000 }))).allow).be.true();
    const tooSmall = await gate(undefined).decide(input({ compactAt: 1_000 }));
    should(tooSmall.allow).be.false();
    should(refusal(tooSmall)).containEql('too small');
    should((await gate(undefined).decide(input({ harness: 'codex', compactAt: 500_000 }))).allow).be.true();
    should((await gate(undefined).decide(input({ compactAt: 200_000 }))).allow).be.true();
    should((await gate(undefined).decide(input({ compactAt: 'auto' }))).allow).be.true();
    should((await gate(undefined).decide(input({ compactAt: 500_000, model: 'm[1m]' }))).allow).be.true();
    should((await gate(SMALL).decide(input({ compactAt: 150_000, runtime: undefined }))).allow).be.true();
  });

  it('should still leave a relaunch and a start with no trigger alone when the runtime is unknown', async () => {
    should((await gate(undefined).decide(input({ by: 'resume', compactAt: 500_000 }))).allow).be.true();
    should((await gate(undefined).decide(input())).allow).be.true();
    should((await gate(SMALL).decide(input({ runtime: undefined }))).allow).be.true();
  });

  it('should say so when the published runtimes cannot be read for a codex start that named a trigger', async () => {
    const answer = await new LaunchGate({
      source: {
        facts: async () => {
          throw new Error('damaged');
        },
      },
    }).decide(input({ harness: 'codex', compactAt: 200_000 }));

    should(answer.allow).be.false();
    should(refusal(answer)).containEql('compaction trigger cannot be checked');
  });
});

describe('LaunchGate.parts', () => {
  it('should be a required source, so Ferrets refuses a launch it cannot answer', () => {
    should(gate(FACTS).parts.required).be.true();
  });

  it('should contribute the login’s compaction trigger as a compact part', async () => {
    const launch = gate({ ...FACTS, compactAt: 200_000 } as never);
    await launch.decide(input());

    should(await launch.parts.parts(spec())).deepEqual([{ kind: 'compact', at: 200_000 }]);
  });

  it('should read the facts ONCE: the trigger written is the one the start was judged against', async () => {
    let reads = 0;
    const launch = new LaunchGate({
      source: {
        facts: async () => {
          reads += 1;
          // A second read would find the trigger changed by an apply in between.
          return { ...FACTS, compactAt: reads === 1 ? 200_000 : 100_000 };
        },
      },
    });
    await launch.decide(input());

    should(await launch.parts.parts(spec())).deepEqual([{ kind: 'compact', at: 200_000 }]);
    should(reads).equal(1);
  });

  it('should refuse a launch no decision checked, rather than launch without its trigger', async () => {
    const launch = gate(FACTS);

    await should(launch.parts.parts(spec())).be.rejectedWith(LaunchPartsRefusal);
  });

  it('should use a checked snapshot for one launch only', async () => {
    const launch = gate(FACTS);
    await launch.decide(input());
    await launch.parts.parts(spec());

    await should(launch.parts.parts(spec())).be.rejectedWith(LaunchPartsRefusal);
  });

  it('should refuse a launch whose runtime is not the one that was checked, and one whose decision was superseded', async () => {
    const launch = gate(FACTS);
    await launch.decide(input());
    await should(launch.parts.parts(spec({ runtime: 'other' }))).be.rejectedWith(LaunchPartsRefusal);

    await launch.decide(input());
    await launch.decide(input({ runtime: undefined }));
    await should(launch.parts.parts(spec())).be.rejectedWith(LaunchPartsRefusal);
  });

  it('should hand a Codex launch its size: the ferret’s own over the login’s default, with no window needed, and nothing on Auto', async () => {
    const row = (more: object) =>
      gate({ ...FACTS, kind: 'codex', windows: { defaultModel: 'sol', models: [{ id: 'sol' }] }, ...more } as never);
    const partsOf = async (launch: LaunchGate, more: Partial<LaunchSpec> = {}) => {
      await launch.decide(input({ harness: 'codex', by: 'resume' }));
      return await launch.parts.parts(spec({ harness: 'codex', ...more }));
    };

    should(await partsOf(row({}), { compactAt: 100_000 })).deepEqual([{ kind: 'compact', at: 100_000 }]);
    should(await partsOf(row({ compactAt: 200_000 }))).deepEqual([{ kind: 'compact', at: 200_000 }]);
    should(await partsOf(row({ compactAt: 200_000 }), { compactAt: 300_000 })).deepEqual([
      { kind: 'compact', at: 300_000 },
    ]);
    should(await partsOf(row({ compactAt: 200_000 }), { compactAt: 'auto' })).deepEqual([]);
    should(await partsOf(row({}))).deepEqual([]);
    // Never Claude's 1M for its own screen, and never above what the list says the model holds.
    const listed = (context: number) => row({ windows: { defaultModel: 'sol', models: [{ id: 'sol', context }] } });
    should(await partsOf(listed(2_000_000))).deepEqual([]);
    should(await partsOf(listed(200_000), { compactAt: 300_000 })).deepEqual([]);
    // No runtime, an unpublished one, another tool's row, and a launch nothing was decided for: the ferret's own size still goes.
    should(await gate(FACTS).parts.parts(spec({ harness: 'codex', runtime: undefined, compactAt: 100_000 }))).deepEqual(
      [{ kind: 'compact', at: 100_000 }],
    );
    for (const launch of [gate(undefined), gate({ ...FACTS, compactAt: 200_000 } as never)])
      should(await partsOf(launch, { compactAt: 100_000 })).deepEqual([{ kind: 'compact', at: 100_000 }]);
    should(await partsOf(gate({ ...FACTS, compactAt: 200_000 } as never))).deepEqual([]);
  });

  it('should never refuse or hold up a Codex launch over facts it cannot read or that do not come: only the login’s default is missing, and that is said', async () => {
    const damaged = async () => {
      throw new Error('damaged');
    };
    const never = () => new Promise<undefined>(() => undefined);
    for (const facts of [damaged, never]) {
      const said: string[] = [];
      const launch = new LaunchGate({ source: { facts }, codexFactsMs: 20, warn: message => said.push(message) });

      should(await launch.decide(input({ harness: 'codex' }))).eql({ allow: true });
      should(await launch.parts.parts(spec({ harness: 'codex', compactAt: 100_000 }))).deepEqual([
        { kind: 'compact', at: 100_000 },
      ]);
      should(said).eql([
        "runtime work: what is published for it could not be read in time, so ferret f1 starts without its login's compactAt, if it has one",
      ]);
    }
  });

  it('should hand Claude its own size on a runtime nothing is published for, or on none, only when the model’s name states a window', async () => {
    const launch = gate(undefined);
    await launch.decide(input());
    should(await launch.parts.parts(spec({ compactAt: 100_000, model: 'claude-opus-5-6[1m]' }))).deepEqual([
      { kind: 'compact', at: 100_000 },
    ]);
    await launch.decide(input());
    should(await launch.parts.parts(spec({ compactAt: 100_000, model: 'made-up' }))).deepEqual([]);
    should(await launch.parts.parts(spec({ compactAt: 100_000, model: 'm[1m]', runtime: undefined }))).deepEqual([
      { kind: 'compact', at: 100_000 },
    ]);
    // On Auto such a launch stays as it was: nothing.
    should(await launch.parts.parts(spec({ model: 'm[1m]', runtime: undefined }))).deepEqual([]);
  });

  it('should say in the log, once a launch, that a login’s default was not used, and nothing about the ferret’s own', async () => {
    const said: string[] = [];
    const unknown = { ...FACTS, compactAt: 200_000, windows: { defaultModel: 'm', models: [{ id: 'm' }] } };
    const launch = new LaunchGate({ source: source(unknown as never), warn: message => said.push(message) });
    for (const compactAt of [undefined, 300_000, 'auto'] as const) {
      await launch.decide(input());
      should(await launch.parts.parts(spec({ compactAt }))).deepEqual([]);
    }
    should(said).eql([
      'runtime work: its compactAt 200000 was not used for ferret f1: the window of its model is smaller or not known',
    ]);
  });

  it('should contribute nothing for another harness or no runtime (nothing was checked, nothing is owed)', async () => {
    const launch = gate(FACTS);

    should(await launch.parts.parts(spec({ harness: 'codex' }))).deepEqual([]);
    should(await launch.parts.parts(spec({ runtime: undefined }))).deepEqual([]);
  });

  it('should contribute nothing for an unpublished runtime, a Codex runtime, or an Auto trigger on a model whose window is not known to be 1M, once checked', async () => {
    const unpublished = gate(undefined);
    const codex = gate({ ...FACTS, kind: 'codex' as never, compactAt: 200_000 } as never);
    const small = gate({ ...FACTS, windows: { defaultModel: 'm', models: [{ id: 'm', context: 200_000 }] } });
    const unknown = gate({ ...FACTS, windows: { defaultModel: 'm', models: [{ id: 'm' }] } } as never);
    for (const launch of [unpublished, codex, small, unknown]) await launch.decide(input());

    should(await unpublished.parts.parts(spec())).deepEqual([]);
    should(await codex.parts.parts(spec())).deepEqual([]);
    should(await small.parts.parts(spec())).deepEqual([]);
    should(await unknown.parts.parts(spec())).deepEqual([]);
  });

  it('should contribute 1M on Auto for a model known to hold 1M (Claude 2.1.353 offers its 400k screen there), even on the ferret’s own auto', async () => {
    const bare = gate(FACTS);
    const own = gate({ ...FACTS, compactAt: 200_000 } as never);
    await bare.decide(input());
    await own.decide(input());

    should(await bare.parts.parts(spec())).deepEqual([{ kind: 'compact', at: 1_000_000 }]);
    should(await own.parts.parts(spec({ compactAt: 'auto' }))).deepEqual([{ kind: 'compact', at: 1_000_000 }]);
  });
});

/** FACTS' model holds 1M, so an Auto launch carries only the 1M window part (no `account` part beside it). */
const AUTO_ON_1M = [{ kind: 'compact', at: 1_000_000 }];

describe('LaunchGate.parts: the organisation type of the login a launch spends (the Claude channel default)', () => {
  const asked: string[] = [];
  const gateWith = (organizationType: (login: string) => Promise<string | undefined>) =>
    new LaunchGate({
      source: source(FACTS),
      organizationType: async login => {
        asked.push(login);
        return await organizationType(login);
      },
    });

  it('should add the type the login’s own account file records as an `account` part, beside the compaction trigger', async () => {
    const launch = gateWith(async () => 'claude_max');
    await launch.decide(input());

    should(await launch.parts.parts(spec({ login: 'claude-host', compactAt: 100_000 }))).deepEqual([
      { kind: 'compact', at: 100_000 },
      { kind: 'account', organizationType: 'claude_max' },
    ]);
    should(asked.at(-1)).equal('claude-host');
  });

  it('should add nothing for a login with no recorded type, for one that cannot be read, and for a launch that names no login', async () => {
    const none = gateWith(async () => undefined);
    const broken = gateWith(async () => {
      throw new Error('logins unavailable');
    });
    const named = gateWith(async () => 'claude_team');
    for (const launch of [none, broken, named]) await launch.decide(input());

    should(await none.parts.parts(spec({ login: 'a' }))).deepEqual(AUTO_ON_1M);
    should(await broken.parts.parts(spec({ login: 'a' }))).deepEqual(AUTO_ON_1M);
    should(await named.parts.parts(spec())).deepEqual(AUTO_ON_1M);
  });

  it('should add no account part when the gate was given no way to ask', async () => {
    const launch = gate(FACTS);
    await launch.decide(input());

    should(await launch.parts.parts(spec({ login: 'a' }))).deepEqual(AUTO_ON_1M);
  });
});

describe('LaunchGate.parts: the models a key login’s Claude asks for', () => {
  const PINNED = {
    ...FACTS,
    modelEnv: { ANTHROPIC_MODEL: 'deepseek-flash[1m]', ANTHROPIC_DEFAULT_HAIKU_MODEL: 'deepseek-flash' },
  };
  const partsOf = async (more: Partial<LaunchSpec> = {}) => {
    const checked = gate(PINNED);
    await checked.decide(input());
    return (await checked.parts.parts(spec(more))).filter(part => part.kind === 'env');
  };

  it('should give every launch the company’s own names, so nothing in Claude asks it for a Claude model', async () => {
    should(await partsOf()).eql([{ kind: 'env', env: PINNED.modelEnv }]);
  });

  it('should give the same names beside a chosen model: Claude Code’s own flag wins over them', async () => {
    should(await partsOf({ model: 'deepseek-v4-pro' })).eql([{ kind: 'env', env: PINNED.modelEnv }]);
  });

  it('should keep a resumed conversation on the model it was switched to, and nothing it does not serve', async () => {
    const LISTED = { ...PINNED, windows: { models: [{ id: 'deepseek-flash[1m]' }, { id: 'deepseek-v4-pro[1m]' }] } };
    const modelOf = async (lastModel: () => Promise<string | undefined>, more: Partial<LaunchSpec>) => {
      const checked = new LaunchGate({ source: { facts: async () => LISTED }, lastModel });
      await checked.decide(input({ by: 'resume' }));
      const env = (await checked.parts.parts(spec(more))).find(part => part.kind === 'env');
      return env?.kind === 'env' ? env.env.ANTHROPIC_MODEL : undefined;
    };
    const resumed = { harnessConversation: 'c1' };

    should(await modelOf(async () => 'deepseek-v4-pro', resumed)).equal('deepseek-v4-pro[1m]');
    should(await modelOf(async () => 'claude-opus-5-5', resumed)).equal('deepseek-flash[1m]');
    should(await modelOf(async () => Promise.reject(new Error('unread')), resumed)).equal('deepseek-flash[1m]');
    should(await modelOf(async () => undefined, resumed)).equal('deepseek-flash[1m]');
    // A new conversation has no earlier model.
    should(await modelOf(async () => 'deepseek-v4-pro', {})).equal('deepseek-flash[1m]');
  });

  it('should add nothing for a login that pins none', async () => {
    const checked = gate(FACTS);
    await checked.decide(input());
    should((await checked.parts.parts(spec())).some(part => part.kind === 'env')).be.false();
  });
});

describe('LaunchGate: the model a new Claude ferret starts on when nobody names one', () => {
  const STARTS = { ...FACTS, startModel: 'claude-opus-5-6[1m]' };
  const modelParts = async (facts: typeof FACTS, asked: Partial<StartDecideInput>, launched: Partial<LaunchSpec>) => {
    const checked = gate(facts);
    should(await checked.decide(input(asked))).eql({ allow: true });
    return (await checked.parts.parts(spec(launched))).filter(part => part.kind === 'model');
  };

  it('should name the runtime’s default for a new ferret, a helper’s from the helper’s own runtime', async () => {
    should(await modelParts(STARTS, {}, {})).eql([{ kind: 'model', model: 'claude-opus-5-6[1m]' }]);
    should(await modelParts({ ...STARTS, startModel: 'claude-haiku-5-5' } as typeof FACTS, { by: 'ferret' }, {})).eql([
      { kind: 'model', model: 'claude-haiku-5-5' },
    ]);
  });

  it('should name the runtime’s default for the builder and reviewers of Work’s rounds, which name a runtime and no model', async () => {
    should(await modelParts(STARTS, { by: 'loop' }, {})).eql([{ kind: 'model', model: 'claude-opus-5-6[1m]' }]);
  });

  it('should name nothing where a model was picked, and nothing for a conversation that goes on', async () => {
    for (const by of ['owner', 'ferret', 'warden'] as const)
      should(await modelParts(STARTS, { by, model: 'claude-haiku-5-5' }, { model: 'claude-haiku-5-5' })).be.empty();
    should(await modelParts(STARTS, { by: 'resume' }, { harnessConversation: 'c1' } as Partial<LaunchSpec>)).be.empty();
    should(await modelParts(FACTS, {}, {})).be.empty();
  });
});

describe('LaunchGate, a runtime nothing is published for', () => {
  const world = (needs: boolean | 'unknown', facts?: typeof FACTS) => {
    const calls: string[] = [];
    const gate = new LaunchGate({
      source: source(facts),
      unpublished: {
        needsItsModels: async login => {
          calls.push(login);
          if (needs === 'unknown') throw new Error('Logins is not there');
          return needs;
        },
        publishSoon: () => calls.push('publish'),
      },
    });
    return { gate, calls };
  };
  const START = input({ login: 'deepseek' } as never);
  const SPEC = spec({ login: 'deepseek' } as never);
  const REFUSED = {
    allow: false,
    reason:
      'runtime work was not started: its models are not ready yet, and without them it would ask for one your key may not have; try again in a moment',
  };

  it('should refuse a login of another company, start and resume, and ask for a publish', async () => {
    for (const by of ['owner', 'resume'] as const) {
      const { gate, calls } = world(true);

      should(await gate.decide({ ...START, by } as StartDecideInput)).eql(REFUSED);
      should(calls).eql(['deepseek', 'publish']);
      await should(gate.parts.parts(SPEC) as Promise<unknown>).be.rejected();
    }
  });

  it('should refuse when nobody can say what kind of login it is', async () => {
    should(await world('unknown').gate.decide(START)).eql(REFUSED);
  });

  it('should count the row of another tool as none', async () => {
    const codex = { ...FACTS, kind: 'codex' } as never;

    should(await world(true, codex).gate.decide(START)).eql(REFUSED);
    should(await world(false, codex).gate.decide(START)).eql({ allow: true });
  });

  it('should ask nothing about a runtime that is published', async () => {
    const { gate, calls } = world(true, FACTS);

    should(await gate.decide(START)).eql({ allow: true });
    should(calls).eql([]);
  });

  it('should start any other login, and a start with no login, with no facts as before', async () => {
    const other = world(false);
    const none = world(true);

    should(await other.gate.decide(START)).eql({ allow: true });
    should(await other.gate.parts.parts(SPEC)).eql([]);
    should(await none.gate.decide(input())).eql({ allow: true });
    should([...other.calls, ...none.calls]).eql(['deepseek']);
  });

  it('should leave another tool alone', async () => {
    const { gate, calls } = world(true);

    should(await gate.decide(input({ login: 'deepseek', harness: 'codex', compactAt: 200_000 } as never))).eql({
      allow: true,
    });
    should(calls).eql([]);
  });
});

describe('factsByFormerName', () => {
  const published: RuntimeLaunchFactsSource = { facts: async name => (name === 'now' ? FACTS : undefined) };

  it('should find a runtime by the name it had before, asking for its name only when nothing has the one given', async () => {
    const asked: string[] = [];
    const source = factsByFormerName(published, async name => {
      asked.push(name);
      return { before: 'now', same: 'same' }[name];
    });

    should(await source.facts('now')).equal(FACTS);
    should(asked).eql([]);
    should(await source.facts('before')).equal(FACTS);
    should(await source.facts('same')).be.undefined();
    should(await source.facts('gone')).be.undefined();
  });
});
