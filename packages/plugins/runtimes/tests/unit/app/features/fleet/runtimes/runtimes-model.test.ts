import { describe, expect, it } from 'bun:test';
import type { RuntimeView } from '../../../../../../contract/index.ts';
import {
  firstRuntimeFor,
  harnessInstalled,
  howItWorks,
  KIND_NAMES,
  launchLabel,
  layerRows,
  modelRows,
  modelSetNote,
  profileFit,
  profileSummary,
  profilesFitFirst,
  runsHarness,
  runtimeDefaultModel,
  runtimeRowModel,
  runtimeModelWords,
  runtimeNameProblem,
  runtimeProfileLine,
  sameLoginAndProfile,
  paysWithKey,
  sharedAccountWords,
  sharedWith,
  slug,
  suggestedRuntimeName,
  uniqueName,
} from '../../../../../../app/features/fleet/runtimes/runtimes-model.ts';
import { COMPONENTS, machine, PROFILES, profile, RUNTIMES, runtime } from '../account-support.ts';

const named = (...names: string[]): RuntimeView[] => names.map(name => runtime({ name }));

const profileNamed = (name: string) => {
  const found = PROFILES.profiles.find(candidate => candidate.name === name);
  if (found === undefined) throw new Error(name);
  return found;
};

const runtimeNamed = (name: string) => {
  const found = RUNTIMES.runtimes.find(candidate => candidate.name === name);
  if (found === undefined) throw new Error(name);
  return found;
};

const modelSetOf = (overrides: Record<string, unknown>): RuntimeView =>
  runtime({
    name: 'r',
    modelSet: {
      source: 'model-set',
      name: 'Claude models',
      models: [
        { id: 'Opus 5.5', available: false },
        { id: 'Sonnet 5.5', available: true },
      ],
      declaredDefault: 'Opus 5.5',
      default: 'Sonnet 5.5',
      ...overrides,
    } as RuntimeView['modelSet'],
  });

describe('names', () => {
  it('picks the first free name', () => {
    expect(uniqueName('claude', new Set())).toBe('claude');
    expect(uniqueName('claude', new Set(['claude']))).toBe('claude-2');
    expect(uniqueName('claude', new Set(['claude', 'claude-2', 'claude-3']))).toBe('claude-4');
  });

  it('slugs to lower-case letters, digits and single dashes', () => {
    expect(slug('Agent work')).toBe('agent-work');
    expect(slug('  --Hello,   World!-- ')).toBe('hello-world');
    expect(slug('!!!')).toBe('');
  });

  it('prefills harness plus profile, made unique', () => {
    expect(suggestedRuntimeName('claude-code', 'Default', [])).toBe('claude-default');
    expect(suggestedRuntimeName('claude-code', 'Default', named('claude-default'))).toBe('claude-default-2');
    expect(suggestedRuntimeName('codex', 'Agent work', [])).toBe('codex-agent-work');
    expect(suggestedRuntimeName('codex', '???', [])).toBe('codex-runtime');
  });

  it('does not say the prefix or the number again for a profile that was made for a runtime', () => {
    expect(suggestedRuntimeName('claude-code', 'claude-default-2', named('claude-default', 'claude-default-2'))).toBe(
      'claude-default-3',
    );
    expect(suggestedRuntimeName('claude-code', 'Claude Default', [])).toBe('claude-default');
    expect(suggestedRuntimeName('codex', 'codex-work-7', [])).toBe('codex-work');
  });

  it('keeps ten adds in a row short and unique, each new profile named after the last runtime', () => {
    const made: RuntimeView[] = [];
    let profileName = 'Default';
    for (let add = 0; add < 10; add += 1) {
      const stored = suggestedRuntimeName('claude-code', profileName, made);
      expect(stored.length, stored).toBeLessThanOrEqual(56 + 3);
      expect(made.map(runtime => runtime.name)).not.toContain(stored);
      made.push(runtime({ name: stored }));
      profileName = stored;
    }
    expect(new Set(made.map(runtime => runtime.name)).size).toBe(10);
    expect(made.at(-1)?.name).toBe('claude-default-10');
  });

  it('cuts a long profile name to leave room for a number, and avoids the labels other runtimes carry', () => {
    const long = suggestedRuntimeName('claude-code', 'x'.repeat(100), []);
    expect(long.length).toBeLessThanOrEqual(56);
    expect(suggestedRuntimeName('claude-code', 'x'.repeat(100), [runtime({ name: long })]).length).toBeLessThanOrEqual(
      64,
    );
    const labelled = runtime({ name: 'other', label: 'Claude-Default' });
    expect(suggestedRuntimeName('claude-code', 'Default', [labelled])).toBe('claude-default-2');
  });

  it('asks for a name, and says why one cannot be used', () => {
    const taken = named('claude-default', 'my-name');
    expect(runtimeNameProblem('', taken, 'studio-mac')).toEqual({ message: 'Give the runtime a name.' });
    expect(runtimeNameProblem('my name', taken, 'studio-mac')).toEqual({
      message: 'Use only letters, digits and dashes.',
      suggestion: 'my-name-2',
    });
    expect(runtimeNameProblem('!!!', taken, 'studio-mac')).toEqual({
      message: 'Use only letters, digits and dashes.',
      suggestion: 'runtime',
    });
    expect(runtimeNameProblem('claude-default', taken, 'studio-mac')).toEqual({
      message: 'claude-default is already a runtime on studio-mac.',
      suggestion: 'claude-default-2',
    });
    expect(runtimeNameProblem('Fresh-1', taken, 'studio-mac')).toBeNull();
  });
});

