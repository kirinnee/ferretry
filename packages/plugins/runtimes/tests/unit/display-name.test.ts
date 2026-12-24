import { describe, expect, it } from 'bun:test';
import {
  type RuntimeNameSource,
  harnessWord,
  isMachineMadeRuntimeName,
  loginDisplayName,
  modelDisplayName,
  modelWords,
  profileDisplayName,
  runtimeAccounts,
  runtimeAccountsFrom,
  runtimeDisplayName,
  runtimeToolName,
  terminalSignInWords,
} from '../../contract/index.ts';

const source = (overrides: Partial<RuntimeNameSource> & Pick<RuntimeNameSource, 'harness'>): RuntimeNameSource => ({
  name: overrides.harness === 'codex' ? 'codex-you' : 'claude-you',
  credential: { id: overrides.harness === 'codex' ? 'codex-you' : 'claude-you', store: 'host' },
  ...overrides,
});

describe('how a runtime is named for a person (O9-5)', () => {
  it('names every kind of login by where its sign-in comes from', () => {
    const rows: readonly (readonly [string, RuntimeNameSource, string])[] = [
      ['Claude on the terminal sign-in', source({ harness: 'claude-code' }), 'Claude · signed in on this machine'],
      ['Codex on the terminal sign-in', source({ harness: 'codex' }), 'Codex · signed in on this machine'],
      [
        'Claude signed in inside Ferretry',
        source({ harness: 'claude-code', credential: { id: 'work', store: 'ferretry' } }),
        'Claude · Claude.ai sign-in',
      ],
      [
        'Codex signed in inside Ferretry',
        source({ harness: 'codex', credential: { id: 'work', store: 'ferretry' } }),
        'Codex · ChatGPT sign-in',
      ],
      [
        'a key with no provider named',
        source({ harness: 'claude-code', credential: { id: 'key', store: 'environment' } }),
        'Claude · API key',
      ],
      [
        'a Codex key with no provider named',
        source({ harness: 'codex', credential: { id: 'key', store: 'environment' } }),
        'Codex · API key',
      ],
      [
        'a key of a named provider',
        source({
          harness: 'claude-code',
          credential: { id: 'glm', store: 'environment' },
          models: { catalog: { label: 'GLM / Z.ai' } },
        }),
        'Claude · GLM / Z.ai',
      ],
    ];
    for (const [, input, expected] of rows) expect(runtimeDisplayName(input)).toBe(expected);
  });

  it('appends the label the owner gave the login', () => {
    expect(
      runtimeDisplayName(
        source({ harness: 'claude-code', credential: { id: 'claude-you', store: 'host', label: 'work' } }),
      ),
    ).toBe('Claude · signed in on this machine (work)');
    expect(
      runtimeDisplayName(source({ harness: 'codex', credential: { id: 'codex-you', store: 'host', label: '  ' } })),
    ).toBe('Codex · signed in on this machine');
  });

  it('shows a name the owner chose exactly as typed', () => {
    expect(runtimeDisplayName(source({ harness: 'claude-code', name: 'Atelier' }))).toBe('Atelier');
    expect(runtimeDisplayName(source({ harness: 'codex', name: 'reviewer' }))).toBe('reviewer');
    // The other CLI's word is not this runtime's own machine-made shape.
    expect(runtimeDisplayName(source({ harness: 'claude-code', name: 'codex-fast' }))).toBe('codex-fast');
  });

  it('shows a name the owner typed as typed, even when it is spelled like a generated one (E-296)', () => {
    const typed = source({
      harness: 'claude-code',
      name: 'claude-work',
      namedByOwner: true,
      credential: { id: 'claude-you', store: 'host' },
    });
    expect(runtimeDisplayName(typed)).toBe('claude-work');
    // The same record without the proof reads the way it always did.
    const { namedByOwner: _proof, ...unproved } = typed;
    expect(runtimeDisplayName(unproved)).toBe('Claude · signed in on this machine');
    // It neither takes a twin's suffix nor gives one.
    const made = source({ harness: 'claude-code', name: 'claude-default', profile: 'Default' });
    expect(runtimeDisplayName(typed, [typed, made])).toBe('claude-work');
    expect(runtimeDisplayName(made, [typed, made])).toBe('Claude · signed in on this machine');
    expect(isMachineMadeRuntimeName(typed)).toBe(false);
  });

  it('reads the names the machine makes as machine-made', () => {
    const claude = source({ harness: 'claude-code' });
    for (const name of ['claude-you', 'claude-default', 'claude-default-2', 'claude']) {
      expect(isMachineMadeRuntimeName({ ...claude, name })).toBe(true);
    }
    // A derived runtime is named by its login's id, whatever that id is spelled like.
    expect(isMachineMadeRuntimeName({ ...claude, name: 'work', credential: { id: 'work', store: 'ferretry' } })).toBe(
      true,
    );
    expect(isMachineMadeRuntimeName({ ...claude, name: 'Claude Atelier' })).toBe(false);
  });

  it('tells two runtimes on one login apart by their profile, and by their stored name when that is the same too', () => {
    const first = source({ harness: 'claude-code', name: 'claude-default', profile: 'Default' });
    const second = source({ harness: 'claude-code', name: 'claude-atomi', profile: 'Atomi' });
    const owned = source({ harness: 'claude-code', name: 'Atelier' });
    const other = source({ harness: 'codex' });
    expect(runtimeDisplayName(first, [first, second, owned, other])).toBe(
      'Claude · signed in on this machine — Default profile',
    );
    expect(runtimeDisplayName(second, [first, second])).toBe('Claude · signed in on this machine — Atomi profile');
    const same = source({ harness: 'claude-code', name: 'claude-twin', profile: 'Default' });
    expect(runtimeDisplayName(same, [first, same])).toBe('Claude · signed in on this machine — claude-twin');
    expect(runtimeDisplayName(first, [first, same])).toBe('Claude · signed in on this machine — claude-default');
    // Alone on its login, a runtime reads plainly; a runtime the owner named never takes the suffix or gives one.
    expect(runtimeDisplayName(first, [first, owned, other])).toBe('Claude · signed in on this machine');
    expect(runtimeDisplayName(owned, [first, second, owned])).toBe('Atelier');
  });

  it('tells two accounts apart by what their login shows, never by a credential', () => {
    const one = source({ harness: 'claude-code', name: 'claude-you', credential: { id: 'login-a', store: 'host' } });
    const two = source({ harness: 'claude-code', name: 'claude-you-2', credential: { id: 'login-b', store: 'host' } });
    const accounts = runtimeAccounts([
      { id: 'login-a', email: 'kirin@one.example', status: {} },
      { id: 'login-b', email: 'kirin@two.example', status: {} },
    ]);
    expect(runtimeDisplayName(one, [one, two], accounts)).toBe(
      'Claude · signed in on this machine — kirin@one.example',
    );
    expect(runtimeDisplayName(two, [one, two], accounts)).toBe(
      'Claude · signed in on this machine — kirin@two.example',
    );
    // Without the account words the stored names are the only thing left, as before.
    expect(runtimeDisplayName(one, [one, two])).toBe('Claude · signed in on this machine — claude-you');
    // A login that shows a plan and no email is told apart by its plan.
    const plans = runtimeAccounts([
      { id: 'login-a', status: { planType: 'Pro' } },
      { id: 'login-b', status: { planType: 'Plus' } },
    ]);
    expect(runtimeDisplayName(two, [one, two], plans)).toBe('Claude · signed in on this machine — Plus');
  });

  it('falls back to profile, then stored name, when both runtimes are on one account', () => {
    const one = source({
      harness: 'claude-code',
      name: 'claude-you',
      profile: 'Default',
      credential: { id: 'a', store: 'host' },
    });
    const two = source({
      harness: 'claude-code',
      name: 'claude-you-2',
      profile: 'Fast',
      credential: { id: 'b', store: 'host' },
    });
    const same = runtimeAccounts([
      { id: 'a', email: 'kirin@one.example', status: {} },
      { id: 'b', email: 'kirin@one.example', status: {} },
    ]);
    expect(runtimeDisplayName(one, [one, two], same)).toBe('Claude · signed in on this machine — Default profile');
    expect(runtimeDisplayName(two, [one, two], same)).toBe('Claude · signed in on this machine — Fast profile');
  });

  it('reads the account words out of a login list answer, and out of nothing when it is not one', () => {
    const answer = {
      format: 1,
      logins: [
        { id: 'a', email: 'kirin@one.example', status: { word: 'ready' }, token: 'never-read' },
        { id: 'b', status: { word: 'ready', planType: 'Pro' } },
        { id: 'c', status: { word: 'ready' } },
      ],
    };
    expect([...runtimeAccountsFrom(answer)]).toEqual([
      ['a', 'kirin@one.example'],
      ['b', 'Pro'],
    ]);
    expect(runtimeAccountsFrom(undefined).size).toBe(0);
    expect(runtimeAccountsFrom({ logins: 'no' }).size).toBe(0);
  });

  it('says the harness in the words a person uses', () => {
    expect(harnessWord('claude-code')).toBe('Claude');
    expect(harnessWord('codex')).toBe('Codex');
  });

  it('names a login the way its runtime is named, never by its stored id', () => {
    const login = (id: string, extra: object = {}) => ({
      id,
      harness: 'claude-code' as const,
      store: 'host' as const,
      status: {},
      ...extra,
    });
    expect(loginDisplayName(login('claude-you'))).toBe('Claude · signed in on this machine');
    expect(loginDisplayName(login('claude-qa-fake-key', { store: 'environment', label: 'qa' }))).toBe(
      'Claude · API key (qa)',
    );
    expect(
      loginDisplayName(
        login('claude-qa-fake-key', { store: 'environment', environment: { preset: { label: 'Anthropic' } } }),
      ),
    ).toBe('Claude · Anthropic');
    // Two logins of one kind are told apart by their account, as their runtimes are.
    const one = login('a', { email: 'kirin@one.example' });
    const two = login('b', { email: 'kirin@two.example' });
    expect(loginDisplayName(one, [one, two])).toBe('Claude · signed in on this machine — kirin@one.example');
    expect(loginDisplayName(two, [one, two])).toBe('Claude · signed in on this machine — kirin@two.example');
  });

  it('names the built-in profiles in words and leaves the owner’s own profile as typed', () => {
    expect(profileDisplayName('ferretry-codex')).toBe('Ferretry standard for Codex');
    expect(profileDisplayName('ferretry-claude-code')).toBe('Ferretry standard for Claude');
    expect(profileDisplayName('ferretry-claude-pinned-opus-5')).toBe('Ferretry standard for Claude, pinned to opus-5');
    expect(profileDisplayName('ferretry-claude-pinned-opus-5-own')).toBe(
      "Ferretry standard for Claude, pinned to opus-5 (this machine's own)",
    );
    expect(profileDisplayName('Review')).toBe('Review');
    expect(profileDisplayName('ferretry-codexy')).toBe('ferretry-codexy');
  });

  it('names the profiles an import makes in words, never as claude-default', () => {
    expect(profileDisplayName('claude-default')).toBe('Your Claude setup');
    expect(profileDisplayName('codex-default')).toBe('Your Codex setup');
    expect(profileDisplayName('codex-default-2')).toBe('Your Codex setup (2)');
    expect(profileDisplayName('claude-starter')).toBe('Claude starter');
    // Only the two words an import uses: a profile the owner made with a similar name stays as typed.
    expect(profileDisplayName('claude-review')).toBe('claude-review');
  });
});

