/**
 * ONE ADDRESS, ONE KEY in a runtime's home: the real materialiser into the real provisioner over a temp folder, for the launch file a
 * person runs by hand. A home is merged and never cleared, so what an address leaves behind there is as much of the rule as what is
 * written. Nothing of a real home is read; every word is made up.
 */
import { afterEach, describe, it } from 'bun:test';
import { mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import should from 'should';
import { unavailableSharedHistory } from '../../daemon/adapters/shared-history-unavailable.ts';
import { EMPTY_RUNTIME_IDS, type RuntimeIds } from '../../daemon/lib/account/ids.ts';
import { materialiseFleet } from '../../daemon/lib/account/materialise.ts';
import { type AccountModelDocument, parseAccountModel } from '../../daemon/lib/account/schema.ts';
import type { FleetApplyFailureError, FleetLayout } from '../../daemon/lib/provisioning.ts';
import { parseSettings } from '../../daemon/lib/settings.ts';
import { REAL_KITS } from '../support/real-kits.ts';
import { fleetWorld } from '../unit/support/fleet-world.ts';
import { faultingDisk } from './support/faulting-disk.ts';

const parents: string[] = [];
afterEach(async () => {
  await Promise.all(parents.splice(0).map(directory => rm(directory, { recursive: true, force: true })));
});

const GATE = 'https://gateway.example';
const OTHER = 'https://other.example';
const SIGNED_IN = { store: 'host' } as const;
const KEY = '${secret:ONE}';

interface Setup {
  readonly login: Record<string, unknown>;
  readonly settings: Record<string, unknown>;
  readonly flags?: readonly string[];
}

/** One runtime on one login, applied as often as asked; `before` is a home as an earlier Ferretry left it. */
async function machine(harness: 'claude' | 'codex') {
  const world = await fleetWorld();
  parents.push(world.parent);
  const person = path.join(world.parent, 'person');
  const layout: FleetLayout = {
    stateHome: world.home,
    userHome: person,
    fleetDirectory: world.fleet,
    binDirectory: path.join(world.fleet, 'bin'),
    homesDirectory: path.join(world.fleet, 'homes'),
    assetsDirectory: path.join(world.fleet, 'assets'),
    manifestPath: path.join(world.fleet, 'manifest.json'),
    defaultHomeDirectories: [path.join(person, '.claude'), path.join(person, '.codex')],
  };
  await mkdir(layout.assetsDirectory, { recursive: true });
  const said: string[] = [];
  const provisioner = world.provisioner({
    sharedHistory: unavailableSharedHistory,
    say: sentence => said.push(sentence),
  });
  const id = '00000000-0000-4000-8000-0000000000e1';
  let ids: RuntimeIds = EMPTY_RUNTIME_IDS;
  const format = harness === 'claude' ? 'json' : 'toml';
  const file = path.join(layout.homesDirectory, id, harness === 'claude' ? 'settings.json' : 'config.toml');
  const plan = ({ login, settings, flags }: Setup) =>
    materialiseFleet({
      model: parseAccountModel({
        version: 1,
        credentials: { mine: { harness, ...login } },
        components: {
          settings: { own: { harness, document: settings, ...(flags === undefined ? {} : { flags }) } },
          modelSets: { models: { models: ['claude-opus-5-5', 'gpt-6'], default: 'claude-opus-5-5' } },
        },
        profiles: { default: { layers: ['settings/own', 'modelSets/models'] } },
        runtimes: { one: { credential: 'mine', profile: 'default' } },
      } as unknown as AccountModelDocument),
      layout,
      ids,
      mint: () => id,
      generatedAt: '2026-12-28T08:00:00.000Z',
      bodies: { settings: { own: settings } },
      claudeStatusline: () => "'fy' statusline",
      fyCommand: '/bin/true',
      hostCodexHome: path.join(person, '.codex'),
      acceptsAutoPermissionMode: true,
      kits: REAL_KITS,
    });
  const read = async () => parseSettings(await readFile(file, 'utf8'), format);
  return {
    read,
    file,
    /** What the applies told the daemon's log. */
    said,
    /** The copies beside the settings file, oldest first. */
    copies: async () => {
      const names = (await readdir(path.dirname(file))).filter(name => name.includes('.before-')).toSorted();
      return await Promise.all(
        names.map(async name => {
          const at = path.join(path.dirname(file), name);
          return { at, text: await readFile(at, 'utf8'), mode: (await stat(at)).mode & 0o777 };
        }),
      );
    },
    env: async () => ((await read()).env ?? {}) as Record<string, unknown>,
    /** What a launch file is told about a home, by the plan of these settings. */
    standing: async (setup: Setup, name = id) =>
      await provisioner.homeStanding(plan(setup), path.join(layout.homesDirectory, name)),
    /** The home as it stands before this apply: with these settings, and no record of who wrote them. */
    before: async (text: string) => {
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, text);
    },
    apply: async (setup: Setup) => {
      const made = plan(setup);
      ids = made.ids;
      const result = await provisioner.apply(made);
      const wrapper = made.operations.find(entry => entry.kind === 'file' && entry.path.endsWith('/bin/one'));
      return {
        beside: made.manifest.accounts[0]?.beside,
        lines: result.homeLines?.map(({ takenOut, kept }) => ({ takenOut, kept })),
        copy: result.homeLines?.[0]?.copy,
        wrapper: wrapper?.kind === 'file' ? wrapper.content : '',
      };
    },
  };
}