describe('sameLoginAndProfile', () => {
  it('finds the runtime that already uses this login and profile', () => {
    expect(sameLoginAndProfile(RUNTIMES.runtimes, 'claude-personal', 'Review')?.name).toBe('claude-review');
    expect(sameLoginAndProfile(RUNTIMES.runtimes, 'claude-personal', 'Nope')).toBeUndefined();
    expect(sameLoginAndProfile(RUNTIMES.runtimes, 'nobody', 'Default')).toBeUndefined();
  });
});

describe('profileFit', () => {
  it('does not treat a legacy model pin as proof that it fits a registered native runtime', () => {
    const pinned = profile({
      name: 'pinned',
      layers: ['modelSets/claude'],
      scope: { kind: 'scoped', scope: 'generic' },
    });
    expect(profileFit(pinned, 'opencode', true).fits).toBe(false);
    expect(profileFit(profile({ name: 'plain', layers: [] }), 'opencode', true).fits).toBe(true);
    expect(
      profileFit(pinned, 'opencode', true, { model: 'claude-opus-5-5', choices: [{ id: 'mistral/codestral' }] }).fits,
    ).toBe(false);
    expect(
      profileFit(pinned, 'opencode', true, { model: 'mistral/codestral', choices: [{ id: 'mistral/codestral' }] }).fits,
    ).toBe(true);
  });
  it('P7: refuses a profile for the other tool, and a mixed one in its own sentence', () => {
    expect(profileFit(profile({ name: 'C', scope: { kind: 'scoped', scope: 'codex' } }), 'claude-code')).toEqual({
      fits: false,
      reason: 'Codex only — this login is Claude Code',
    });
    expect(profileFit(profile({ name: 'C', scope: { kind: 'scoped', scope: 'codex' } }), 'codex')).toEqual({
      fits: true,
      notes: [],
    });
    expect(profileFit(profile({ name: 'M', scope: { kind: 'mixed', sentence: 'Profile M mixes.' } }), 'codex')).toEqual(
      {
        fits: false,
        reason: 'Profile M mixes.',
      },
    );
  });

  it('fits freely when the profile says nothing about the harness', () => {
    expect(profileFit(profile({ name: 'Bare', harnesses: [] }), 'codex')).toEqual({ fits: true, notes: [] });
  });

  it('refuses a profile with nothing for this harness, in the daemon’s words', () => {
    expect(profileFit(profileNamed('Claude hooks'), 'codex')).toEqual({
      fits: false,
      reason: 'Only Claude settings. Nothing here applies on Codex.',
    });
  });

  it('fits cleanly with no notes', () => {
    expect(profileFit(profileNamed('Default'), 'claude-code')).toEqual({ fits: true, notes: [] });
  });

  it('notes what is skipped and what is only partly supported', () => {
    expect(profileFit(profileNamed('Default'), 'codex')).toEqual({
      fits: true,
      notes: ['Claude settings will be skipped on Codex', 'Partly supported on Codex'],
    });
  });

  it('names Codex settings when Claude is the one skipping', () => {
    const skipping = profile({
      name: 'Odd',
      harnesses: [
        {
          harness: 'claude-code',
          available: { available: true },
          applied: [],
          skipped: [{ reference: 'settings/Codex settings', sentence: 'Skipped.' }],
          conflicts: [],
          partial: [],
        },
      ],
    });
    expect(profileFit(skipping, 'claude-code')).toEqual({
      fits: true,
      notes: ['Codex settings will be skipped on Claude Code'],
    });
  });
});

