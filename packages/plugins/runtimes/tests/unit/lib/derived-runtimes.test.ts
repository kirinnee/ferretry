/**
 * A ready login yields a usable runtime with no step: derived at read time from the logins, never written, and any
 * runtime the owner made for the same login wins. An old file that still carries `agent` is read and the field dropped.
 */
import { describe, expect, it } from 'bun:test';
import type { EnvironmentLoginTemplate } from '@ferretry/plugin-logins/contract';
import { sampleLogin } from '@ferretry/plugin-logins/contract/testing';
import { TEST_STARTERS } from '../../support/starters.ts';
import type { ModelSetFile, ProfileFile, RuntimeFile } from '../../../contract/index.ts';
import {
  derivedRuntimeName,
  deriveRuntimes,
  loginOfPinKey,
  pinGoneSentence,
  pinKey,
  withDerived,
} from '../../../daemon/lib/account/derived-runtimes.ts';
import { stableSuffix } from '../../../contract/derived-name.ts';
import { isRuntimeName, resolveDefaultRuntime } from '../../../daemon/lib/account/schema.ts';
import {
  assembleRuntimesModel,
  NO_COMPONENTS,
  type RuntimesFiles,
} from '../../../daemon/lib/account/runtimes-model.ts';
import { REAL_KITS } from '../../support/real-kits.ts';

const none = {
  starters: TEST_STARTERS,
  runtimes: new Map<string, RuntimeFile>(),
  profiles: new Map<string, ProfileFile>(),
  modelSets: new Map<string, ModelSetFile>(),
  kits: REAL_KITS,
};

/** Logins' clean variable templates for the given environment logins (what a derived runtime on one needs). */
const templatesFor = (...ids: readonly string[]): ReadonlyMap<string, EnvironmentLoginTemplate> =>
  new Map(ids.map(id => [id, { kind: 'templates', id, harness: 'claude-code' } as EnvironmentLoginTemplate]));

const notReady = sampleLogin('claude-out', {
  store: 'ferretry',
  status: {
    word: 'needs_sign_in',
    label: 'Needs sign-in',
    reason: 'access_current',
    explanation: 'Sign in again.',
    lastCheckInconclusive: false,
  },
});

const files = (overrides: Partial<RuntimesFiles> = {}): RuntimesFiles => ({
  ...none,
  settings: undefined,
  logins: [],
  templates: new Map(),
  components: NO_COMPONENTS,
  ...overrides,
});