describe('Claude Code: a runtime’s home', () => {
  const profile = { env: { ANTHROPIC_BASE_URL: GATE, GITHUB_TOKEN: 'word' }, theme: 'dark' };

  it('should have nothing to settle in a home that no runtime of the plan has', async () => {
    const host = await machine('claude');
    const setup = { login: SIGNED_IN, settings: profile };
    await host.apply(setup);
    should(await host.standing(setup)).eql({ lines: 'stand', marked: false });
    should(await host.standing(setup, 'other')).eql({ lines: 'stand', marked: false });
  });

  it('should leave the profile’s address out beside a sign-in, keep the rest and never change the profile', async () => {
    const host = await machine('claude');
    const given = structuredClone(profile);
    const { beside, lines } = await host.apply({ login: SIGNED_IN, settings: given });
    should(beside).eql({ place: 'signed-in', leftOut: ['ANTHROPIC_BASE_URL'] });
    should(lines).equal(undefined);
    should(await host.env()).eql({ GITHUB_TOKEN: 'word' });
    should((await host.read()).theme).equal('dark');
    should(given).eql(profile);
  });

  it('should keep a whole pair of the profile beside a sign-in, and the profile’s gateway beside a key', async () => {
    const host = await machine('claude');
    const pair = { ANTHROPIC_BASE_URL: GATE, ANTHROPIC_AUTH_TOKEN: 'word' };
    await host.apply({ login: SIGNED_IN, settings: { env: pair } });
    should(await host.env()).eql(pair);
    const key = { store: 'environment', env: { ANTHROPIC_API_KEY: KEY } };
    should((await host.apply({ login: key, settings: profile })).beside).eql({ place: 'open', leftOut: [] });
    should((await host.env()).ANTHROPIC_BASE_URL).equal(GATE);
  });

  it('should take away what an older Ferretry wrote there, whether or not the profile still says it', async () => {
    const login = {
      store: 'environment',
      env: { ANTHROPIC_AUTH_TOKEN: KEY, ANTHROPIC_BASE_URL: 'https://own.example' },
    };
    const old = JSON.stringify({ env: { ANTHROPIC_BASE_URL: GATE, MINE: '1' }, effortLevel: 'high' });
    for (const [settings, takenOut] of [
      [profile, ['ANTHROPIC_BASE_URL']],
      [{ env: { ANTHROPIC_BASE_URL: OTHER } }, ['ANTHROPIC_BASE_URL']],
      [{ theme: 'dark' }, ['ANTHROPIC_BASE_URL']],
    ] as const) {
      for (const from of [login, SIGNED_IN]) {
        const host = await machine('claude');
        await host.before(old);
        const { lines } = await host.apply({ login: from, settings });
        should((await host.env()).ANTHROPIC_BASE_URL).equal(undefined);
        should((await host.env()).MINE).equal('1');
        should((await host.read()).effortLevel).equal('high');
        should(lines).eql([{ takenOut, kept: [] }]);
      }
    }
  });

  it('should take a line it wrote itself away with the profile’s, and only name one nobody can account for', async () => {
    const key = { store: 'environment', env: { ANTHROPIC_API_KEY: KEY } };
    const host = await machine('claude');
    await host.apply({ login: key, settings: profile });
    await host.apply({ login: key, settings: { theme: 'dark' } });
    should((await host.env()).ANTHROPIC_BASE_URL).equal(undefined);

    await host.before(JSON.stringify({ env: { ANTHROPIC_BASE_URL: GATE } }));
    const { lines } = await host.apply({ login: key, settings: { theme: 'dark' } });
    should((await host.env()).ANTHROPIC_BASE_URL).equal(GATE);
    should(lines).eql([{ takenOut: [], kept: ['ANTHROPIC_BASE_URL'] }]);
  });

  it('should keep the file as it stood, once for each time it takes a typed key out', async () => {
    const login = {
      store: 'environment',
      env: { ANTHROPIC_AUTH_TOKEN: KEY, ANTHROPIC_BASE_URL: 'https://own.example' },
    };
    const setup = { login, settings: { theme: 'dark' } };
    const host = await machine('claude');
    const typed = async (word: string) => {
      const text = JSON.stringify({ env: { ANTHROPIC_API_KEY: word }, apiKeyHelper: `print ${word}` });
      await host.before(text);
      const { copy } = await host.apply(setup);
      should(JSON.stringify(await host.read())).not.containEql(word);
      return { copy, text };
    };
    const one = await typed('typed-in-may');
    should((await host.apply(setup)).copy).equal(undefined);
    // Said once, with names and never a value.
    should(host.said).eql([
      `took ANTHROPIC_API_KEY, apiKeyHelper out of ${host.file}: its login does not go there. The file as it was is kept at ${one.copy}`,
    ]);
    should((await host.copies()).map(({ at, text, mode }) => ({ copy: at, text, mode }))).eql([
      { ...one, mode: 0o600 },
    ]);
    await Bun.sleep(5);
    const two = await typed('typed-in-june');
    should((await host.copies()).map(({ at, text }) => ({ copy: at, text }))).eql([one, two]);
  });

  it('should make no copy for a line it wrote itself', async () => {
    const host = await machine('claude');
    await host.apply({ login: { store: 'environment', env: { ANTHROPIC_API_KEY: KEY } }, settings: profile });
    await host.apply({ login: SIGNED_IN, settings: profile });
    should(await host.env()).eql({ GITHUB_TOKEN: 'word' });
    should(await host.copies()).eql([]);
  });

  it('should give the launch file no whole settings document beside a sign-in, in either spelling', async () => {
    const value = JSON.stringify({ env: { ANTHROPIC_BASE_URL: GATE } });
    for (const words of [['--settings', value], [`--settings=${value}`]]) {
      const host = await machine('claude');
      const { wrapper, beside } = await host.apply({ login: SIGNED_IN, settings: {}, flags: [...words, '--verbose'] });
      should(beside).eql({ place: 'signed-in', leftOut: ['--settings'] });
      should(wrapper).not.containEql(GATE);
      should(wrapper).containEql('--verbose');
      const key = { store: 'environment', env: { ANTHROPIC_API_KEY: KEY } };
      should((await host.apply({ login: key, settings: {}, flags: words })).wrapper).containEql(GATE);
    }
  });

  it('should keep a line it wrote and the person changed since, and name it', async () => {
    const key = { store: 'environment', env: { ANTHROPIC_API_KEY: KEY } };
    const host = await machine('claude');
    await host.apply({ login: key, settings: profile });
    const now = await host.read();
    await host.before(JSON.stringify({ ...now, env: { ANTHROPIC_BASE_URL: OTHER } }));
    const { lines } = await host.apply({ login: key, settings: { theme: 'dark' } });
    should((await host.env()).ANTHROPIC_BASE_URL).equal(OTHER);
    should(lines).eql([{ takenOut: [], kept: ['ANTHROPIC_BASE_URL'] }]);
  });

  it('should follow a login that gets an address later, and one that names its own', async () => {
    const key = { store: 'environment', env: { ANTHROPIC_API_KEY: KEY } };
    const host = await machine('claude');
    const first = await host.apply({ login: key, settings: profile });
    const later = { ...key, env: { ...key.env, ANTHROPIC_BASE_URL: 'https://own.example' } };
    const second = await host.apply({ login: later, settings: profile });
    // The manifest says another thing, so a republish after the login's change writes the home again.
    should(second.beside).not.eql(first.beside);
    should((await host.env()).ANTHROPIC_BASE_URL).equal(undefined);

    const named = { ...SIGNED_IN, address: 'https://named.example' };
    should((await host.apply({ login: named, settings: profile })).beside).eql({
      place: 'own-address',
      address: 'https://named.example',
      leftOut: ['ANTHROPIC_BASE_URL'],
    });
    should((await host.env()).ANTHROPIC_BASE_URL).equal('https://named.example');
    const { lines } = await host.apply({ login: SIGNED_IN, settings: {} });
    should((await host.env()).ANTHROPIC_BASE_URL).equal(undefined);
    should(lines).equal(undefined);
  });
});