describe('profileSummary', () => {
  it('counts the parts for the named harness; the scope is the badge beside it', () => {
    expect(profileSummary(profileNamed('Default'), 'codex')).toBe('3 parts');
    expect(profileSummary(profileNamed('Default'), 'claude-code')).toBe('2 parts');
  });

  it('falls back to the first stack with no harness, or one the profile lacks', () => {
    expect(profileSummary(profileNamed('Review'))).toBe('2 parts');
    expect(profileSummary(profileNamed('Review'), undefined)).toBe('2 parts');
  });

  it('says no parts when the profile has no stack at all', () => {
    expect(profileSummary(profile({ name: 'Bare', layers: ['profile/Default'], harnesses: [] }), 'claude-code')).toBe(
      '0 parts',
    );
  });
});

describe('profilesFitFirst', () => {
  it('puts what this login can use first, each group in the catalogue order', () => {
    const codexOnly = profile({ name: 'Codex', scope: { kind: 'scoped', scope: 'codex' } });
    const generic = profile({ name: 'Shared' });
    const claudeOnly = profile({ name: 'Claude', scope: { kind: 'scoped', scope: 'claude-code' } });
    expect(
      profilesFitFirst([codexOnly, generic, claudeOnly], ['claude-code']).map(entry => entry.profile.name),
    ).toEqual(['Shared', 'Claude', 'Codex']);
  });
});

describe('runsHarness', () => {
  const codexOnly = profile({ name: 'Codex', scope: { kind: 'scoped', scope: 'codex' } });
  const generic = profile({ name: 'Shared' });
  const mixed = profile({ name: 'Old', scope: { kind: 'mixed', sentence: 'Mixed.' } });

  it('runs a one-CLI login’s CLI, whatever was chosen', () => {
    expect(runsHarness(['codex'], 'claude-code', generic)).toBe('codex');
    expect(runsHarness([], null)).toBeUndefined();
  });

  it('runs a dual login’s chosen CLI, else its profile’s scope, else its first', () => {
    expect(runsHarness(['claude-code', 'codex'], 'codex', generic)).toBe('codex');
    expect(runsHarness(['claude-code', 'codex'], null, codexOnly)).toBe('codex');
    expect(runsHarness(['claude-code', 'codex'], null, generic)).toBe('claude-code');
    expect(runsHarness(['claude-code', 'codex'], null, mixed)).toBe('claude-code');
    expect(runsHarness(['claude-code', 'codex'], null)).toBe('claude-code');
  });

  it('fits a Codex-only profile to a dual login by running Codex, unless Claude Code was chosen', () => {
    expect(profilesFitFirst([codexOnly, generic], ['claude-code', 'codex']).map(entry => entry.fit.fits)).toEqual([
      true,
      true,
    ]);
    expect(
      profilesFitFirst([codexOnly, generic], ['claude-code', 'codex'], 'claude-code').map(entry => [
        entry.profile.name,
        entry.fit.fits,
      ]),
    ).toEqual([
      ['Shared', true],
      ['Codex', false],
    ]);
  });
});

describe('harnessInstalled', () => {
  it('assumes yes until the machine has answered', () => {
    expect(harnessInstalled(null, 'codex')).toBe(true);
  });

  it('reads the machine’s tools', () => {
    expect(harnessInstalled(machine(), 'codex')).toBe(true);
    expect(
      harnessInstalled(
        machine({ tools: [{ harness: 'claude-code', label: 'Claude Code', installed: true, command: 'claude-code' }] }),
        'codex',
      ),
    ).toBe(false);
    expect(
      harnessInstalled(
        machine({ tools: [{ harness: 'codex', label: 'Codex', installed: false, command: 'codex' }] }),
        'codex',
      ),
    ).toBe(false);
  });
});

describe('launchLabel', () => {
  it('waits for an offline machine before anything else', () => {
    const blocked = runtime({ name: 'claude-default', launch: { available: false, reason: 'Sign in first.' } });
    expect(launchLabel(blocked, 'studio-mac', false)).toBe('Waiting for studio-mac');
    expect(launchLabel(runtimeNamed('claude-default'), 'studio-mac', false)).toBe('Waiting for studio-mac');
  });

  it('says Launch with the name, or why it cannot', () => {
    expect(launchLabel(runtimeNamed('claude-default'), 'studio-mac', true)).toBe('Launch Claude · personal');
    expect(
      launchLabel(
        runtime({ name: 'claude-default', launch: { available: false, reason: 'Sign in first.' } }),
        'studio-mac',
        true,
      ),
    ).toBe('Sign in first.');
  });
});