describe('model names and the terminal sign-in words (O12 S2)', () => {
  const choices = [{ id: 'claude-opus-5-5', label: 'Opus 5.5' }, { id: 'claude-haiku-5-5' }];

  it('names a model by its catalog label and falls back to the id', () => {
    expect(modelDisplayName('claude-opus-5-5', choices)).toBe('Opus 5.5');
    expect(modelDisplayName('claude-haiku-5-5', choices)).toBe('claude-haiku-5-5');
    expect(modelDisplayName('gpt-6.1-sol')).toBe('gpt-6.1-sol');
    expect(modelDisplayName('gpt-6.1-sol', choices)).toBe('gpt-6.1-sol');
  });

  it('never calls a terminal sign-in Ferretry cannot see "ready"', () => {
    expect(terminalSignInWords('host', 'ready')).toBe('Uses the sign-in on this machine');
    expect(terminalSignInWords('host', 'needs_sign_in')).toBeUndefined();
    expect(terminalSignInWords('ferretry', 'ready')).toBeUndefined();
    expect(terminalSignInWords('environment', 'ready')).toBeUndefined();
  });
});

describe('runtimeToolName: the tool a runtime runs its ferrets in', () => {
  it('is the tool as a person says it, its own display name first', () => {
    expect(runtimeToolName({ harness: 'claude-code' })).toBe('Claude Code');
    expect(runtimeToolName({ harness: 'codex' })).toBe('Codex');
    expect(runtimeToolName({ harness: 'opencode', harnessDisplayName: 'OpenCode' })).toBe('OpenCode');
    expect(runtimeToolName({ harness: 'claude-code', harnessDisplayName: 'Claude' })).toBe('Claude');
  });

  it('says a tool it has no words for as it is', () => {
    expect(runtimeToolName({ harness: 'dsh' })).toBe('dsh');
  });
});