describe('Codex: a runtime’s home and its launch file', () => {
  const provider = {
    model_provider: 'gate',
    model_providers: { gate: { name: 'Gate', base_url: GATE, http_headers: { 'x-one': 'word' } } },
  };
  const own = {
    store: 'environment',
    env: { ACME_KEY: KEY },
    codexProvider: { id: 'acme', name: 'Acme', baseUrl: 'https://own.example/v1', keyVariable: 'ACME_KEY' },
  };

  it('should leave the profile’s provider out of both beside a login with its own', async () => {
    const host = await machine('codex');
    await host.before(`openai_base_url = "${OTHER}"\nmodel = "mine"\n`);
    const { wrapper, lines } = await host.apply({
      login: own,
      settings: provider,
      flags: ['-c', `openai_base_url="${GATE}"`, '--search'],
    });
    const now = await host.read();
    should(now).not.have.property('model_provider');
    should(now).not.have.property('model_providers');
    should(now).not.have.property('openai_base_url');
    should(now.model).equal('mine');
    should(lines).eql([{ takenOut: ['openai_base_url'], kept: [] }]);
    should(wrapper).containEql('--search');
    should(wrapper).containEql('https://own.example/v1');
    should(wrapper).not.containEql(GATE);
  });

  it('should keep a provider chosen by a flag with a key of its own beside a sign-in, and go where the login says', async () => {
    const host = await machine('codex');
    const keyed = { model_providers: { gate: { name: 'Gate', base_url: GATE, env_key: 'GATE_KEY' } } };
    await host.apply({ login: SIGNED_IN, settings: keyed, flags: ['-c', 'model_provider="gate"'] });
    should((await host.read()).model_providers).eql(keyed.model_providers);

    await host.apply({ login: { ...SIGNED_IN, address: 'https://named.example' }, settings: provider });
    const now = await host.read();
    should(now.openai_base_url).equal('https://named.example');
    should(now).not.have.property('model_provider');
  });
});