describe('models', () => {
  it('names the default model, or says what is missing', () => {
    expect(runtimeDefaultModel(runtimeNamed('claude-default'))).toBe('Sonnet 5.5');
    expect(runtimeDefaultModel(runtimeNamed('claude-review'))).toBe('Harness default');
    expect(runtimeDefaultModel(modelSetOf({ default: undefined }))).toBe('No model available');
  });

  it('names the models by their catalog label, and by the id when the catalog does not list it (O12 S2)', () => {
    const choice = (id: string, label: string) => ({ id, label, efforts: [], available: true });
    const withCatalog = {
      ...modelSetOf({
        models: [
          { id: 'claude-opus-5-5', available: true },
          { id: 'custom-x', available: true },
        ],
        declaredDefault: 'claude-opus-5-5',
        default: 'claude-opus-5-5',
      }),
      models: {
        catalog: {
          id: 'anthropic',
          label: 'Anthropic',
          origin: 'built-in',
          customIds: false,
          docs: 'https://example.test',
        },
        choices: [choice('claude-opus-5-5', 'Opus 5.5')],
        default: 'claude-opus-5-5',
      },
    } as RuntimeView;
    expect(runtimeDefaultModel(withCatalog)).toBe('Opus 5.5');
    expect(modelRows(withCatalog).map(row => row.name)).toEqual(['Opus 5.5', 'custom-x']);
  });

  it('lists the rows with what this login cannot use, and the default marked', () => {
    expect(modelRows(runtimeNamed('codex-default'))).toEqual([
      { id: 'GPT-6', name: 'GPT-6', available: true, isDefault: true },
      { id: 'Opus 5.5', name: 'Opus 5.5', available: false, isDefault: false },
    ]);
    expect(modelRows(runtimeNamed('claude-review'))).toEqual([]);
  });

  it('explains a harness that picks its own model', () => {
    expect(modelSetNote(runtimeNamed('claude-review'))).toBe(
      'No model set in this profile. The harness picks its own default.',
    );
  });

  it('says where the set came from when nothing is unusual', () => {
    expect(modelSetNote(runtimeNamed('claude-default'))).toBe('From the profile Default.');
  });

  it('appends the daemon’s note when it has one', () => {
    expect(modelSetNote(modelSetOf({ note: 'Opus is on the Max plan.' }))).toBe(
      'From the profile Default. Opus is on the Max plan.',
    );
  });

  it('says so when none of the models can be used', () => {
    expect(modelSetNote(modelSetOf({ default: undefined }))).toBe(
      "From the profile Default. None of its models are available on this login, so this runtime can't pick one.",
    );
  });

  it('says where the default moved to when the declared one is out', () => {
    expect(modelSetNote(runtimeNamed('codex-default'))).toBe(
      "From the profile Default. Its default, Opus 5.5, isn't available on this login, so this runtime starts on GPT-6, the first one that is.",
    );
  });
});

describe('layerRows', () => {
  it('lists layers newest first, with the notes a reader needs and the ones this harness skips', () => {
    expect(layerRows(profileNamed('Default'), COMPONENTS, 'codex')).toEqual([
      { reference: 'modelSets/Claude models', title: 'Model set · Claude models', notes: [], skipped: false },
      {
        reference: 'settings/Claude settings',
        title: 'Settings · Claude settings',
        notes: ['Claude Code only'],
        skipped: true,
      },
      {
        reference: 'skills/My skills',
        title: 'Skills · My skills',
        notes: ['Partly supported on Codex'],
        skipped: false,
      },
      {
        reference: 'instructions/Main instructions',
        title: 'Instructions · Main instructions',
        notes: [],
        skipped: false,
      },
    ]);
  });

  it('carries a part’s own warnings after its notes', () => {
    expect(layerRows(profileNamed('Claude hooks'), COMPONENTS, 'claude-code')).toEqual([
      {
        reference: 'hooks/Format on save',
        title: 'Hooks · Format on save',
        notes: ['Claude Code only', 'Command not found: fmt-hook'],
        skipped: false,
      },
    ]);
  });

  it('shows a profile used as a base', () => {
    expect(layerRows(profileNamed('Agent work'), COMPONENTS, 'claude-code').map(row => row.title)).toEqual([
      'Settings · Agent settings',
      'Profile · Default',
    ]);
    expect(layerRows(profileNamed('Review'), COMPONENTS, 'claude-code')).toEqual([
      { reference: 'profile/Default', title: 'Profile · Default', notes: ['Used as a base'], skipped: false },
    ]);
  });

  it('copes with no catalog, an unknown part, an unknown kind and a harness the profile lacks', () => {
    const odd = profile({
      name: 'Odd',
      layers: ['skills/Gone', 'mystery/Thing'],
      harnesses: [],
    });
    expect(layerRows(odd, null, 'claude-code')).toEqual([
      { reference: 'mystery/Thing', title: 'mystery · Thing', notes: [], skipped: false },
      { reference: 'skills/Gone', title: 'Skills · Gone', notes: [], skipped: false },
    ]);
    expect(layerRows(odd, COMPONENTS, 'codex').map(row => row.notes)).toEqual([[], []]);
  });

  it('never says "component" in a kind name', () => {
    expect(Object.values(KIND_NAMES).join(' ')).not.toMatch(/component/iu);
    expect(KIND_NAMES).toEqual({
      instructions: 'Instructions',
      mcp: 'MCP server',
      skills: 'Skills',
      settings: 'Settings',
      hooks: 'Hooks',
      modelSets: 'Model set',
    });
  });
});