describe('runtimes derived from logins', () => {
  it('gives every ready login a runtime on Ferretry’s default profile, Claude and Codex alike', () => {
    const derived = deriveRuntimes({
      ...none,
      logins: [
        sampleLogin('acorn', { store: 'ferretry' }),
        sampleLogin('personal', { harness: 'codex', harnesses: ['codex'] }),
        sampleLogin('third', { store: 'ferretry' }),
      ],
    });

    expect([...derived.runtimes.keys()].toSorted()).toEqual(['acorn', 'personal', 'third']);
    expect(derived.runtimes.get('acorn')).toEqual({ login: 'acorn', profile: 'ferretry-claude' });
    expect(derived.runtimes.get('personal')).toEqual({ login: 'personal', profile: 'ferretry-codex' });
    expect([...derived.profiles.keys()].toSorted()).toEqual(['ferretry-claude', 'ferretry-codex']);
    expect(derived.profiles.get('ferretry-claude')?.contents).toEqual([
      'modelSets/ferretry-claude',
      'instructions/ferretry-work-alone',
      'settings/ferretry-claude-comfort',
    ]);
    expect(derived.profiles.get('ferretry-codex')?.contents).toEqual([
      'modelSets/ferretry-codex',
      'instructions/ferretry-work-alone',
    ]);
    expect(derived.modelSets.get('ferretry-codex')?.models.length).toBe(1);
  });

  it('gives a login that is not ready nothing', () => {
    expect(deriveRuntimes({ ...none, logins: [notReady] }).runtimes.size).toBe(0);
  });

  it('gives a ready environment login (a key or endpoint) a runtime too, on the profile of its harness', () => {
    const derived = deriveRuntimes({
      ...none,
      templates: templatesFor('kimi-key', 'local-codex'),
      logins: [
        sampleLogin('kimi-key', { store: 'environment' }),
        sampleLogin('local-codex', { store: 'environment', harness: 'codex', harnesses: ['codex'] }),
      ],
    });

    expect(derived.runtimes.get('kimi-key')).toEqual({ login: 'kimi-key', profile: 'ferretry-claude' });
    expect(derived.runtimes.get('local-codex')).toEqual({ login: 'local-codex', profile: 'ferretry-codex' });
  });

  it('gives an environment login whose templates Logins withheld or could not give NO runtime (it would be a stand-in)', () => {
    const key = sampleLogin('kimi-key', { store: 'environment' });
    const withheld = new Map<string, EnvironmentLoginTemplate>([
      ['kimi-key', { kind: 'withheld', id: 'kimi-key', harness: 'claude-code', variables: ['MOONSHOT_API_KEY'] }],
    ]);

    expect(deriveRuntimes({ ...none, logins: [key], templates: withheld }).runtimes.size).toBe(0);
    expect(deriveRuntimes({ ...none, logins: [key], templates: undefined }).runtimes.size).toBe(0);
    expect(deriveRuntimes({ ...none, logins: [key], templates: templatesFor('kimi-key') }).runtimes.size).toBe(1);
  });

  it('names a clashing login by its id and a short suffix of THAT id alone, never -2/-3', () => {
    const own = new Map([['acorn', { login: 'other', profile: 'mine' } as RuntimeFile]]);
    const derived = deriveRuntimes({ ...none, runtimes: own, logins: [sampleLogin('acorn', { store: 'ferretry' })] });

    const name = `acorn-${stableSuffix('acorn')}`;
    expect([...derived.runtimes.keys()]).toEqual([name]);
    expect(derived.runtimes.get(name)).toEqual({ login: 'acorn', profile: 'ferretry-claude' });
    expect(stableSuffix('acorn')).toMatch(/^[0-9a-z]{5}$/);
    expect(stableSuffix('acorn')).not.toBe(stableSuffix('acorn-b'));
  });

  it('never lets another login’s plain id be taken by a suffixed name', () => {
    const own = new Map([['acorn', { login: 'other', profile: 'mine' } as RuntimeFile]]);
    const taker = `acorn-${stableSuffix('acorn')}`;
    const derived = deriveRuntimes({
      ...none,
      runtimes: own,
      logins: [sampleLogin('acorn', { store: 'ferretry' }), sampleLogin(taker, { store: 'ferretry' })],
    });

    expect(derived.runtimes.get(taker)).toEqual({ login: taker, profile: 'ferretry-claude' });
    expect(derived.runtimes.size).toBe(1);
  });

  it('PROOF (a name is stable): logins work and work-2 and an explicit runtime that clashes; delete one, every surviving name → login mapping is unchanged', () => {
    // Arrange — the owner's runtime "work" is on another login, so login "work" must take a suffixed name
    const own = new Map([['work', { login: 'other', profile: 'mine' } as RuntimeFile]]);
    const other = sampleLogin('other', { store: 'ferretry' });
    const work = sampleLogin('work', { store: 'ferretry' });
    const work2 = sampleLogin('work-2', { store: 'ferretry' });
    const on = (...logins: ReturnType<typeof sampleLogin>[]) =>
      deriveRuntimes({ ...none, runtimes: own, logins }).runtimes;
    const mapping = (runtimes: ReadonlyMap<string, RuntimeFile>) =>
      Object.fromEntries([...runtimes].map(([name, file]) => [name, file.login]));

    // Act
    const all = mapping(on(other, work, work2));
    const withoutWork2 = mapping(on(other, work));
    const withoutWork = mapping(on(other, work2));

    // Assert — a name never moves to another login; the deleted login's name is simply gone
    const workName = `work-${stableSuffix('work')}`;
    expect(all).toEqual({ [workName]: 'work', 'work-2': 'work-2' });
    expect(withoutWork2).toEqual({ [workName]: 'work' });
    expect(withoutWork).toEqual({ 'work-2': 'work-2' });
    for (const [name, login] of Object.entries(withoutWork2)) expect(all[name]).toBe(login);
    for (const [name, login] of Object.entries(withoutWork)) expect(all[name]).toBe(login);
    expect(Object.keys(withoutWork2)).not.toContain('work-2');
  });

  it('gives every login the same name whatever order the logins are listed in', () => {
    const own = new Map([['a', { login: 'other', profile: 'mine' } as RuntimeFile]]);
    const first = sampleLogin('a', { store: 'ferretry' });
    const second = sampleLogin('a-2', { store: 'ferretry' });
    const forward = deriveRuntimes({ ...none, runtimes: own, logins: [first, second] });
    const backward = deriveRuntimes({ ...none, runtimes: own, logins: [second, first] });

    expect([...forward.runtimes.entries()].toSorted()).toEqual([...backward.runtimes.entries()].toSorted());
    expect(forward.runtimes.get(`a-${stableSuffix('a')}`)?.login).toBe('a');
    expect(forward.runtimes.get('a-2')?.login).toBe('a-2');
  });

  it('runs a login that drives both CLIs on the first installed one, Claude first, and says which', () => {
    const both = sampleLogin('gateway', {
      store: 'environment',
      harness: 'claude-code',
      harnesses: ['claude-code', 'codex'],
    });
    const on = (installed: readonly ('claude' | 'codex')[] | undefined) =>
      deriveRuntimes({ ...none, logins: [both], installed, templates: templatesFor('gateway') }).runtimes.get(
        'gateway',
      );

    expect(on(['claude', 'codex'])).toEqual({ login: 'gateway', profile: 'ferretry-claude', harness: 'claude-code' });
    expect(on(['codex'])).toEqual({ login: 'gateway', profile: 'ferretry-codex', harness: 'codex' });
    // Nothing installed: no runtime. Not known: the first it drives.
    expect(on([])).toBeUndefined();
    expect(on(undefined)?.harness).toBe('claude-code');
  });

  it('derivedRuntimeName: its own id when free, else id plus its own suffix, nothing when that is taken too or the id is refused', () => {
    expect(derivedRuntimeName('kimi', () => false)).toBe('kimi');
    expect(derivedRuntimeName('kimi', name => name === 'kimi')).toBe(`kimi-${stableSuffix('kimi')}`);
    expect(derivedRuntimeName('kimi', () => true)).toBeUndefined();
    expect(derivedRuntimeName('Not A Name!', () => false)).toBeUndefined();
    // A 64-character id still yields a valid name
    const long = 'a'.repeat(64);
    expect(isRuntimeName(derivedRuntimeName(long, name => name === long) ?? '')).toBe(true);
  });

  it('gives a login NO runtime when none of the CLIs it drives is installed here, and keeps one whose CLI is', () => {
    const claudeOnly = sampleLogin('claude-key', { store: 'environment' });
    const both = sampleLogin('gateway', { store: 'environment', harnesses: ['claude-code', 'codex'] });
    const on = (installed: readonly ('claude' | 'codex')[] | undefined) =>
      [
        ...deriveRuntimes({
          ...none,
          logins: [claudeOnly, both],
          installed,
          templates: templatesFor('claude-key', 'gateway'),
        }).runtimes.keys(),
      ].toSorted();

    // Codex only: the Claude-only key login is NOT offered a runtime (its CLI is absent); the both-CLI one runs on Codex
    expect(on(['codex'])).toEqual(['gateway']);
    expect(on([])).toEqual([]);
    expect(on(['claude'])).toEqual(['claude-key', 'gateway']);
    // Not known: nothing is hidden for it
    expect(on(undefined)).toEqual(['claude-key', 'gateway']);
  });

  it('never replaces what the owner made: a login that already has a runtime gets no second one', () => {
    const own = new Map([['claude-default', { login: 'acorn', profile: 'mine' } as RuntimeFile]]);
    const derived = deriveRuntimes({ ...none, runtimes: own, logins: [sampleLogin('acorn', { store: 'ferretry' })] });

    expect(derived.runtimes.size).toBe(0);
    expect(withDerived(own, derived.runtimes).get('claude-default')?.profile).toBe('mine');
  });

  it('keeps an explicit profile or model set of the default name as it is', () => {
    const profile = { contents: ['modelSets/ferretry-claude'] } as ProfileFile;
    const derived = deriveRuntimes({
      ...none,
      profiles: new Map([['ferretry-claude', profile]]),
      logins: [sampleLogin('acorn', { store: 'ferretry' })],
    });

    // The explicit one stands; only the other harness's built-in is derived.
    expect([...derived.profiles.keys()]).toEqual(['ferretry-codex']);
    expect(derived.runtimes.get('acorn')?.profile).toBe('ferretry-claude');
  });

  it('always carries the built-in profiles and model sets, with no login at all', () => {
    const derived = deriveRuntimes({ ...none, logins: [] });

    expect([...derived.profiles.keys()].toSorted()).toEqual(['ferretry-claude', 'ferretry-codex']);
    expect([...derived.modelSets.keys()].toSorted()).toEqual(['ferretry-claude', 'ferretry-codex']);
  });

  it('never dangles a runtime the owner saved on a built-in preset: fresh one-login home, save my-claude, read again', () => {
    // Arrange — the saved runtime takes the login, so the derived one for it is gone; its preset must still be there.
    const mine = new Map([['my-claude', { login: 'acorn', profile: 'ferretry-claude' } as RuntimeFile]]);

    // Act
    const assembled = assembleRuntimesModel(
      files({ logins: [sampleLogin('acorn', { store: 'ferretry' })], runtimes: mine }),
    );

    // Assert — valid, and nothing was written for the built-ins
    expect(Object.keys(assembled.model.runtimes)).toEqual(['my-claude']);
    expect(assembled.model.profiles['ferretry-claude']).toBeDefined();
    expect(assembled.model.components.modelSets['ferretry-claude']).toBeDefined();
    expect(assembled.sources).toBe(2);
  });

  it('reads a saved default that no longer exists as unset, falls back to the first runtime and says so (2 logins, one not ready)', () => {
    // Arrange — the owner saved the derived runtime of a login that has since needed sign-in.
    const assembled = assembleRuntimesModel(
      files({
        logins: [sampleLogin('claude-two', { store: 'ferretry' }), notReady],
        settings: { defaultRuntime: 'claude-out' } as never,
      }),
    );

    // Assert — not a refusal of the whole model
    expect(Object.keys(assembled.model.runtimes)).toEqual(['claude-two']);
    expect(assembled.model.machine.defaultRuntime).toBeUndefined();
    expect(resolveDefaultRuntime(assembled.model)).toBe('claude-two');
    expect(assembled.notices).toHaveLength(1);
    expect(assembled.notices[0]).toContain('"claude-out"');
    expect(assembled.unreadable).toEqual([]);
  });

  it('keeps a saved default that is still there, with no notice', () => {
    const assembled = assembleRuntimesModel(
      files({
        logins: [sampleLogin('claude-two', { store: 'ferretry' }), sampleLogin('claude-three', { store: 'ferretry' })],
        settings: { defaultRuntime: 'claude-three' } as never,
      }),
    );

    expect(resolveDefaultRuntime(assembled.model)).toBe('claude-three');
    expect(assembled.notices).toEqual([]);
  });

  it('shows in the model Runtimes assembles, with no file behind it', () => {
    const assembled = assembleRuntimesModel(files({ logins: [sampleLogin('acorn', { store: 'ferretry' }), notReady] }));

    expect(Object.keys(assembled.model.runtimes)).toEqual(['acorn']);
    expect(assembled.model.runtimes.acorn).toMatchObject({ credential: 'acorn', profile: 'ferretry-claude' });
    expect(assembled.sources).toBe(2);
    expect(assembled.unreadable).toEqual([]);
  });
});

