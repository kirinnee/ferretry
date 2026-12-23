import { describe, expect, test } from 'bun:test';
import { LaunchRefusal } from '@ferretry/core-ferrets/contract';
import { EMPTY_MCP_CATALOG_STATE, type McpCatalogStateFile } from '../../../contract/index.ts';
import { RepoFilesGate } from '../../../daemon/lib/repo-files/gate.ts';
import { RepoFiles, type RepoFilesDeps, type RepoFilesSubject } from '../../../daemon/lib/repo-files/service.ts';
import { ownHomeNote, ownHomeNoteIn } from '../../../daemon/lib/repo-files/own-home-words.ts';
import { repoFilesFamilyOfKey } from '../../../daemon/lib/repo-files/surface.ts';

/**
 * The person's own home folder (docs/repo-trust.md › Your own home folder): a Claude ferret there is asked nothing and pinned to NO
 * project settings, the files are not even read; every other folder, and Codex and Kiro, are judged exactly as before.
 */

const HOME = '/home/someone';
const HOOK = { hooks: { Stop: [{ hooks: [{ type: 'command', command: 'echo stopped' }] }] } };
const subject = (over: Partial<RepoFilesSubject> = {}): RepoFilesSubject => ({
  id: 'ferret-1',
  harness: 'claude-code',
  folder: HOME,
  ...over,
});

function setup(ownHome: RepoFilesDeps['ownHome'] | 'absent') {
  const reads: string[] = [];
  const raised: unknown[] = [];
  const files: Record<string, unknown> = { '.claude/settings.json': HOOK };
  let state: McpCatalogStateFile = EMPTY_MCP_CATALOG_STATE;
  let rules: { name: string; text: string }[] = [];
  const deps: RepoFilesDeps = {
    reader: {
      documents: async (_ferret, _folder, directory) => {
        reads.push(directory);
        return Object.entries(files)
          .filter(([file]) => file.startsWith(directory + '/'))
          .map(([file, document]) => ({ file, document }));
      },
      json: async (_ferret, _folder, relative) => {
        reads.push(relative);
        return files[relative] ?? null;
      },
      file: async (_ferret, _folder, relative) => {
        reads.push(relative);
        return null;
      },
      rules: async () => {
        reads.push('.codex/rules');
        return rules;
      },
    },
    state: {
      read: async () => state,
      update: async change => {
        const done = change(state);
        if (done.file !== undefined) state = done.file;
        return done.result;
      },
    },
    // A home that is no checkout: git knows nothing of it, so it is its own common directory.
    facts: async root => ({ common: root }),
    ...(ownHome === 'absent' ? {} : { ownHome }),
    orgs: () => [],
    family: repoFilesFamilyOfKey,
    ferrets: { get: async () => subject(), resume: async () => true },
    asks: {
      raise: async request => {
        raised.push(request);
        return 'ask-1';
      },
      close: async () => undefined,
    },
    redact: async text => text,
    now: () => '2026-12-23T00:00:00.000Z',
  };
  return {
    files,
    reads,
    raised,
    state: () => state,
    setRules: (next: { name: string; text: string }[]) => (rules = next),
    service: new RepoFiles(deps),
  };
}

const launch = () => ({ ferret: 'ferret-1', harness: 'claude-code', folder: HOME }) as never;
const yes = async (folder: string) => folder === HOME;

describe('a Claude ferret in the person’s own home folder', () => {
  test('nothing is asked and nothing is read: the launch is pinned to NO project settings', async () => {
    const world = setup(yes);
    const reading = await world.service.read(subject());
    expect(reading.read).toEqual({ state: 'none', folder: HOME, entries: [] });
    expect(reading.pin).toEqual({ documents: [], directories: [HOME] });
    const parts = await new RepoFilesGate(world.service).parts(launch());
    expect(parts).toEqual([
      { kind: 'project-settings', plugin: 'mcp', documents: [], directories: [HOME], content: false },
    ]);
    // The hook in ~/.claude/settings.json was never looked at, so it cannot reach the launch, and nothing is waiting or asked.
    expect(world.reads).toEqual([]);
    expect(world.raised).toEqual([]);
    expect(world.state()).toEqual(EMPTY_MCP_CATALOG_STATE);
  });

  test('a hook written into the home’s settings.json after the judge changes nothing the next launch carries', async () => {
    const world = setup(yes);
    const gate = new RepoFilesGate(world.service);
    delete world.files['.claude/settings.json'];
    const spec = launch();
    const before = await gate.parts(spec);
    world.files['.claude/settings.json'] = HOOK;
    world.files['.claude/settings.local.json'] = { env: { X: '1' }, statusLine: { type: 'command', command: 'x' } };
    const after = await gate.parts(spec);
    expect(after).toEqual(before);
    expect(after).toEqual([
      { kind: 'project-settings', plugin: 'mcp', documents: [], directories: [HOME], content: false },
    ]);
    expect(world.reads).toEqual([]);
  });

  test('it opens no skills, agents or commands: the home is not trusted by this', async () => {
    const world = setup(yes);
    const pin = await world.service.gate(subject());
    expect(pin?.content).toBe(false);
  });
});