describe('runtimeProfileLine', () => {
  it('counts layers, parts and what the harness skipped', () => {
    expect(runtimeProfileLine(runtimeNamed('codex-default'), profileNamed('Default'))).toBe(
      '4 layers · 3 parts · 1 skipped on Codex',
    );
  });

  it('leaves out skipped when none were and layers when the profile is gone', () => {
    expect(runtimeProfileLine(runtimeNamed('claude-default'), profileNamed('Review'))).toBe('1 layer · 2 parts');
    expect(runtimeProfileLine(runtimeNamed('claude-default'), undefined)).toBe('2 parts');
  });
});

describe('firstRuntimeFor', () => {
  const codexScoped = profile({ name: 'Codex work', scope: { kind: 'scoped', scope: 'codex' } });

  it('uses the profile a runtime of that CLI already runs, under a free name, and is not needed', () => {
    expect(firstRuntimeFor(['claude-code'], RUNTIMES.runtimes, PROFILES.profiles)).toEqual({
      harness: 'claude-code',
      profile: 'Default',
      name: 'claude-default-2',
      needed: false,
    });
  });

  it('takes the first profile that fits when no runtime runs that CLI, and is needed', () => {
    expect(firstRuntimeFor(['codex'], [], [codexScoped])).toEqual({
      harness: 'codex',
      profile: 'Codex work',
      name: 'codex-work',
      needed: true,
    });
  });

  it('moves on to the next CLI a login drives when no profile runs the first, else there is none', () => {
    expect(firstRuntimeFor(['claude-code', 'codex'], [], [codexScoped])?.harness).toBe('codex');
    expect(firstRuntimeFor(['claude-code'], [], [codexScoped])).toBeNull();
    expect(firstRuntimeFor([], RUNTIMES.runtimes, PROFILES.profiles)).toBeNull();
  });
});

const catalogOf = (choices: readonly Record<string, unknown>[], defaultModel?: string) => ({
  catalog: { id: 'c', label: 'Catalog', origin: 'built-in' as const, customIds: false, docs: 'https://example.test' },
  choices: choices.map(choice => ({ efforts: [], available: true, ...choice })),
  ...(defaultModel === undefined ? {} : { default: defaultModel }),
});