describe('modelWords: a model as a person says it', () => {
  const choices = [{ id: 'opus[1m]', label: 'Opus (catalog)' }, { id: 'raw' }];

  it('takes the name its login’s list gives it', () => {
    expect(modelWords('opus[1m]', choices)).toBe('Opus (catalog)');
  });

  it('falls back to the words a Claude id is made of', () => {
    expect(modelWords('opus')).toBe('Opus');
    expect(modelWords('sonnet')).toBe('Sonnet');
    expect(modelWords('haiku')).toBe('Haiku');
    expect(modelWords('fable')).toBe('Fable');
    expect(modelWords('opus[1m]')).toBe('Opus (1M context)');
    expect(modelWords('claude-opus-5-5')).toBe('Opus 5.5');
    expect(modelWords('claude-sonnet-5')).toBe('Sonnet 5');
    expect(modelWords('claude-opus-5-5[1m]')).toBe('Opus 5.5 (1M context)');
  });

  it('falls back to the words a GPT id is made of', () => {
    expect(modelWords('gpt-6')).toBe('GPT-6');
    expect(modelWords('gpt-6-sol')).toBe('GPT-6 Sol');
    expect(modelWords('gpt-6.2-sol-high')).toBe('GPT-6.2 Sol High');
  });

  it('leaves an id of any other shape as it is, even when a list holds it with no label', () => {
    expect(modelWords('glm-5.3')).toBe('glm-5.3');
    expect(modelWords('raw', choices)).toBe('raw');
    expect(modelWords('deepseek/flash', [])).toBe('deepseek/flash');
  });
});
