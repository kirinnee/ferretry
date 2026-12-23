/**
 * Saving a derived runtime: it is written whole, and the model it launches with is the pin first, then the catalog
 * default, then the starter. A derived runtime whose model cannot be found is still written whole, on its own profile.
 */
import { describe, expect, it } from 'bun:test';
import { sampleLogin } from '@ferretry/plugin-logins/contract/testing';
import { type ProfileFile, type RuntimeFile, RuntimeNameSchema } from '../../../contract/index.ts';
import { pinnedProfileName } from '../../../daemon/lib/account/builtin-autonomous.ts';
import { pinKey } from '../../../daemon/lib/account/derived-runtimes.ts';
import {
  type DerivedAtSave,
  nameToSaveOn,
  ownedFileBodies,
  realisedEdits,
} from '../../../daemon/lib/account/runtimes-edits.ts';
import {
  assembleRuntimesModel,
  NO_COMPONENTS,
  type RuntimesFiles,
} from '../../../daemon/lib/account/runtimes-model.ts';

const files = (overrides: Partial<RuntimesFiles> = {}): RuntimesFiles => ({
  runtimes: new Map([['claude-default', { login: 'claude-you', profile: 'default' } as RuntimeFile]]),
  profiles: new Map([['default', { contents: [] } as unknown as ProfileFile]]),
  modelSets: new Map(),
  settings: undefined,
  logins: [sampleLogin('claude-you', { store: 'ferretry' })],
  templates: new Map(),
  components: NO_COMPONENTS,
  ...overrides,
});

describe('which model a derived runtime is pinned to', () => {
  const pins = new Map([[pinKey('claude-you', 'claude'), 'claude-pinned']]);

  it('is the pin when one was recorded, else the starter, for a login the machine holds or not', () => {
    const pinned = assembleRuntimesModel(files({ pins, starters: { claude: 'claude-starter' } })).derived;
    const unpinned = assembleRuntimesModel(files({ starters: { claude: 'claude-starter' } })).derived;

    expect(pinned.pinnedModelOf('claude-you', 'claude')).toBe('claude-pinned');
    expect(unpinned.pinnedModelOf('claude-you', 'claude')).toBe('claude-starter');
    expect(unpinned.pinnedModelOf('gone-login', 'claude')).toBe('claude-starter');
    expect(unpinned.pinnedModelOf('gone-login', 'codex')).toBeUndefined();
  });
});

describe('saving a derived runtime whose model is not known', () => {
  const before = assembleRuntimesModel(files()).model;
  const next = assembleRuntimesModel(
    files({
      runtimes: new Map([
        ['claude-default', { login: 'claude-you', profile: 'default', compactAt: 'auto' } as RuntimeFile],
      ]),
    }),
  ).model;
  const derived = (refusedFor: DerivedAtSave['refusedFor']): DerivedAtSave => ({
    notChosen: new Set(),
    runtimes: new Set(['claude-default']),
    profiles: new Set(['default']),
    pinnedModelOf: () => undefined,
    refusedFor,
  });

  it('writes the runtime whole on the profile it names, and refuses nothing', () => {
    const { edits, refused } = realisedEdits(
      before,
      next,
      derived(() => undefined),
    );

    expect(refused).toEqual([]);
    expect(edits).toEqual([
      { path: 'runtimes/claude-default.yaml', patch: ownedFileBodies(next).get('runtimes/claude-default.yaml') },
    ]);
  });

  it('says why a refused derived runtime cannot be saved on a generated profile', () => {
    const { refused } = realisedEdits(
      before,
      next,
      derived(() => 'its model is gone'),
    );

    expect(refused).toEqual(['claude-default: its model is gone']);
  });
});

