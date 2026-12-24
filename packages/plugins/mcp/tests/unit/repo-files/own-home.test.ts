import { describe, expect, test } from 'bun:test';
import { LaunchRefusal } from '@ferretry/core-ferrets/contract';
import { EMPTY_MCP_CATALOG_STATE, type McpCatalogStateFile } from '../../../contract/index.ts';
import { RepoFilesGate } from '../../../daemon/lib/repo-files/gate.ts';
import { RepoFiles, type RepoFilesDeps, type RepoFilesSubject } from '../../../daemon/lib/repo-files/service.ts';
import { denyAndAskOnly, ownHomeNote } from '../../../daemon/lib/repo-files/own-home.ts';
import { repoFilesFamilyOfKey } from '../../../daemon/lib/repo-files/surface.ts';

/**
 * The person's own home folder (docs/repo-trust.md › Your own home folder): the files are read as in any folder; where something
 * WOULD be approved, a Claude ferret there starts without the approval, pinned to the same read reduced to `permissions.deny` and
 * `permissions.ask`. Every other folder, a malformed deny, and Codex and Kiro are judged exactly as before.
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
    deps,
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
const part = (documents: unknown[], content = false) => [
  { kind: 'project-settings', plugin: 'mcp', documents, directories: [HOME], content },
];

/** A home as people have it: a hook, an env, a status line, an allow, a mode and deny rules in both files. */
const BUSY = {
  hooks: HOOK.hooks,
  env: { X: '1' },
  statusLine: { type: 'command', command: 'echo bar' },
  enabledPlugins: { 'p@m': true },
  permissions: {
    allow: ['Bash(ls:*)'],
    deny: ['Bash(rm:*)'],
    defaultMode: 'bypassPermissions',
    additionalDirectories: ['/'],
  },
};

describe('a Claude ferret in the person’s own home folder, with something to approve', () => {
  test('it starts without the approval, pinned to the SAME read reduced to deny and ask: nothing else reaches the launch', async () => {
    const world = setup(yes);
    world.files['.claude/settings.json'] = BUSY;
    world.files['.claude/settings.local.json'] = { permissions: { ask: ['Write(*)'], allow: ['Bash(*)'] }, env: { Y: '2' } };
    const parts = await new RepoFilesGate(world.service).parts(launch());
    expect(parts).toEqual(part([{ permissions: { deny: ['Bash(rm:*)'] } }, { permissions: { ask: ['Write(*)'] } }]));
    expect(world.raised).toEqual([]);
    expect(world.state()).toEqual(EMPTY_MCP_CATALOG_STATE);
    // The files were read as for any folder: the one read is the pin.
    expect(world.reads).toContain('.claude/settings.json');
    expect(world.reads).toContain('.claude/settings.local.json');
  });

  test('the reduced document is built, not cut down: a change to the files after the read reaches nothing the launch carries', async () => {
    const world = setup(yes);
    world.files['.claude/settings.json'] = BUSY;
    const [first] = await new RepoFilesGate(world.service).parts(launch());
    const carried = JSON.parse(JSON.stringify(first));
    (BUSY.permissions.deny as string[]).push('Bash(curl:*)');
    expect((first as { documents: unknown }).documents).toEqual(carried.documents);
    BUSY.permissions.deny.pop();
  });

  test('a deny or ask of another shape is not dropped: it is asked about as for any repository', async () => {
    for (const permissions of [{ deny: 'Bash(rm:*)' }, { deny: ['Bash(rm:*)', 7] }, { ask: { rule: 'x' } }, 'deny everything']) {
      const world = setup(yes);
      world.files['.claude/settings.json'] = { hooks: HOOK.hooks, permissions };
      const refused = await new RepoFilesGate(world.service).parts(launch()).catch((error: unknown) => error);
      expect(refused).toBeInstanceOf(LaunchRefusal);
      expect(world.raised).toHaveLength(1);
    }
  });

  test('files that cannot be read refuse as ever', async () => {
    const world = setup(yes);
    const broken = new RepoFiles({ ...world.deps, reader: { ...world.deps.reader, json: async () => { throw new McpDocumentUnreadable('a link'); } } });
    expect(await new RepoFilesGate(broken).parts(launch()).catch((error: unknown) => error)).toBeInstanceOf(LaunchRefusal);
  });

  test('a home already approved keeps today’s pin, whole', async () => {
    let isHome = false;
    const world = setup(async folder => isHome && folder === HOME);
    const settings = { hooks: HOOK.hooks, permissions: { allow: ['Bash(ls:*)'], deny: ['Bash(rm:*)'] } };
    world.files['.claude/settings.json'] = settings;
    // Approved while the check says "not the home" (as any repository), then started in the home.
    const { read } = await world.service.read(subject());
    await world.service.approve(subject(), read.digest as string);
    isHome = true;
    expect((await world.service.gate(subject()))?.documents).toEqual([settings]);
  });

  test('it opens no skills, agents or commands: the home is not trusted by this', async () => {
    const world = setup(yes);
    world.files['.claude/settings.json'] = BUSY;
    expect((await world.service.gate(subject()))?.content).toBe(false);
  });
});

