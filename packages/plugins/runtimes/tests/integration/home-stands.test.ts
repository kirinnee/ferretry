/**
 * DOES EACH HOME HOLD WHAT THE FILES SAY? The real materialiser and the real provisioner over a temp folder: what a publish asks when the
 * manifest and the launch files are the same. Every row ends with an apply that leaves nothing to do, so no file event writes for ever.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { chmod, mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { unavailableSharedHistory } from '../../daemon/adapters/shared-history-unavailable.ts';
import { EMPTY_RUNTIME_IDS, type RuntimeIds } from '../../daemon/lib/account/ids.ts';
import { materialiseFleet } from '../../daemon/lib/account/materialise.ts';
import { type AccountModelDocument, parseAccountModel } from '../../daemon/lib/account/schema.ts';
import type { FleetLayout } from '../../daemon/lib/provisioning.ts';
import { parseSettings } from '../../daemon/lib/settings.ts';
import { REAL_KITS } from '../support/real-kits.ts';
import { cleanupWorlds, fleetWorld } from '../unit/support/fleet-world.ts';

afterEach(cleanupWorlds);

interface Files {
  readonly settings?: Record<string, unknown>;
  /** The instructions: their text, or the name of a file among the assets. */
  readonly rules?: { readonly text: string } | { readonly file: string };
  readonly login?: Record<string, unknown>;
  /** The command of the one MCP server of the profile. */
  readonly server?: string;
  /** The settings of a second runtime, in a profile of its own. */
  readonly beside?: Record<string, unknown>;
}

async function machine(harness: 'claude' | 'codex') {
  const world = await fleetWorld();
  const layout: FleetLayout = {
    stateHome: world.home,
    userHome: world.person,
    fleetDirectory: world.fleet,
    binDirectory: join(world.fleet, 'bin'),
    homesDirectory: join(world.fleet, 'homes'),
    assetsDirectory: join(world.fleet, 'assets'),
    manifestPath: join(world.fleet, 'manifest.json'),
    defaultHomeDirectories: [join(world.person, '.claude'), join(world.person, '.codex')],
  };
  for (const name of ['one.md', 'two.md']) {
    await mkdir(join(layout.assetsDirectory, 'rules'), { recursive: true });
    await writeFile(join(layout.assetsDirectory, 'rules', name), `The rules of ${name}.\n`);
  }
  const window = { open: false };
  const provisioner = world.provisioner({
    sharedHistory: unavailableSharedHistory,
    windows: { look: async () => (window.open ? { now: 'open', found: 'claude' } : { now: 'none' }) },
  });
  const id = '00000000-0000-4000-8000-0000000000e2';
  const second = '00000000-0000-4000-8000-0000000000e3';
  let ids: RuntimeIds = EMPTY_RUNTIME_IDS;
  const plan = ({ settings = {}, rules, login = { store: 'host' }, server, beside }: Files) => {
    const free = [id, second].filter(one => !JSON.stringify(ids).includes(one));
    const made = materialiseFleet({
      model: parseAccountModel({
        version: 1,
        credentials: { mine: { harness, ...login } },
        components: {
          settings: {
            own: { harness, document: settings },
            ...(beside === undefined ? {} : { other: { harness, document: beside } }),
          },
          ...(rules === undefined ? {} : { instructions: { house: rules } }),
          ...(server === undefined ? {} : { mcp: { docs: { command: server } } }),
          modelSets: { models: { models: ['claude-opus-5-5', 'gpt-6'], default: 'claude-opus-5-5' } },
        },
        profiles: {
          default: {
            layers: [
              'settings/own',
              'modelSets/models',
              ...(rules === undefined ? [] : ['instructions/house']),
              ...(server === undefined ? [] : ['mcp/docs']),
            ],
          },
          ...(beside === undefined
            ? {}
            : {
                second: {
                  layers: ['settings/other', 'modelSets/models', ...(server === undefined ? [] : ['mcp/docs'])],
                },
              }),
        },
        runtimes: {
          one: { credential: 'mine', profile: 'default' },
          ...(beside === undefined ? {} : { two: { credential: 'mine', profile: 'second' } }),
        },
      } as unknown as AccountModelDocument),
      layout,
      ids,
      mint: () => free.shift() ?? id,
      generatedAt: '2026-12-28T08:00:00.000Z',
      bodies: {
        settings: { own: settings, ...(beside === undefined ? {} : { other: beside }) },
        ...(rules !== undefined && 'text' in rules ? { instructions: { house: rules.text } } : {}),
      },
      claudeStatusline: () => "'fy' statusline",
      fyCommand: '/bin/true',
      hostCodexHome: join(world.person, '.codex'),
      acceptsAutoPermissionMode: true,
      kits: REAL_KITS,
    });
    ids = made.ids;
    return made;
  };
  const home = join(layout.homesDirectory, id);
  const file = join(home, harness === 'claude' ? 'settings.json' : 'config.toml');
  const format = harness === 'claude' ? 'json' : 'toml';
  const secondHome = join(layout.homesDirectory, second);
  return {
    home,
    second: { home: secondHome, file: join(secondHome, harness === 'claude' ? 'settings.json' : 'config.toml') },
    window,
    /** One apply, whatever is left to do after it. */
    once: async (files: Files) => void (await provisioner.apply(plan(files))),
    file,
    rulesFile: join(home, harness === 'claude' ? 'CLAUDE.md' : 'AGENTS.md'),
    read: async () => parseSettings(await readFile(file, 'utf8'), format),
    stands: async (files: Files) => await provisioner.homesStand(plan(files)),
    /** Applies the files, and proves that there is nothing left to do after it. */
    apply: async (files: Files) => {
      await provisioner.apply(plan(files));
      expect(await provisioner.homesStand(plan(files))).toBe(true);
    },
  };
}

