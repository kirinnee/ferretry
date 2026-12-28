/** One address, one key for a runtime: what of its profile it runs, what its page says, and what becomes of the lines in its home. */
import { describe, expect, it } from 'bun:test';
import type { KitOnePair, RuntimeView } from '../../../contract/index.ts';
import { besideSentences } from '../../../app/lib/beside-words.ts';
import { besideLogin, homeBesideLogin, homePairOf } from '../../../daemon/lib/account/one-pair.ts';
import { type AccountModelDocument, parseAccountModel } from '../../../daemon/lib/account/schema.ts';
import { type CatalogFacts, runtimeCatalog } from '../../../daemon/lib/service/catalog.ts';
import { homeLinesOfRuntimes } from '../../../daemon/lib/service/wire.ts';
import { REAL_KITS } from '../../support/real-kits.ts';

const GATE = 'https://gateway.example';
const pair = REAL_KITS.get('claude')?.onePair as KitOnePair;

const viewOf = (
  credential: Record<string, unknown>,
  settings: Record<string, unknown>,
  homeLines?: CatalogFacts['homeLines'],
): RuntimeView => {
  const model = parseAccountModel({
    version: 1,
    credentials: { mine: { harness: 'claude', ...credential } },
    components: {
      settings: { own: { harness: 'claude', document: settings } },
      modelSets: { claude: { models: ['claude-opus-5-5'], default: 'claude-opus-5-5' } },
    },
    profiles: { default: { layers: ['settings/own', 'modelSets/claude'] } },
    runtimes: { one: { credential: 'mine', profile: 'default' } },
  } as unknown as AccountModelDocument);
  const facts: CatalogFacts = {
    format: 'present',
    machineName: 'studio',
    tools: { claude: '/opt/claude', codex: '/opt/codex' },
    runningSessions: 0,
    userHome: '/home/person',
    acceptsAutoPermissionMode: true,
    kits: REAL_KITS,
    settingsBodies: { own: settings },
    ...(homeLines === undefined ? {} : { homeLines }),
  };
  return runtimeCatalog(model, facts).runtimes[0] as RuntimeView;
};

describe('what a runtime’s page says', () => {
  const env = { ANTHROPIC_BASE_URL: GATE };

  it('should say nothing when everything counts', () => {
    const view = viewOf({ store: 'host' }, { theme: 'dark' });
    expect(view.beside).toBeUndefined();
    expect(besideSentences(view)).toEqual([]);
  });

  it('should name what a signed-in login leaves out, and where to say it instead', () => {
    const view = viewOf({ store: 'host' }, { env });
    expect(view.beside).toEqual({ place: 'signed-in', leftOut: ['ANTHROPIC_BASE_URL'], takenOut: [], kept: [] });
    expect(besideSentences(view)).toEqual([
      'A signed-in login goes to its maker only, so ANTHROPIC_BASE_URL of this profile is not used. To use a gateway, set the address on the login.',
    ]);
  });

  it('should name what a login with its own address leaves out, a named one too', () => {
    const settings = { env: { ...env, ANTHROPIC_AUTH_TOKEN: 'word' } };
    const own = {
      store: 'environment',
      env: { ANTHROPIC_API_KEY: '${secret:ONE}', ANTHROPIC_BASE_URL: 'https://own.example' },
    };
    const said =
      'This login has its own address, so ANTHROPIC_AUTH_TOKEN and ANTHROPIC_BASE_URL of this profile are not used with it.';
    expect(besideSentences(viewOf(own, settings))).toEqual([said]);
    expect(besideSentences(viewOf({ store: 'host', address: 'https://own.example' }, settings))).toEqual([said]);
  });

  it('should say that a whole settings document given as a flag goes with everything in it', () => {
    const beside = { place: 'signed-in', leftOut: ['--settings'], takenOut: [], kept: [] } as const;
    expect(besideSentences({ beside })[0]).toContain('so --settings (everything in it) of this profile is not used');
  });

  it('should say what became of the lines in the home, and where the file lies as it was', () => {
    const lines = {
      one: {
        takenOut: ['ANTHROPIC_BASE_URL', 'ANTHROPIC_UNIX_SOCKET'],
        kept: ['apiKeyHelper'],
        copy: '/h/one/settings.json.before-1',
      },
    };
    const sentences = besideSentences(viewOf({ store: 'host' }, { env }, lines));
    expect(sentences.slice(1)).toEqual([
      "ANTHROPIC_BASE_URL and ANTHROPIC_UNIX_SOCKET stood in this runtime's own settings file. Ferretry took them out: this login does not go there. The file as it was is kept at /h/one/settings.json.before-1",
      "apiKeyHelper stands in this runtime's own settings file and not in its profile. If you did not put it there, take it out of that file.",
    ]);
    const beside = { place: 'open', leftOut: [], takenOut: ['A', 'B'], kept: ['C', 'D', 'E'] } as const;
    expect(besideSentences({ beside })).toEqual([
      "A and B stood in this runtime's own settings file. Ferretry took them out: this login does not go there.",
      "C, D and E stand in this runtime's own settings file and not in its profile. If you did not put them there, take them out of that file.",
    ]);
  });
});