describe('a change that brings a profile with the name of a generated one', () => {
  const own = 'ferretry-claude-pinned-claude-a';
  const logins = [
    sampleLogin('mine', { store: 'ferretry' }),
    sampleLogin('theirs', { store: 'ferretry', status: { ...sampleLogin('theirs').status, word: 'needs_sign_in' } }),
  ];
  // The login `mine` stays on the model it was first seen with, so its runtime stands on a generated profile of that name.
  const here = files({
    runtimes: new Map(),
    profiles: new Map(),
    logins,
    starters: { claude: 'claude-b' },
    pins: new Map([[pinKey('mine', 'claude'), 'claude-a']]),
  });
  const before = assembleRuntimesModel(here);
  const arrives = (profile: object) => ({
    ...before.model,
    profiles: { ...before.model.profiles, [own]: { ...before.model.profiles[own], ...profile } as never },
    runtimes: {
      ...before.model.runtimes,
      copied: { credential: 'theirs', profile: own, clonedFromKey: 'bcdefghijklmnopqrstuvwxyza' } as never,
      // A second runtime on the login of the generated one, so that one is saved in the same change.
      beside: { credential: 'mine', profile: own } as never,
    },
  });
  const saved = (next: ReturnType<typeof arrives>) =>
    new Map(realisedEdits(before.model, next, before.derived).edits.map(edit => [edit.path, edit.patch]));

  it('writes the profile that was brought, whole, never the generated one over it', () => {
    const layers = [...(before.model.profiles[own]?.layers ?? []), 'mcp/notes'];
    const files = saved(arrives({ layers, clonedFromKey: 'abcdefghijklmnopqrstuvwxyz' }));

    expect(before.derived.profiles.has(own)).toBe(true);
    expect(files.get(`profiles/${own}.yaml`)).toEqual({
      contents: layers,
      clonedFromKey: 'abcdefghijklmnopqrstuvwxyz',
    });
    expect(files.get(`model-sets/${own}.yaml`)).toMatchObject({ models: ['claude-a'], default: 'claude-a' });
  });

  it('gives a runtime that was here nothing of a profile another computer brought', () => {
    const plain = before.model.profiles[own]?.layers ?? [];
    const brought = { layers: [...plain, 'mcp/notes'], clonedFromKey: 'abcdefghijklmnopqrstuvwxyz' };
    const files = saved(arrives(brought));

    expect(files.get('runtimes/copied.yaml')).toMatchObject({ profile: own });
    expect(files.get('runtimes/mine.yaml')).toMatchObject({ login: 'mine', profile: `${own}-own` });
    expect(files.get(`profiles/${own}-own.yaml`)).toEqual({
      contents: plain.map(layer => (layer === `modelSets/${own}` ? `${layer}-own` : layer)),
    });
    expect(files.get(`model-sets/${own}-own.yaml`)).toEqual({ models: ['claude-a'], default: 'claude-a' });
    // One that brings the very same setup is shared, as ever.
    expect(saved(arrives({ clonedFromKey: brought.clonedFromKey })).get('runtimes/mine.yaml')).toMatchObject({
      profile: own,
    });
  });

  it('lets a copied runtime go back to the plain profile', () => {
    const brought = {
      layers: [...(before.model.profiles[own]?.layers ?? []), 'mcp/notes'],
      clonedFromKey: 'abcdefghijklmnopqrstuvwxyz',
    };
    const next = arrives(brought);
    const back = {
      credential: 'mine',
      profile: 'ferretry-claude',
      clonedFromKey: 'bcdefghijklmnopqrstuvwxyza',
    } as never;

    expect(saved({ ...next, runtimes: { ...next.runtimes, copied: back } }).get('runtimes/copied.yaml')).toMatchObject({
      profile: `${own}-own`,
    });
  });

  it('never makes a name the files would refuse, and keeps two long ones apart', () => {
    // The last one has a dash exactly where the name is cut.
    const long = 'long-'.repeat(8);
    const names = [`${long}a`, `${long}b`, `x${long}`].map(model => {
      const name = pinnedProfileName('claude', model);
      const profiles = { [name]: { layers: ['mcp/notes'], clonedFromKey: 'abcdefghijklmnopqrstuvwxyz' } } as never;
      return nameToSaveOn(
        { ...before.model, profiles },
        { credential: 'mine', profile: 'ferretry-claude' } as never,
        'claude',
        model,
      );
    });

    for (const name of names) expect(RuntimeNameSchema.safeParse(name).success).toBe(true);
    expect(new Set(names).size).toBe(names.length);
    expect(names[0]).toEndWith('-own');
  });

  it('keeps a runtime on the model its profile names, whatever its login would start with here', () => {
    const files = saved(arrives({}));

    expect(files.get('runtimes/copied.yaml')).toMatchObject({ login: 'theirs', profile: own });
    expect(files.get('runtimes/mine.yaml')).toMatchObject({ login: 'mine', profile: own });
  });
});