describe('runtimeRowModel: the model a tool starts with, in words only', () => {
  it('says the tool picks it when nothing names one', () => {
    expect(runtimeRowModel(runtimeNamed('claude-review'))).toBe('The tool picks the model');
  });

  it('names the model set’s default by its words', () => {
    expect(runtimeRowModel(runtimeNamed('claude-default'))).toBe('Sonnet 5.5');
    expect(
      runtimeRowModel(modelSetOf({ models: [{ id: 'claude-opus-5-5', available: true }], default: 'claude-opus-5-5' })),
    ).toBe('Opus 5.5');
  });

  it('says a model set none of whose models can be used', () => {
    expect(runtimeRowModel(modelSetOf({ default: undefined }))).toBe('No model available');
  });

  it('names the login’s own default by its list’s label, before the model set', () => {
    const view = {
      ...runtime({ name: 'r' }),
      models: catalogOf([{ id: 'opus[1m]', label: 'Opus 5.6 (catalog)' }], 'opus[1m]'),
    } as unknown as RuntimeView;
    expect(runtimeRowModel(view)).toBe('Opus 5.6 (catalog)');
    // With no list that knows the id, the words its own shape is made of.
    expect(runtimeRowModel({ ...view, models: catalogOf([], 'opus[1m]') } as unknown as RuntimeView)).toBe(
      'Opus (1M context)',
    );
  });

  it('names a catalog tool’s default, or says a model has to be chosen', () => {
    const catalog = (defaultModel?: string, ownDefault?: true) =>
      ({
        ...runtime({ name: 'r', harness: 'opencode' }),
        discovery: {
          ...(defaultModel === undefined ? {} : { default: defaultModel }),
          ...(ownDefault === true ? { ownDefault: true } : {}),
          choices: [{ id: 'deepseek/flash', label: 'DeepSeek Flash', efforts: [], available: true }],
        },
      }) as unknown as RuntimeView;
    expect(runtimeRowModel(catalog('deepseek/flash'))).toBe('DeepSeek Flash');
    expect(runtimeRowModel(catalog())).toBe('Choose a model');
    expect(modelSetNote(catalog())).toBe(
      'Choose a model when starting a ferret. No exact catalog default is available.',
    );
  });

  it('says the tool picks the model when the tool names its own default, in the row, the default and the note', () => {
    const own = {
      ...runtime({ name: 'r', harness: 'antigravity' }),
      discovery: {
        ownDefault: true,
        choices: [{ id: 'gemini-4-neon', label: 'Gemini 4 Neon', efforts: [], available: true }],
      },
    } as unknown as RuntimeView;
    expect(runtimeRowModel(own)).toBe('The tool picks the model');
    expect(runtimeDefaultModel(own)).toBe('The tool picks the model');
    expect(modelSetNote(own)).toBe('No model is named for this tool. A blank model starts on the tool’s own default.');
  });
});

describe('howItWorks: what a ferret on a runtime starts with', () => {
  const lines = (view: RuntimeView) => Object.fromEntries(howItWorks(view).map(line => [line.name, line.words]));
  const applied = (...refs: string[]): RuntimeView => ({
    ...runtime({ name: 'r' }),
    stack: { ...runtime({ name: 'r' }).stack, applied: refs },
  });

  it('says four lines, and a fifth only when settings or hooks are applied', () => {
    expect(howItWorks(runtime({ name: 'r' })).map(line => line.name)).toEqual([
      'Model',
      'Thinking',
      'Instructions',
      'Tools',
    ]);
    expect(howItWorks(applied('settings/Claude settings')).map(line => line.name)).toEqual([
      'Model',
      'Thinking',
      'Instructions',
      'Tools',
      'Settings',
    ]);
  });

  it('says what is not there in words, never an empty line', () => {
    const none = lines(applied());
    expect(none['Instructions']).toBe('None added');
    expect(none['Tools']).toBe('Only the ones it comes with');
    expect(none['Model']).toBe('Sonnet 5.5');
  });

  it('names what the profile really applies, by kind', () => {
    const view = lines(
      applied(
        'instructions/Main instructions',
        'instructions/House rules',
        'mcp/github',
        'skills/My skills',
        'settings/Claude settings',
        'hooks/Format on save',
        'modelSets/Claude models',
      ),
    );
    expect(view['Instructions']).toBe('Main instructions, House rules');
    expect(view['Tools']).toBe('Its own, and github, My skills');
    expect(view['Settings']).toBe('Claude settings, Format on save');
  });

  it('counts a long list instead of printing it', () => {
    const five = lines(applied(...['a', 'b', 'c', 'd', 'e'].map(name => `mcp/${name}`)));
    expect(five['Tools']).toBe('Its own, and a, b, c, d, e');
    const nine = lines(applied(...['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i'].map(name => `mcp/${name}`)));
    expect(nine['Tools']).toBe('Its own, and a, b, c, d and 5 more');
  });

  describe('thinking', () => {
    const thinking = (choices: readonly Record<string, unknown>[], start: string | undefined) =>
      lines({ ...runtime({ name: 'r' }), models: catalogOf(choices, start) } as unknown as RuntimeView)['Thinking'];

    it('is left to the person when the starting model is not in the list', () => {
      expect(thinking([{ id: 'a' }], 'zzz')).toBe('Picked when you start a ferret');
      expect(thinking([], undefined)).toBe('Picked when you start a ferret');
    });

    it('says a model with no thinking levels has none', () => {
      expect(thinking([{ id: 'a', efforts: [] }], 'a')).toBe('This model has no thinking levels');
    });

    it('names the level the model starts at, and says it can be changed', () => {
      expect(thinking([{ id: 'a', efforts: ['low', 'high'], defaultEffort: 'high' }], 'a')).toBe(
        'High, unless you pick another when you start a ferret',
      );
    });

    it('leaves the level to the person when the model names none', () => {
      expect(thinking([{ id: 'a', efforts: ['low', 'high'] }], 'a')).toBe('Picked when you start a ferret');
    });
  });
});