describe('an apply that takes a typed line out', () => {
  /** Two homes; the first loses its line, and nobody can be asked for the second. */
  const twoHomes = async (options: Parameters<Awaited<ReturnType<typeof fleetWorld>>['provisioner']>[0]) => {
    const world = await fleetWorld();
    parents.push(world.parent);
    const homes = ['one', 'two'].map(name => path.join(world.fleet, 'homes', name));
    const text = JSON.stringify({ env: { ANTHROPIC_API_KEY: 'typed', ANTHROPIC_BASE_URL: GATE } });
    for (const home of homes) {
      await mkdir(home, { recursive: true });
      await writeFile(path.join(home, 'settings.json'), text);
    }
    const plan = {
      manifest: { version: 1, generatedAt: '2026-12-28T08:00:00.000Z', accounts: [], runtimes: [] },
      manifestPath: path.join(world.fleet, 'manifest.json'),
      operations: homes.map(home => ({
        kind: 'settings',
        path: path.join(home, 'settings.json'),
        format: 'json',
        layers: [{ from: 'inline', settings: {} }],
        mode: 0o600,
        preserveExisting: true,
        onePair: { harness: 'claude', home, wrapper: '/bin/one', place: 'signed-in', flags: [] },
      })),
    };
    const apply = async (more: typeof options = {}) =>
      await world.provisioner({ ...options, ...more }).apply(plan as never);
    return { apply, disk: world.disk, text, homes, names: async () => (await readdir(homes[0] as string)).toSorted() };
  };
  const kit = REAL_KITS.get('claude')?.onePair;

  it('should leave no copy behind when it fails later: the file itself stands there again', async () => {
    let asked = 0;
    const { apply, names, homes, text } = await twoHomes({ onePair: () => (asked++ < 2 ? kit : undefined) });
    for (let again = 0; again < 2; again += 1) {
      asked = 0;
      await should(apply()).be.rejected();
      // Twice for the first home, what it would say and what is written; then the second one has nobody to ask.
      should(asked).equal(3);
      should(await names()).eql(['settings.json']);
      should(await readFile(path.join(homes[0] as string, 'settings.json'), 'utf8')).equal(text);
    }
  });

  it('should leave no copy behind when the settings file itself cannot be written, and say nothing is left undone', async () => {
    const { apply, disk, names, homes, text } = await twoHomes({});
    const file = path.join(homes[0] as string, 'settings.json');
    let copied = false;
    const full = faultingDisk(disk, async (call, [at]) => {
      if (call !== 'create') return;
      if (String(at).includes('.before-')) copied = true;
      if (at === file) throw new Error('no space left');
    });
    const failed = await apply({ disk: full }).then(
      () => undefined,
      error => error as FleetApplyFailureError,
    );
    should(failed?.message).containEql('no space left');
    should(failed?.failure.kind).equal('rolled-back');
    should(copied).equal(true);
    should(await names()).eql(['settings.json']);
    should(await readFile(file, 'utf8')).equal(text);
  });

  it('should refuse, and write nothing, when the name of the copy is taken', async () => {
    const now = () => new Date('2026-12-28T08:00:00.000Z');
    const { apply, homes, text } = await twoHomes({ now });
    const taken = path.join(homes[0] as string, 'settings.json.before-20261228T080000000Z');
    await writeFile(taken, 'an earlier one');
    await should(apply()).be.rejectedWith(/refusing to replace/u);
    should(await readFile(taken, 'utf8')).equal('an earlier one');
    should(await readFile(path.join(homes[0] as string, 'settings.json'), 'utf8')).equal(text);
  });
});

describe('a harness nobody can ask', () => {
  it('should write nothing when its own part went between the plan and the write', async () => {
    const world = await fleetWorld();
    parents.push(world.parent);
    const target = path.join(world.fleet, 'homes', 'one', 'settings.json');
    const plan = {
      manifest: { version: 1, generatedAt: '2026-12-28T08:00:00.000Z', accounts: [], runtimes: [] },
      manifestPath: path.join(world.fleet, 'manifest.json'),
      operations: [
        {
          kind: 'settings',
          path: target,
          format: 'json',
          layers: [{ from: 'inline', settings: {} }],
          mode: 0o600,
          preserveExisting: true,
          onePair: { harness: 'claude', place: 'signed-in', flags: [] },
        },
      ],
    };
    const provisioner = world.provisioner({ onePair: () => undefined });
    await should(provisioner.apply(plan as never)).be.rejectedWith(/could not be checked against its login/u);
    await should(readFile(target, 'utf8')).be.rejected();
  });
});
