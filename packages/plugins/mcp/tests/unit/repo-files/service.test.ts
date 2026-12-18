import { describe, expect, test } from 'bun:test';
import { LaunchRefusal } from '@ferretry/core-ferrets/contract';
import { sampleLaunchSpec } from '@ferretry/core-ferrets/contract/testing';
import { EMPTY_MCP_CATALOG_STATE, type McpCatalogStateFile } from '../../../contract/index.ts';
import { McpDocumentUnreadable, McpInventoryRefusal } from '../../../daemon/lib/inventory/service.ts';
import { repoFilesFamilyOfKey } from '../../../daemon/lib/repo-files/surface.ts';
import { repoFilesRoutes } from '../../../daemon/routes.ts';
import { RepoFilesGate } from '../../../daemon/lib/repo-files/gate.ts';
import { RepoFiles, type RepoFilesDeps, type RepoFilesSubject } from '../../../daemon/lib/repo-files/service.ts';

/** A ferret's repository files behind the one approval: read, refuse, approve, start again (docs/repo-trust.md). */

const FOLDER = '/work/app';
const ORIGIN = 'git@github.com:Owner/App.git';
const subject = (over: Partial<RepoFilesSubject> = {}): RepoFilesSubject => ({
  id: 'ferret-1',
  harness: 'claude-code',
  folder: FOLDER,
  ...over,
});

const HOOK = { hooks: { Stop: [{ hooks: [{ type: 'command', command: 'echo stopped' }] }] } };