describe('sharedWith: what else a change here changes', () => {
  const profileUsedBy = (...names: string[]) => ({ ...profileNamed('Default'), usedBy: names });

  it('says nothing for a profile that is not on the machine, or that only this runtime uses', () => {
    expect(sharedWith(runtime({ name: 'a' }), undefined)).toBeNull();
    expect(sharedWith(runtime({ name: 'a' }), profileUsedBy('a'))).toBeNull();
    expect(sharedWith(runtime({ name: 'a' }), profileUsedBy())).toBeNull();
  });

  it('says one other runtime in the singular, and several in the plural', () => {
    expect(sharedWith(runtime({ name: 'a' }), profileUsedBy('a', 'b'))).toBe(
      '1 other runtime works the same way: a change here changes it too.',
    );
    expect(sharedWith(runtime({ name: 'a' }), profileUsedBy('a', 'b', 'c', 'd'))).toBe(
      '3 other runtimes work the same way: a change here changes them too.',
    );
  });
});

describe('runtimeModelWords: the model a ferret starts on, in words', () => {
  it('is nothing when the model is left to the harness or picked at the start', () => {
    expect(runtimeModelWords(runtime({ name: 'a', modelSet: { source: 'harness-default' } }))).toBeUndefined();
  });

  it('reads a model set’s default, and a model list’s default by its label', () => {
    expect(runtimeModelWords(runtime({ name: 'a' }))).toBe('Sonnet 5.5');
    const listed = runtime({
      name: 'b',
      modelSet: { source: 'harness-default' },
      models: {
        catalog: { id: 'c', label: 'C', origin: 'built-in', customIds: false, docs: 'https://example.test' },
        default: 'glm-5.3',
        choices: [{ id: 'glm-5.3', label: 'GLM-5.3', efforts: [], available: true }],
      },
    } as never);
    expect(runtimeModelWords(listed)).toBe('GLM-5.3');
  });

  it('puts what the tool itself reports above both', () => {
    const native = runtime({
      name: 'c',
      discovery: {
        default: 'deepseek/flash',
        choices: [{ id: 'deepseek/flash', label: 'DeepSeek Flash', available: true, efforts: [] }],
      },
    } as never);
    expect(runtimeModelWords(native)).toBe('DeepSeek Flash');
  });
});

describe('sharedAccountWords', () => {
  it('names two runtimes on one account, and three', () => {
    expect(sharedAccountWords(['antigravity', 'antigravity-2'])).toBe(
      'antigravity and antigravity-2 will both use this account and share its limits.',
    );
    expect(sharedAccountWords(['antigravity', 'antigravity-2', 'antigravity-3'])).toBe(
      'antigravity, antigravity-2 and antigravity-3 will all use this account and share its limits.',
    );
  });
});