describe('the lines an apply reports', () => {
  it('should be kept by the runtime whose home they stand in, and by no other', () => {
    const accounts = [
      { id: 'one', home: '/h/one/' },
      { id: 'two', home: '/h/two' },
    ];
    const at = (path: string) => ({ path, takenOut: ['A'], kept: [] });
    expect(homeLinesOfRuntimes(undefined, accounts)).toEqual({});
    const taken = { ...at('/h/two/settings.json'), copy: '/h/two/copy' };
    const first = homeLinesOfRuntimes([taken, at('/h/twofold/settings.json')], accounts);
    expect(first).toEqual({ two: { takenOut: ['A'], kept: [], copy: '/h/two/copy' } });
    // Said on after an apply that takes out nothing, with what stands there now; a runtime that is gone says nothing.
    expect(homeLinesOfRuntimes(undefined, accounts, first)).toEqual(first);
    const kept = { path: '/h/two/settings.json', takenOut: [], kept: ['B'] };
    expect(homeLinesOfRuntimes([kept], accounts, first)).toEqual({
      two: { takenOut: ['A'], kept: ['B'], copy: '/h/two/copy' },
    });
    expect(homeLinesOfRuntimes([at('/h/two/settings.json')], accounts, first)).toEqual({
      two: { takenOut: ['A'], kept: [] },
    });
    expect(homeLinesOfRuntimes(undefined, accounts.slice(0, 1), first)).toEqual({});
  });
});

describe('the profile as a runtime runs it', () => {
  const layer = { kind: 'settings', name: 'own' };
  const resolved = (flags: readonly string[], value: Record<string, unknown>) =>
    ({
      harness: 'codex',
      settings: { value, leaves: [], unread: [] },
      flags: flags.map(flag => ({ flag, layer })),
    }) as never;

  it('should be the profile itself for a harness without the rule', () => {
    const profile = resolved([], {});
    expect(besideLogin(profile, { harness: 'claude', store: 'host' } as never, undefined)).toEqual({
      resolved: profile,
    });
    expect(besideLogin(profile, { harness: 'claude', store: 'host' } as never, {})).toEqual({ resolved: profile });
  });

  it('should lose just the words of what is left out, each kept word with its own layer', () => {
    const words = ['-c', 'model="one"', '-c', `openai_base_url="${GATE}"`, '--search'];
    const made = besideLogin(
      resolved(words, { model: 'one' }),
      { harness: 'codex', store: 'host' } as never,
      REAL_KITS.get('codex'),
    );
    expect(made.beside).toEqual({ place: 'signed-in', leftOut: ['openai_base_url'] });
    expect(made.resolved.flags.map(({ flag }) => flag)).toEqual(['-c', 'model="one"', '--search']);
    expect(made.resolved.settings.value).toEqual({ model: 'one' });
  });
});

describe('the lines of a home', () => {
  const home = homePairOf('claude', { place: 'open', leftOut: ['said elsewhere'] }, {
    flags: [{ flag: '--one', layer: {} }],
  } as never);
  const settle = (standing: object, planned: object, wrote: (name: string) => boolean, over: object = {}) => {
    const merged = { ...standing, ...planned } as never;
    return homeBesideLogin(
      pair,
      { ...home, ...over },
      { standing: standing as never, planned: planned as never, merged },
      wrote,
    );
  };

  it('should carry the runtime’s flags and the login’s place into the plan, as data', () => {
    expect(home).toEqual({ harness: 'claude', place: 'open', flags: ['--one'] });
    expect(JSON.parse(JSON.stringify(home))).toEqual(home);
  });

  it('should drop a line Ferretry wrote that the plan no longer has, and keep one it did not write', () => {
    const standing = { env: { ANTHROPIC_BASE_URL: GATE, MINE: '1' } };
    expect(settle(standing, {}, () => true)).toEqual({
      settings: { env: { MINE: '1' } },
      planned: {},
      lines: { takenOut: [], kept: [] },
    });
    expect(settle(standing, {}, () => false).lines).toEqual({ takenOut: [], kept: ['ANTHROPIC_BASE_URL'] });
  });

  it('should take out whatever does not count beside the login, whoever wrote it, and put the login’s own address', () => {
    const standing = { env: { ANTHROPIC_BASE_URL: GATE } };
    expect(settle(standing, {}, () => false, { place: 'signed-in' })).toEqual({
      settings: { env: {} },
      planned: {},
      lines: { takenOut: ['ANTHROPIC_BASE_URL'], kept: [] },
    });
    const own = { env: { ANTHROPIC_BASE_URL: 'https://own.example' } };
    const named = { place: 'own-address', address: 'https://own.example' };
    expect(settle(standing, own, () => false, named)).toEqual({
      settings: own,
      planned: { ANTHROPIC_BASE_URL: 'https://own.example' },
      lines: { takenOut: [], kept: [] },
    });
  });
});