describe('a login whose row stands on an agent outside this model', () => {
  it('derives nothing here, so a runtime added on it makes no hidden second row', () => {
    const logins = [sampleLogin('glm', { store: 'ferretry' }), sampleLogin('other', { store: 'ferretry' })];
    const derived = deriveRuntimes({ ...none, logins, standsElsewhere: new Set(['glm']) });
    expect([...derived.runtimes.keys()]).toEqual(['other']);
  });
});

describe('the built-in profiles and the starter models', () => {
  it('hold a model set of the starter model of each harness', () => {
    const derived = deriveRuntimes({ ...none, logins: [] });

    expect(derived.modelSets.get('ferretry-claude')).toEqual({
      models: [TEST_STARTERS.claude],
      default: TEST_STARTERS.claude,
    });
    expect(derived.modelSets.get('ferretry-codex')).toEqual({
      models: [TEST_STARTERS.codex],
      default: TEST_STARTERS.codex,
    });
    expect(derived.profiles.get('ferretry-claude')?.contents).toContain('modelSets/ferretry-claude');
  });

  it('hold no model set, and no layer naming one, for a harness with no known starter', () => {
    const derived = deriveRuntimes({ ...none, starters: { codex: TEST_STARTERS.codex }, logins: [] });

    expect(derived.modelSets.has('ferretry-claude')).toBe(false);
    expect(derived.profiles.get('ferretry-claude')?.contents).not.toContain('modelSets/ferretry-claude');
    expect(derived.modelSets.has('ferretry-codex')).toBe(true);
  });
});