const deny = (...list: string[]) => ({ permissions: { deny: list } });
/** Which file it is, and when it was written last: another one after a file was made anew, however alike. */
const same = async (file: string) => {
  const { ino, mtimeNs, ctimeNs } = await stat(file, { bigint: true });
  return { ino, mtimeNs, ctimeNs };
};

describe.each(['claude', 'codex'] as const)('a home of %s', harness => {
  test('that was never made does not stand, and stands once it is made', async () => {
    const host = await machine(harness);
    expect(await host.stands({})).toBe(false);
    await host.apply({});
  });

  test('does not stand when a settings file says something else, and holds it after the apply', async () => {
    const host = await machine(harness);
    await host.apply({ settings: { one: { word: 'a' } } });
    expect(await host.stands({ settings: { one: { word: 'b' } } })).toBe(false);
    await host.apply({ settings: { one: { word: 'b' } } });
    expect(await host.read()).toMatchObject({ one: { word: 'b' } });
  });

  test('keeps its very file when an edit concerns another home alone', async () => {
    const host = await machine(harness);
    const beside = { two: { word: 'x' } };
    await host.apply({ settings: { one: { word: 'a' } }, beside });
    if (harness === 'codex') {
      await writeFile(host.second.file, `# mine\n${await readFile(host.second.file, 'utf8')}`);
    }
    const [before, changed] = [await same(host.second.file), await same(host.file)];
    await host.apply({ settings: { one: { word: 'b' } }, beside });
    expect(await same(host.second.file)).toEqual(before);
    expect(await same(host.file)).not.toEqual(changed);
    expect(await host.read()).toMatchObject({ one: { word: 'b' } });
  });

  test('gets its settings file back for its owner alone', async () => {
    const host = await machine(harness);
    await host.apply({ settings: { one: { word: 'a' } } });
    await chmod(host.file, 0o644);
    await host.apply({ settings: { one: { word: 'a' } } });
    expect((await stat(host.file)).mode & 0o777).toBe(0o600);
  });

  test('stands with keys of its own that the harness wrote there', async () => {
    const host = await machine(harness);
    const files = { settings: { one: { word: 'a' } } };
    await host.apply(files);
    const text = await readFile(host.file, 'utf8');
    await writeFile(host.file, harness === 'claude' ? text.replace('{', '{"itsOwn": 1,') : `itsOwn = 1\n${text}`);
    expect(await host.stands(files)).toBe(true);
    expect(await host.read()).toMatchObject({ itsOwn: 1 });
  });

  test('does not stand when the instructions say something else, lead elsewhere or are gone', async () => {
    const host = await machine(harness);
    await host.apply({ rules: { text: 'Be brief.' } });
    for (const rules of [{ text: 'Be kind.' }, { file: 'rules/one.md' }, { file: 'rules/two.md' }, undefined]) {
      const files = rules === undefined ? {} : { rules };
      expect(await host.stands(files)).toBe(false);
      await host.apply(files);
    }
  });

  test('stands with instructions the person wrote over there: an apply would leave them too', async () => {
    const host = await machine(harness);
    await host.apply({ rules: { text: 'Be brief.' } });
    await writeFile(host.rulesFile, 'Mine.');
    await host.apply({ rules: { text: 'Be kind.' } });
    expect(await readFile(host.rulesFile, 'utf8')).toBe('Mine.');
  });

  test('stands when nobody can judge its settings file: an apply refuses it or leaves it', async () => {
    const host = await machine(harness);
    await host.apply({});
    await writeFile(host.file, '{ not a document');
    expect(await host.stands({ settings: { one: 'b' } })).toBe(true);
  });
});