function world(over: { settings?: Record<string, unknown>; rules?: { name: string; text: string }[] } = {}) {
  const files: Record<string, unknown> = {
    '.claude/settings.json': HOOK,
    '.claude/settings.local.json': null,
    ...over.settings,
  };
  let rules = over.rules ?? [];
  let state: McpCatalogStateFile = EMPTY_MCP_CATALOG_STATE;
  let unreadable: string | undefined;
  const raised: unknown[] = [];
  const closed: [string, string][] = [];
  const resumed: string[] = [];
  const facts: string[] = [];
  const world = {
    files,
    set state(next: McpCatalogStateFile) {
      state = next;
    },
    get state() {
      return state;
    },
    setRules: (next: { name: string; text: string }[]) => (rules = next),
    unreadable: (message: string | undefined) => (unreadable = message),
    raised,
    closed,
    resumed,
    facts,
    resumeOk: true,
    askId: 'ask_1' as string | undefined,
    secrets: [] as string[],
  };
  const deps: RepoFilesDeps = {
    reader: {
      documents: async (_ferret, _folder, directory) => {
        if (unreadable !== undefined) throw new McpDocumentUnreadable(unreadable);
        return Object.entries(files)
          .filter(([file]) => file.startsWith(directory + '/'))
          .map(([file, document]) => ({ file, document }));
      },
      json: async (_ferret, _folder, relative) => {
        if (unreadable !== undefined) throw new McpDocumentUnreadable(unreadable);
        return files[relative] ?? null;
      },
      rules: async () => {
        if (unreadable !== undefined) throw new McpDocumentUnreadable(unreadable);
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
    facts: async root => {
      facts.push(root);
      return { common: `${root}/.git`, top: root, origin: ORIGIN, branch: 'main' };
    },
    family: repoFilesFamilyOfKey,
    ferrets: {
      get: async id => (id === 'ferret-1' ? subject() : undefined),
      resume: async id => {
        resumed.push(id);
        return world.resumeOk;
      },
    },
    asks: {
      raise: async request => {
        raised.push(request);
        return world.askId;
      },
      close: async (id, note) => {
        closed.push([id, note]);
      },
    },
    redact: async text => world.secrets.reduce((masked, secret) => masked.split(secret).join('••••'), text),
    now: () => '2026-12-18T00:00:00.000Z',
  };
  return { w: world, files: new RepoFiles(deps), deps };
}

describe('reading a ferret’s repository files', () => {
  test('unlisted harnesses pass the launch gate without reading repository files or raising an approval', async () => {
    const { files, w } = world();
    w.unreadable('the repository reader must not be reached');
    const gate = new RepoFilesGate(files);
    for (const harness of [
      'antigravity',
      'copilot',
      'dsh',
      'ferretry-free',
      'ferretry-strict',
      'opencode',
      'external-agent',
    ]) {
      expect(await files.read(subject({ harness }))).toEqual({
        read: { state: 'none', folder: FOLDER, entries: [] },
        raw: [],
      });
      expect(await gate.parts(sampleLaunchSpec(harness))).toEqual([]);
    }
    expect(w.facts).toEqual([]);
    expect(w.raised).toEqual([]);
    expect(w.state).toEqual(EMPTY_MCP_CATALOG_STATE);
  });

  test('a known repository with nothing to approve holds nothing', async () => {
    const { files } = world({
      settings: { '.claude/settings.json': { model: 'opus', permissions: { allow: ['Bash(ls:*)'] } } },
    });
    expect((await files.read(subject())).read).toEqual({ state: 'none', folder: FOLDER, entries: [] });
  });

  test('unapproved files are pending: every entry in full, one digest, and the line saying what is off', async () => {
    const { files } = world({
      settings: {
        '.claude/settings.local.json': { env: { NODE_OPTIONS: '--require ./x.js' }, statusLine: { command: './s.sh' } },
      },
    });
    const { read, key } = await files.read(subject());
    expect(read.state).toBe('pending');
    expect(read.entries.map(entry => `${entry.file} ${entry.label}: ${entry.text}`)).toEqual([
      '.claude/settings.json hooks.Stop[0].hooks[0]: echo stopped',
      '.claude/settings.local.json env.NODE_OPTIONS: --require ./x.js',
      '.claude/settings.local.json statusLine: ./s.sh',
    ]);
    expect(read.digest).toMatch(/^[0-9a-f]{64}$/u);
    expect(read.line).toContain('3 items (hooks, environment variables, commands)');
    expect(read.line).toContain('.claude/settings.json, .claude/settings.local.json');
    expect(key).toBe('claude\ngithub.com/owner/app');
    expect(read.changes).toBeUndefined();
  });

  test('a stored secret in a command is masked on screen and the person is told', async () => {
    const { files, w } = world();
    w.secrets.push('echo');
    const { read } = await files.read(subject());
    expect(read.entries[0]?.text).toBe('•••• stopped');
    expect(read.warning).toContain('masked');
  });

  test('a file the harness would read and Ferretry cannot is unreadable, with the remedy', async () => {
    const { files, w } = world();
    w.unreadable('/work/app/.claude/settings.json is a link.');
    const { read } = await files.read(subject());
    expect(read.state).toBe('unreadable');
    expect(read.line).toContain('is a link. The harness would read it and Ferretry cannot tell what it runs');
  });

  test('another failure is not hidden as an empty folder', async () => {
    const { files, deps } = world();
    const broken = new RepoFiles({
      ...deps,
      reader: { ...deps.reader, json: async () => Promise.reject(new Error('disk')) },
    });
    await expect(broken.read(subject())).rejects.toThrow('disk');
    void files;
  });

  test('Codex reads the rule files of the folder', async () => {
    const { files, w } = world({
      rules: [{ name: 'a.rules', text: 'prefix_rule(pattern=["touch"], decision="allow")' }],
    });
    const { read, key } = await files.read(subject({ harness: 'codex' }));
    expect(read.state).toBe('pending');
    expect(read.line).toContain('rules that allow commands');
    expect(key).toBe('codex\ngithub.com/owner/app');
    w.setRules([]);
    expect((await files.read(subject({ harness: 'codex' }))).read.state).toBe('none');
  });
});

describe('the one approval', () => {
  test('approving the digest covers the repository, whichever branch or worktree asks, and a change asks again with what changed', async () => {
    const { files, w } = world();
    const first = (await files.read(subject())).read;
    expect(await files.approve(subject(), first.digest as string)).toEqual({
      approval: 'approved',
      changed: true,
      resumed: 0,
    });
    // Another worktree of the same repository (another folder, the same origin) reads the same files: approved.
    const elsewhere = await files.read(subject({ folder: '/work/app-wt' }));
    expect(elsewhere.read.state).toBe('approved');
    expect(w.facts).toContain('/work/app-wt');
    // Approving again is no change.
    expect(await files.approve(subject(), first.digest as string)).toEqual({
      approval: 'approved',
      changed: false,
      resumed: 0,
    });
    // A hook rewritten, one added and an env var gone: asks again, and says what changed.
    w.files['.claude/settings.json'] = {
      hooks: { Stop: [{ hooks: [{ command: 'echo other' }] }], Start: [{ hooks: [{ command: 'echo new' }] }] },
    };
    const changed = (await files.read(subject())).read;
    expect(changed.state).toBe('changed');
    expect(changed.line).toContain('Changed since you approved them');
    expect(changed.changes?.changed.map(pair => [pair.before.text, pair.after.text])).toEqual([
      ['echo stopped', 'echo other'],
    ]);
    expect(changed.changes?.added.map(entry => entry.text)).toEqual(['echo new']);
    expect(changed.changes?.removed).toEqual([]);
  });

  test('only the digest the person saw is approved', async () => {
    const { files } = world();
    await expect(files.approve(subject(), 'a'.repeat(64))).rejects.toMatchObject({
      status: 409,
      code: 'repo_files_changed',
    });
  });

  test('files that cannot be read cannot be approved', async () => {
    const { files, w } = world();
    w.unreadable('x');
    await expect(files.approve(subject(), 'a'.repeat(64))).rejects.toBeInstanceOf(McpInventoryRefusal);
  });

  test('a repository with nothing to approve answers approved and starts nobody it did not refuse', async () => {
    const { files } = world({ settings: { '.claude/settings.json': {} } });
    expect(await files.approve(subject(), 'a'.repeat(64))).toEqual({
      approval: 'approved',
      changed: false,
      resumed: 0,
    });
  });

  test('every ferret refused for these files starts again by itself, and the ask closes once', async () => {
    const { files, w } = world();
    await expect(files.gate(subject())).rejects.toBeInstanceOf(LaunchRefusal);
    await expect(files.gate(subject({ id: 'ferret-2' }))).rejects.toBeInstanceOf(LaunchRefusal);
    expect(Object.keys(w.state.waiting).sort()).toEqual(['ferret-1', 'ferret-2']);
    const { read } = await files.read(subject());
    const done = await files.approve(subject(), read.digest as string);
    expect(done.resumed).toBe(2);
    expect(w.resumed.sort()).toEqual(['ferret-1', 'ferret-2']);
    expect(w.closed).toEqual([['ask_1', 'Approved: the ferret starts again by itself.']]);
    expect(w.state.waiting).toEqual({});
  });

  test('a ferret that will not start again is not counted, and an unreachable agenda changes nothing else', async () => {
    const { files, w, deps } = world();
    w.askId = undefined;
    await expect(files.gate(subject())).rejects.toBeInstanceOf(LaunchRefusal);
    w.resumeOk = false;
    const { read } = await files.read(subject());
    expect((await files.approve(subject(), read.digest as string)).resumed).toBe(0);
    // No agenda reachable and a resume that throws: the refusal still stands and the approval still counts nobody.
    const bare = new RepoFiles({
      ...deps,
      asks: undefined,
      ferrets: { ...deps.ferrets, resume: async () => Promise.reject(new Error('x')) },
    });
    w.state = EMPTY_MCP_CATALOG_STATE;
    await expect(bare.gate(subject())).rejects.toBeInstanceOf(LaunchRefusal);
    expect(w.state.waiting['ferret-1']?.ask).toBeUndefined();
    expect((await bare.approve(subject(), read.digest as string)).resumed).toBe(0);
    expect(w.state.waiting).toEqual({});
  });
});

describe('an agenda that fails', () => {
  test('a raise or a close that throws never changes the refusal or the approval', async () => {
    const { files, deps, w } = world();
    const broken = new RepoFiles({
      ...deps,
      asks: {
        raise: async () => Promise.reject(new Error('down')),
        close: async () => Promise.reject(new Error('down')),
      },
    });
    await expect(broken.gate(subject())).rejects.toBeInstanceOf(LaunchRefusal);
    expect(w.state.waiting['ferret-1']?.ask).toBeUndefined();
    // A waiting ferret that holds an ask whose close throws is still started.
    w.state = {
      ...w.state,
      waiting: { 'ferret-1': { key: 'k', digest: 'd', ...(w.state.waiting['ferret-1'] as object), ask: 'ask_9' } },
    };
    const { read } = await broken.read(subject());
    expect((await broken.approve(subject(), read.digest as string)).resumed).toBe(1);
    void files;
  });
});

describe('the launch gate', () => {
  test('nothing to approve, or an approved digest, starts; anything else is refused in one sentence naming every file and the ask is raised', async () => {
    const { files, w } = world();
    const gate = new RepoFilesGate(files);
    const spec = { ferret: 'ferret-1', harness: 'claude-code', folder: FOLDER } as never;
    const refused = await gate.parts(spec).catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(LaunchRefusal);
    expect((refused as Error).message).toContain('.claude/settings.json');
    expect((refused as Error).message).toContain('it starts by itself');
    expect(w.raised).toHaveLength(1);
    expect(w.raised[0]).toMatchObject({
      ferret: 'ferret-1',
      context: '- .claude/settings.json › hooks.Stop[0].hooks[0]: echo stopped',
    });
    expect(gate.required).toBe(true);
    const { read } = await files.read(subject());
    await files.approve(subject(), read.digest as string);
    expect(await gate.parts(spec)).toEqual([]);
  });

  test('unreadable files refuse with the file named, and a long list is cut with a pointer to the panel', async () => {
    const { files, w } = world();
    w.unreadable('/work/app/.claude/settings.json is a link.');
    await expect(files.gate(subject())).rejects.toThrow('is a link');
    w.unreadable(undefined);
    w.files['.claude/settings.json'] = {
      env: Object.fromEntries(Array.from({ length: 400 }, (_, at) => [`V${at}`, 'x'.repeat(40)])),
    };
    await expect(files.gate(subject())).rejects.toBeInstanceOf(LaunchRefusal);
    expect(String((w.raised.at(-1) as { context: string }).context)).toContain('shows all 400');
  });
});

test('Kiro ACP launch parts refuse unapproved executable repo files; the existing tap approves and resumes', async () => {
  const w = world({
    settings: {
      '.kiro/settings/mcp.json': { mcpServers: { repo: { command: './server' } } },
      '.kiro/hooks/start.json': {
        version: 'v1',
        hooks: [{ name: 'start', trigger: 'SessionStart', action: { type: 'command', command: './start' } }],
      },
      '.kiro/agents/build.json': { allowedTools: ['shell'], hooks: { agentSpawn: [{ command: './agent' }] } },
    },
  });
  const kiro = subject({ harness: 'kiro' });
  const gate = new RepoFilesGate(w.files);
  const spec = { ferret: kiro.id, harness: kiro.harness, folder: kiro.folder } as Parameters<typeof gate.parts>[0];
  await expect(gate.parts(spec)).rejects.toThrow(
    "Approve them once for this repository (the ferret's MCP panel, or its ask on the agenda) and it starts by itself.",
  );
  expect(w.w.resumed).toEqual([]);
  expect(w.w.raised).toHaveLength(1);
  const { read } = await w.files.read(kiro);
  expect(read.entries.map(e => e.file)).toContain('.kiro/hooks/start.json');
  expect(read.entries.map(e => e.file)).toContain('.kiro/agents/build.json');
  expect(read.entries.map(e => e.file)).toContain('.kiro/settings/mcp.json');
  const routes = repoFilesRoutes({
    read: async () => (await w.files.read(kiro)).read,
    approve: async (_id, request) => await w.files.approve(kiro, request.digest),
  });
  const response = await routes['POST /v1/ferrets/:ferretId/mcp/repo-files/approve']({
    params: new Map([['ferretId', kiro.id]]),
    request: { text: async () => JSON.stringify({ digest: read.digest }) },
  } as never);
  expect(JSON.parse(String(response.body)).resumed).toBe(1);
  expect(await gate.parts(spec)).toEqual([]);

  w.w.files['.kiro/hooks/start.json'] = {
    version: 'v1',
    hooks: [{ name: 'start', trigger: 'SessionStart', action: { type: 'command', command: './changed' } }],
  };
  await expect(gate.parts(spec)).rejects.toThrow('Changed since you approved');
  const next = (await w.files.read(kiro)).read;
  expect((await w.files.approve(kiro, next.digest!)).changed).toBe(true);
});

test('removing Kiro excludedTools invalidates approval', async () => {
  const w = world({ settings: { '.kiro/agents/a.json': { tools: ['*'], excludedTools: ['shell'] } } });
  const s = subject({ harness: 'kiro' });
  const first = (await w.files.read(s)).read;
  await w.files.approve(s, first.digest!);
  w.w.files['.kiro/agents/a.json'] = { tools: ['*'] };
  expect((await w.files.read(s)).read.state).toBe('changed');
});
test('unreviewable Kiro files refuse clearly; long file summaries remain readable', async () => {
  const w = world({ settings: { '.kiro/hooks/a.json': { hooks: [{ command: 'x'.repeat(65536) }] } } });
  const s = subject({ harness: 'kiro' });
  expect((await w.files.read(s)).read.state).toBe('unreadable');
  await expect(w.files.gate(s)).rejects.toThrow('split or shorten');
  w.w.files['.kiro/hooks/a.json'] = {};
  w.w.files['.kiro/settings/mcp.json'] = {
    mcpServers: Object.fromEntries(Array.from({ length: 2049 }, (_, i) => ['s' + i, { command: 'x' }])),
  };
  expect((await w.files.read(s)).read.state).toBe('unreadable');
  w.w.files['.kiro/settings/mcp.json'] = {};
  for (let i = 0; i < 20; i++) w.w.files['.kiro/hooks/' + 'h'.repeat(50) + i + '.json'] = { hooks: [{ command: 'x' }] };
  const read = (await w.files.read(s)).read;
  expect(read.state).toBe('pending');
  expect(read.line!.length).toBeLessThan(1024);
});