describe('D4: a derived runtime keeps the model it was pinned to', () => {
  const MOVED = { claude: 'claude-moved-default', codex: TEST_STARTERS.codex };
  const login = sampleLogin('acorn', { store: 'ferretry' });
  const KEY = pinKey('acorn', 'claude');

  it('reports a pair with no pin as first seen, on the starter, and puts it on the shared profile', () => {
    const derived = deriveRuntimes({ ...none, logins: [login] });

    expect(derived.firstSeen).toEqual(new Map([[KEY, TEST_STARTERS.claude]]));
    expect(derived.runtimes.get('acorn')?.profile).toBe('ferretry-claude');
  });

  it('keeps a pinned runtime on its model after the starter moved, on a profile of its own', () => {
    const pins = new Map([[KEY, TEST_STARTERS.claude]]);

    const derived = deriveRuntimes({ ...none, starters: MOVED, pins, logins: [login] });

    const profile = derived.runtimes.get('acorn')?.profile as string;
    expect(profile).not.toBe('ferretry-claude');
    expect(derived.modelSets.get(profile)).toEqual({ models: [TEST_STARTERS.claude], default: TEST_STARTERS.claude });
    expect(derived.profiles.get(profile)?.contents).toContain(`modelSets/${profile}`);
    expect(derived.firstSeen.size).toBe(0);
    // The shared built-in profile follows the catalog, for the runtimes seen from now on.
    expect(derived.modelSets.get('ferretry-claude')?.default).toBe(MOVED.claude);
  });

  it('gives a login seen after the move the new default, and a pin that still matches the starter no profile of its own', () => {
    const derived = deriveRuntimes({
      ...none,
      starters: MOVED,
      pins: new Map([[pinKey('old', 'claude'), MOVED.claude]]),
      logins: [sampleLogin('old', { store: 'ferretry' }), sampleLogin('fresh', { store: 'ferretry' })],
    });

    expect(derived.runtimes.get('old')?.profile).toBe('ferretry-claude');
    expect(derived.runtimes.get('fresh')?.profile).toBe('ferretry-claude');
    expect(derived.firstSeen).toEqual(new Map([[pinKey('fresh', 'claude'), MOVED.claude]]));
  });

  it('keys the pin on the LOGIN id and harness, not on the runtime name an owner runtime may have forced into a suffix', () => {
    const name = derivedRuntimeName('acorn', candidate => candidate === 'acorn') as string;
    const owner = { login: 'other', profile: 'ferretry-claude' } as never;

    const first = deriveRuntimes({ ...none, runtimes: new Map([['acorn', owner]]), logins: [login] });
    const later = deriveRuntimes({
      ...none,
      runtimes: new Map([['acorn', owner]]),
      starters: MOVED,
      pins: new Map([[KEY, TEST_STARTERS.claude]]),
      logins: [login],
    });

    expect(name).not.toBe('acorn');
    expect(first.firstSeen).toEqual(new Map([[KEY, TEST_STARTERS.claude]]));
    expect(later.firstSeen.size).toBe(0);
    expect(later.modelSets.get(later.runtimes.get(name)?.profile as string)?.default).toBe(TEST_STARTERS.claude);
  });

  it('reads a pin key back to its login, and no other string', () => {
    expect(loginOfPinKey(KEY)).toBe('acorn');
    expect(loginOfPinKey(pinKey('a:b', 'codex'))).toBe('a:b');
    expect(loginOfPinKey('acorn')).toBeUndefined();
    expect(loginOfPinKey('gemini:acorn')).toBeUndefined();
  });

  describe('a login on a provider: the pin holds the model THAT login launches with', () => {
    const glm = sampleLogin('glm', { store: 'environment' });
    const catalogOf = (offered: readonly string[], model: string | undefined) => () => ({ model, offered });

    it('pins the provider default, not the harness maker’s starter, when first seen', () => {
      const derived = deriveRuntimes({
        ...none,
        logins: [glm],
        templates: templatesFor('glm'),
        launch: catalogOf(['provider-old', 'provider-new'], 'provider-old'),
      });

      expect(derived.firstSeen).toEqual(new Map([[pinKey('glm', 'claude'), 'provider-old']]));
      const profile = derived.runtimes.get('glm')?.profile as string;
      expect(derived.modelSets.get(profile)).toEqual({ models: ['provider-old'], default: 'provider-old' });
    });

    it('does not move when the provider’s default moves while the old model is still offered', () => {
      const derived = deriveRuntimes({
        ...none,
        logins: [glm],
        templates: templatesFor('glm'),
        pins: new Map([[pinKey('glm', 'claude'), 'provider-old']]),
        launch: catalogOf(['provider-old', 'provider-new'], 'provider-new'),
      });

      const profile = derived.runtimes.get('glm')?.profile as string;
      expect(derived.modelSets.get(profile)?.default).toBe('provider-old');
      expect(derived.firstSeen.size).toBe(0);
      expect(derived.refused.size).toBe(0);
    });

    it('REFUSES a pinned model the provider no longer offers, saying so, and never falls back to the live default', () => {
      const derived = deriveRuntimes({
        ...none,
        logins: [glm],
        templates: templatesFor('glm'),
        pins: new Map([[pinKey('glm', 'claude'), 'provider-old']]),
        launch: catalogOf(['provider-new'], 'provider-new'),
      });

      expect(derived.refused.get('glm')).toBe(
        'provider-old is no longer offered for glm; pick a model or use Update now',
      );
      expect(derived.refused.get('glm')).toBe(pinGoneSentence('provider-old', 'glm'));
      // The runtime stays on its pin: the refusal is the answer, not a quiet move.
      const profile = derived.runtimes.get('glm')?.profile as string;
      expect(derived.modelSets.get(profile)?.default).toBe('provider-old');
    });
  });

  describe('fail closed on pins nobody could read', () => {
    it('refuses every derived runtime, records nothing, and names the file', () => {
      const derived = deriveRuntimes({
        ...none,
        pinsUnreadable: 'starter-pins.json',
        logins: [login, sampleLogin('personal', { harness: 'codex', harnesses: ['codex'] })],
      });

      expect(derived.runtimes.size).toBe(2);
      expect([...derived.refused.values()]).toEqual([
        'model pins unreadable: starter-pins.json',
        'model pins unreadable: starter-pins.json',
      ]);
      expect(derived.firstSeen.size).toBe(0);
    });

    it('treats a missing file as the first run: an empty set refuses nothing', () => {
      const derived = deriveRuntimes({ ...none, pins: new Map(), logins: [login] });

      expect(derived.refused.size).toBe(0);
      expect(derived.firstSeen.size).toBe(1);
    });
  });
});