test('the MCP servers of the profile reach a home of Claude and leave it again; the person’s own one stays', async () => {
  const host = await machine('claude');
  await host.apply({});
  const servers = async () =>
    (JSON.parse(await readFile(join(host.home, '.claude.json'), 'utf8')) as { mcpServers?: Record<string, object> })
      .mcpServers ?? {};
  expect(await host.stands({ server: 'one' })).toBe(false);
  await host.apply({ server: 'one' });
  const file = JSON.parse(await readFile(join(host.home, '.claude.json'), 'utf8')) as { mcpServers: object };
  const own = { command: 'mine' };
  await writeFile(
    join(host.home, '.claude.json'),
    JSON.stringify({ ...file, mcpServers: { ...file.mcpServers, own } }),
  );
  expect(await host.stands({ server: 'one' })).toBe(true);
  expect(await host.stands({ server: 'two' })).toBe(false);
  await host.apply({ server: 'two' });
  expect(await servers()).toMatchObject({ docs: { command: 'two' }, own });
  expect(await host.stands({})).toBe(false);
  await host.apply({});
  expect(await servers()).toEqual({ own });
});

describe('what a settings file of Claude denies', () => {
  test('is in the home after one apply, and leaves it with the file that named it, the last one too', async () => {
    const host = await machine('claude');
    await host.apply({ settings: deny('Glob', 'Grep') });
    expect(await host.read()).toMatchObject(deny('Glob', 'Grep'));
    for (const settings of [deny('Grep'), {}]) {
      expect(await host.stands({ settings })).toBe(false);
      await host.apply({ settings });
    }
    expect(JSON.stringify(await host.read())).not.toMatch(/Glob|Grep/u);
  });

  test('stands beside what the person denied from inside Claude, and that stays through every change', async () => {
    const host = await machine('claude');
    await host.apply({ settings: deny('Glob') });
    const now = await host.read();
    await writeFile(host.file, JSON.stringify({ ...now, ...deny('Glob', 'Bash(rm:*)') }));
    expect(await host.stands({ settings: deny('Glob') })).toBe(true);
    await host.apply({ settings: deny('Grep') });
    expect(await host.read()).toMatchObject(deny('Grep', 'Bash(rm:*)'));
    await host.apply({});
    expect(await host.read()).toMatchObject(deny('Bash(rm:*)'));
  });

  test('a guard of the person stays when the profile names it too for a while and then no more', async () => {
    const host = await machine('claude');
    await host.apply({ settings: deny('Glob') });
    await writeFile(host.file, JSON.stringify({ ...(await host.read()), ...deny('Glob', 'Bash(rm:*)') }));
    await host.apply({ settings: deny('Glob', 'Bash(rm:*)') });
    await host.apply({ settings: deny('Grep') });
    expect(await host.read()).toMatchObject(deny('Grep', 'Bash(rm:*)'));
  });

  test('a home an edit does not concern keeps both its files, and what is the plan’s in them can still leave', async () => {
    const host = await machine('claude');
    const own = join(host.second.home, '.claude.json');
    const read = async (file: string) => JSON.parse(await readFile(file, 'utf8')) as Record<string, unknown>;
    await host.apply({ settings: deny('Glob'), beside: deny('Grep'), server: 'one' });
    await writeFile(
      host.second.file,
      JSON.stringify({ ...(await read(host.second.file)), ...deny('Grep', 'Bash(rm:*)') }),
    );
    await writeFile(own, JSON.stringify({ ...(await read(own)), itsOwn: 1 }));
    const before = [await same(host.second.file), await same(own)];
    await host.apply({ settings: deny('Glob', 'Write'), beside: deny('Grep'), server: 'one' });
    expect([await same(host.second.file), await same(own)]).toEqual(before);
    expect(await host.read()).toMatchObject(deny('Glob', 'Write'));
    await host.apply({ settings: deny('Glob'), beside: {} });
    expect(await read(host.second.file)).toMatchObject(deny('Bash(rm:*)'));
    const left = await read(own);
    expect(left).toMatchObject({ itsOwn: 1 });
    expect(JSON.stringify(left)).not.toContain('docs');
  });

  test('the same beside a key of its own, where the file is judged with its login', async () => {
    const host = await machine('claude');
    const login = { store: 'environment', env: { ANTHROPIC_API_KEY: '${secret:ONE}' } };
    await host.apply({ login, settings: deny('Glob') });
    expect(await host.stands({ login, settings: {} })).toBe(false);
    await host.apply({ login, settings: {} });
    expect(JSON.stringify(await host.read())).not.toContain('Glob');
  });

  test('a rule taken out while a window is open leaves the home once the window is closed', async () => {
    const host = await machine('claude');
    const pair = { env: { ANTHROPIC_BASE_URL: 'https://gateway.example', ANTHROPIC_AUTH_TOKEN: 'word' } };
    await host.apply({ settings: { ...pair, ...deny('Glob') } });
    host.window.open = true;
    await host.once({ settings: pair });
    expect(await host.read()).toMatchObject(deny('Glob'));
    host.window.open = false;
    expect(await host.stands({ settings: pair })).toBe(false);
    await host.apply({ settings: pair });
    expect(JSON.stringify(await host.read())).not.toContain('Glob');
  });

  test('a home from before the record knew such lists is written once more, and then known', async () => {
    const host = await machine('claude');
    await host.apply({ settings: deny('Glob') });
    const record = (await Array.fromAsync(new Bun.Glob('**/*.json').scan({ cwd: host.home, dot: true })))
      .map(name => join(host.home, name))
      .filter(name => dirname(name) !== host.home);
    for (const name of record) {
      const text = await readFile(name, 'utf8');
      if (!text.includes('"members"')) continue;
      const kept = JSON.parse(text) as { members: Record<string, string> };
      const members = Object.fromEntries(Object.entries(kept.members).filter(([key]) => !key.startsWith('list:')));
      await writeFile(name, JSON.stringify({ ...kept, members }));
    }
    expect(await host.stands({ settings: deny('Glob') })).toBe(false);
    await host.apply({ settings: deny('Glob') });
  });
});