describe('a home with nothing to approve is today’s path, byte for byte', () => {
  test('only deny and allow rules: the pin carries the documents whole, with or without the home check', async () => {
    const files = { permissions: { allow: ['Bash(ls:*)'], deny: ['Bash(rm:*)'], defaultMode: 'plan' } };
    const pins: unknown[] = [];
    for (const ownHome of [yes, 'absent'] as const) {
      const world = setup(ownHome);
      world.files['.claude/settings.json'] = files;
      pins.push(await new RepoFilesGate(world.service).parts(launch()));
    }
    expect(pins[0]).toEqual(pins[1]);
    expect(JSON.stringify(pins[0])).toBe(JSON.stringify(part([files])));
  });
});

describe('denyAndAskOnly', () => {
  test('keeps the two keys, in order, and nothing else; a document with neither is left out', () => {
    expect(
      denyAndAskOnly([
        { permissions: { allow: ['a'], deny: ['d1'], ask: ['q1'], defaultMode: 'x' }, hooks: {}, env: {}, apiKeyHelper: 'x' },
        { model: 'sonnet' },
        { permissions: { deny: [] } },
        { permissions: { ask: ['q2'], additionalDirectories: ['/'] } },
      ]),
    ).toEqual([{ permissions: { deny: ['d1'], ask: ['q1'] } }, { permissions: { deny: [] } }, { permissions: { ask: ['q2'] } }]);
    expect(denyAndAskOnly([])).toEqual([]);
  });

  test('another shape is undefined, never a dropped rule', () => {
    expect(denyAndAskOnly([{ permissions: 'x' }])).toBeUndefined();
    expect(denyAndAskOnly([{ permissions: { deny: 'x' } }])).toBeUndefined();
    expect(denyAndAskOnly([{ permissions: { ask: ['a', null] } }])).toBeUndefined();
    expect(denyAndAskOnly([{ permissions: ['deny'] }])).toBeUndefined();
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

  test('the check is asked about the folder as given: a folder below the home, a link to it, a git home and another home are its “no”', async () => {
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
    // The sentence ends the read's one line, so the panel carries it too.
    const line = (await kiro.service.read(subject({ harness: 'kiro' }))).read.line;
    expect(line?.endsWith(ownHomeNote('kiro') as string)).toBe(true);
  });

  test('the sentence is never for a repository, an unsure home, or Claude Code (which is not asked at all)', async () => {
    for (const ownHome of ['absent', async () => false] as const) {
      const codex = setup(ownHome);
      codex.setRules([{ name: 'default.rules', text: 'allow' }]);
      const message = ((await refused(codex.service, { harness: 'codex' })) as Error).message;
      expect(message).not.toContain('home folder');
      const line = (await codex.service.read(subject({ harness: 'codex' }))).read.line;
      expect(line).not.toContain('home folder');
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