describe('paysWithKey', () => {
  type Login = NonNullable<Parameters<typeof paysWithKey>[0]>;
  const secret = (name: string, more: object = {}) => ({ name, kind: 'secret', secrets: [name], set: true, ...more });
  const keyed = (variables: readonly object[], more: object = {}) =>
    ({ store: 'environment', environment: { variables, ...more } }) as unknown as Login;

  it('names the key once, however often the login hands it out', () => {
    expect(paysWithKey(keyed([secret('KIRO_API_KEY')]), 'kiro')).toBe('This runtime pays with the key KIRO_API_KEY.');
    const twice = [secret('GLM_KEY'), { ...secret('GLM_KEY'), name: 'OTHER_NAME' }];
    expect(paysWithKey(keyed(twice), 'codex')).toBe('This runtime pays with the key GLM_KEY.');
  });

  it('says a key of the login when it cannot tell which', () => {
    expect(paysWithKey(keyed([secret('A_KEY'), secret('B_KEY')]), 'codex')).toBe(
      'This runtime pays with a key of this login: A_KEY, B_KEY.',
    );
  });

  const plain = (name: string, more: object = {}) => ({ name, kind: 'plain', value: 'x', ...more });
  const claude = { harness: 'claude-code' };
  const codex = { harness: 'codex' };
  const opencode = { tool: 'opencode' };

  it('a tool with a part of its own: that part, or for Claude Code and Codex the shared ones too', () => {
    const halves = keyed([secret('A_KEY', claude), secret('B_KEY', codex), secret('C_KEY', opencode)]);
    expect(paysWithKey(halves, 'codex')).toBe('This runtime pays with the key B_KEY.');
    expect(paysWithKey(halves, 'opencode')).toBe('This runtime pays with the key C_KEY.');
    const shared = keyed([secret('TOP_KEY'), secret('B_KEY', codex)]);
    expect(paysWithKey(shared, 'claude-code')).toBe('This runtime pays with the key TOP_KEY.');
    expect(paysWithKey(shared, 'codex')).toBe('This runtime pays with a key of this login: TOP_KEY, B_KEY.');
  });

  it('never names the key of the other CLI, when this one is on a plan’s token or on a server without a key', () => {
    const token = keyed([secret('CLAUDE_CODE_OAUTH_TOKEN', claude), secret('OPENAI_API_KEY', codex)]);
    expect(paysWithKey(token, 'claude-code')).toBeUndefined();
    const claudeOnServer = keyed([plain('ANTHROPIC_BASE_URL', claude), secret('OPENAI_API_KEY', codex)]);
    expect(paysWithKey(claudeOnServer, 'claude-code')).toBeUndefined();
    const codexOnServer = keyed([secret('GLM_KEY', claude), plain('OPENAI_BASE_URL', codex)]);
    expect(paysWithKey(codexOnServer, 'codex')).toBeUndefined();
  });

  it('never names a key for a tool whose own part has none', () => {
    const noKey = keyed([secret('GLM_KEY', claude), plain('OPENCODE_THING', opencode)]);
    expect(paysWithKey(noKey, 'opencode')).toBeUndefined();
  });

  it('a tool without a part is given both CLI parts, and no other tool’s', () => {
    expect(paysWithKey(keyed([secret('GLM_KEY', claude), secret('GLM_KEY', codex)]), 'opencode')).toBe(
      'This runtime pays with the key GLM_KEY.',
    );
    expect(paysWithKey(keyed([secret('C_KEY', opencode)]), 'dsh')).toBeUndefined();
  });

  it('Kiro pays with its own key alone, wherever that stands, and no other tool pays with it', () => {
    const beside = keyed([secret('OTHER_KEY'), secret('KIRO_API_KEY', codex)]);
    expect(paysWithKey(beside, 'kiro')).toBe('This runtime pays with the key KIRO_API_KEY.');
    expect(paysWithKey(beside, 'codex')).toBe('This runtime pays with the key OTHER_KEY.');
    expect(paysWithKey(keyed([secret('OTHER_KEY')]), 'kiro')).toBeUndefined();
  });

  it('a part’s own variable stands in the place of the shared one of its name, also when it holds no key', () => {
    const over = (own: object) => keyed([secret('AUTH'), { ...own, name: 'AUTH', ...codex }]);
    expect(paysWithKey(over(secret('MINE')), 'codex')).toBe('This runtime pays with the key MINE.');
    expect(paysWithKey(over(plain('AUTH')), 'codex')).toBeUndefined();
    expect(paysWithKey(over(plain('AUTH')), 'claude-code')).toBe('This runtime pays with the key AUTH.');
  });

  it('says nothing for a part that rests', () => {
    const resting = (half: string) => keyed([secret('A_KEY')], { restingParts: [{ half }] });
    expect(paysWithKey(resting('codex'), 'codex')).toBeUndefined();
    expect(paysWithKey(resting('claude'), 'claude-code')).toBeUndefined();
    expect(paysWithKey(resting('claude'), 'codex')).toBe('This runtime pays with the key A_KEY.');
    expect(paysWithKey(resting('claude'), 'opencode')).toBeUndefined();
  });

  it('says nothing of a sign-in, of a plan’s token, of a server without a key, or of a login that is not there', () => {
    expect(paysWithKey(undefined, 'kiro')).toBeUndefined();
    expect(paysWithKey({ store: 'host' } as Login, 'kiro')).toBeUndefined();
    expect(paysWithKey(keyed([secret('CLAUDE_CODE_OAUTH_TOKEN')]), 'claude-code')).toBeUndefined();
    expect(paysWithKey(keyed([{ name: 'OPENAI_BASE_URL', kind: 'plain', value: 'x' }]), 'codex')).toBeUndefined();
  });
});