describe('every other case is judged as ever', () => {
  const refused = async (service: RepoFiles, over: Partial<RepoFilesSubject> = {}) =>
    await service.gate(subject(over)).catch((error: unknown) => error);

  test('the same files in a folder the check does not call the home still refuse, with the ask', async () => {
    for (const ownHome of ['absent', async () => false, async () => Promise.reject(new Error('boom'))] as const) {
      const world = setup(ownHome);
      expect(await refused(world.service)).toBeInstanceOf(LaunchRefusal);
      expect(world.raised).toHaveLength(1);
    }
  });

  test('the check is asked about the folder as given, and a folder below the home, a link to it, a git home and another home are its “no”', async () => {
    const asked: string[] = [];
    const world = setup(async folder => {
      asked.push(folder);
      return false;
    });
    for (const folder of [`${HOME}/work`, '/links/home', '/home/other', HOME]) {
      expect(await refused(world.service, { folder })).toBeInstanceOf(LaunchRefusal);
    }
    expect(asked).toEqual([`${HOME}/work`, '/links/home', '/home/other', HOME]);
  });

  test('Codex in the home still asks about its rules, and Kiro about its workspace files — and each says why', async () => {
    const codex = setup(yes);
    codex.setRules([{ name: 'default.rules', text: 'prefix_rule(pattern=["ls"], decision="allow")' }]);
    const asked = await refused(codex.service, { harness: 'codex' });
    expect(asked).toBeInstanceOf(LaunchRefusal);
    expect((asked as Error).message).toContain(
      'This is your home folder, so these are your own Codex settings. Codex reads them by itself and Ferretry cannot leave them out.',
    );
    expect(codex.raised).toHaveLength(1);
    expect(codex.raised[0]).toMatchObject({ why: expect.stringContaining('your own Codex settings') });
    const kiro = setup(yes);
    kiro.files['.kiro/hooks/a.json'] = { hooks: [{ command: 'x' }] };
    const kiroAsked = await refused(kiro.service, { harness: 'kiro' });
    expect(kiroAsked).toBeInstanceOf(LaunchRefusal);
    expect((kiroAsked as Error).message).toContain('your own Kiro settings. Kiro reads them by itself');
    expect(kiro.raised).toHaveLength(1);
    // The sentence is found at the end of the read's line, for a surface that composes its own text.
    const line = (await kiro.service.read(subject({ harness: 'kiro' }))).read.line;
    expect(ownHomeNoteIn(line)).toBe(ownHomeNote('kiro'));
  });

  test('the sentence is never for a repository, an unsure home, or Claude Code (which is not asked at all)', async () => {
    for (const ownHome of ['absent', async () => false] as const) {
      const codex = setup(ownHome);
      codex.setRules([{ name: 'default.rules', text: 'allow' }]);
      const message = ((await refused(codex.service, { harness: 'codex' })) as Error).message;
      expect(message).not.toContain('home folder');
      const line = (await codex.service.read(subject({ harness: 'codex' }))).read.line;
      expect(ownHomeNoteIn(line)).toBeUndefined();
    }
    expect(ownHomeNote('claude')).toBeUndefined();
    const claude = setup(yes);
    expect((await claude.service.read(subject())).read.line).toBeUndefined();
  });

  test('a ferret in an ordinary repository is judged exactly as before: its settings are read and it is refused until approved', async () => {
    const world = setup(yes);
    expect(await refused(world.service, { folder: '/work/app' })).toBeInstanceOf(LaunchRefusal);
    expect(world.reads).toContain('.claude/settings.json');
  });
});
