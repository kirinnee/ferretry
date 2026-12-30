import { describe, expect, it } from 'bun:test';
import type {
  KitHarvestInput,
  KitHostDocumentRead,
  KitHostLogin,
  KitHostScanInput,
} from '@ferretry/plugin-runtimes/contract';
import { claudeImportKit } from '../../daemon/lib/runtimes-kit/import.ts';

const world = (configuredHome?: string, counts: Readonly<Record<string, number | undefined>> = {}) => {
  const reads: string[][] = [];
  const skills: string[][] = [];
  const projects: KitHostDocumentRead[] = [];
  let beside = 0;
  const input: KitHostScanInput = {
    userHome: '/fixture/home',
    configuredHome,
    read: async (home, path) => {
      reads.push([home, path]);
      return { kind: 'absent', source: path };
    },
    readUserMcp: async () => {
      beside += 1;
      return { kind: 'absent', source: '/fixture/home/.claude.json' };
    },
    skills: async (home, directory) => {
      skills.push([home, directory]);
      return {
        found: [{ item: 'review', source: `${directory}/review`, digest: 'fixture' }],
        problems: ['skill problem'],
      };
    },
    countMarkdown: async (_home, directory) => (Object.hasOwn(counts, directory) ? counts[directory] : 0),
    login: async () => ({ state: 'unknown', reason: 'fixture status' }),
    projectInstructions: async mcp => {
      projects.push(mcp);
      return [{ path: '/fixture/project', file: 'CLAUDE.md', verified: false }];
    },
  };
  return { input, reads, skills, projects, beside: () => beside };
};

describe('Claude host scan kit', () => {
  it('keeps Claude own default paths, beside-home MCP document and safe scan facts', async () => {
    const w = world();
    const scan = await claudeImportKit.scanHost!(w.input);
    expect(w.reads).toEqual([
      ['/fixture/home/.claude', '/fixture/home/.claude/CLAUDE.md'],
      ['/fixture/home/.claude', '/fixture/home/.claude/settings.json'],
    ]);
    expect(w.skills).toEqual([['/fixture/home/.claude', '/fixture/home/.claude/skills']]);
    expect(w.beside()).toBe(1);
    expect(w.projects).toEqual([scan.mcp!]);
    expect(scan.login).toEqual({ state: 'unknown', reason: 'fixture status' });
    expect(scan.projectInstructions).toEqual([{ path: '/fixture/project', file: 'CLAUDE.md', verified: false }]);
    expect(scan.problems).toEqual(['skill problem']);
    expect(scan.skills[0]?.item).toBe('review');
  });

  it('names and counts the commands and helper agents it leaves, says nothing of an empty folder, and gives no number it does not know', async () => {
    const none = world();
    expect((await claudeImportKit.scanHost!(none.input)).leftBehind).toEqual([]);
    const some = world(undefined, {
      '/fixture/home/.claude/commands': 3,
      '/fixture/home/.claude/agents': undefined,
    });
    expect((await claudeImportKit.scanHost!(some.input)).leftBehind).toEqual([
      { what: 'Your own commands (3)', why: 'Ferrets do not use them. They stay in Claude Code’s “commands” folder.' },
      {
        what: 'Helper agents',
        why: 'Ferretry could not count them. Any there are stay in Claude Code’s “agents” folder, and ferrets do not use them.',
      },
    ]);
  });

  it('uses an absolute configured home and its own MCP document after trimming', async () => {
    const w = world(' /fixture/custom ');
    const scan = await claudeImportKit.scanHost!(w.input);
    expect(w.reads).toEqual([
      ['/fixture/custom', '/fixture/custom/CLAUDE.md'],
      ['/fixture/custom', '/fixture/custom/settings.json'],
      ['/fixture/custom', '/fixture/custom/.claude.json'],
    ]);
    expect(w.beside()).toBe(0);
    expect(scan.problems).toEqual(['skill problem']);
  });

  it('keeps the exact relative-home warning and reads the default home instead', async () => {
    const w = world(' relative/home ');
    const scan = await claudeImportKit.scanHost!(w.input);
    expect(w.reads[0]).toEqual(['/fixture/home/.claude', '/fixture/home/.claude/CLAUDE.md']);
    expect(scan.problems).toEqual([
      'CLAUDE_CONFIG_DIR is the relative path "relative/home", so /fixture/home/.claude was read instead.',
      'skill problem',
    ]);
  });
});

describe('Claude host harvest kit', () => {
  const harvestWorld = (skippedEnv = false, skippedModelSet = false) => {
    const env = { ANTHROPIC_MODEL: 'claude-fixture' };
    const rest: Record<string, unknown> = {
      theme: 'dark',
      env,
      hooks: { Stop: [{ hooks: [{ command: 'never executed' }] }] },
    };
    const calls: unknown[][] = [];
    const imported = {
      env: { ANTHROPIC_MODEL: 'claude-fixture' },
      secretKeys: [],
      dropped: [],
      gated: [],
      plain: [],
      minted: [],
    };
    const input: KitHarvestInput = {
      rest,
      source: '/fixture/settings.json',
      mcpSource: '/fixture/.claude.json',
      parsedEnv: env,
      skippedEnv,
      skippedModelSet,
      providers: [],
      permissionMode: 'skip',
      countHooks: block => {
        calls.push(['hooks', block]);
        return 1;
      },
      importEnvironment: (...args) => {
        calls.push(['env', ...args]);
        return imported;
      },
    };
    return { input, env, rest, calls, imported };
  };

  it('counts and drops hooks, delegates environment handling, and keeps the raw model source', () => {
    const w = harvestWorld();
    const hooks = w.rest.hooks;
    const result = claudeImportKit.harvest!(w.input);
    expect(w.rest).toEqual({ theme: 'dark' });
    expect(w.calls).toEqual([
      ['hooks', hooks],
      ['env', w.env, 'env.', 'settings.json'],
    ]);
    expect(result.hooks).toEqual({ source: '/fixture/settings.json', count: 1 });
    expect(result.envImport).toBe(w.imported);
    expect(result.modelEnvironment).toBe(w.env);
    expect(result.mcpSource).toBe('/fixture/.claude.json');
  });

  it('does not count empty hooks and still harvests the environment', () => {
    const w = harvestWorld();
    w.rest.hooks = {};
    const result = claudeImportKit.harvest!(w.input);
    expect(result.hooks).toBeUndefined();
    expect(w.calls).toEqual([['env', w.env, 'env.', 'settings.json']]);
    expect(w.rest).toEqual({ theme: 'dark' });
  });

  for (const skip of ['env', 'model-set'] as const) {
    it(`keeps the ${skip} choice out of the model source and drops host env from settings`, () => {
      const w = harvestWorld(skip === 'env', skip === 'model-set');
      const result = claudeImportKit.harvest!({ ...w.input, mcpSource: undefined });
      expect(w.rest).toEqual({ theme: 'dark' });
      expect(result.modelEnvironment).toBeUndefined();
      expect(result.mcpSource).toBe('.claude.json');
      expect(w.calls.filter(call => call[0] === 'env')).toHaveLength(skip === 'env' ? 0 : 1);
      if (skip === 'env') expect(result.envImport).toBeUndefined();
    });
  }
});

describe('Claude host login notes', () => {
  const notes: readonly [KitHostLogin, string][] = [
    [
      { state: 'signed-in', email: 'fixture@example.invalid' },
      'Login · your login. Ferretry and your own `claude` share this login: signing out in one signs out both.',
    ],
    [{ state: 'refresh-due' }, 'Login · your login · Refresh due. Ferretry renews it the first time you launch.'],
    [
      { state: 'not-signed-in' },
      "Claude Code isn't signed in on this machine. Your setup was still imported; sign in later and every runtime on this login can launch.",
    ],
    [
      { state: 'unknown' },
      'Claude Code sign-in is unknown (Logins has no host discovery fact). Your login stays shared in place.',
    ],
    [
      { state: 'unreadable', reason: 'fixture read refused' },
      "Ferretry couldn't read your Claude Code login (fixture read refused). It is still shared in place; check it on the Sign-ins tab.",
    ],
    [
      { state: 'not-shareable' },
      "Your Claude Code login can't be shared in place (it is not kept in a file), so this login needs its own sign-in.",
    ],
  ];

  for (const [login, note] of notes) {
    it(`keeps the ${login.state} message`, () => {
      expect(claudeImportKit.loginNote!(login)).toBe(note);
    });
  }
});

describe('what Claude’s settings hold that an import leaves', () => {
  const left = (rest: Record<string, unknown>, permissionMode: 'auto' | 'skip' = 'skip') =>
    claudeImportKit.harvest!({
      rest,
      permissionMode,
      providers: [],
      source: '/fixture/settings.json',
      skippedEnv: true,
      skippedModelSet: true,
      countHooks: () => 0,
      importEnvironment: () => {
        throw new Error('the environment was skipped');
      },
    }).leftBehind;

  it('names the settings that run a command or load code, never what they hold', () => {
    expect(
      left({ statusLine: { type: 'command', command: 'private words' }, enabledPlugins: {}, model: 'opus' }),
    ).toEqual([
      {
        what: 'Settings that run a command (statusLine, enabledPlugins)',
        why: 'Ferretry never copies a setting like that by itself.',
      },
    ]);
  });

  it('names a command inside an object setting by its path', () => {
    expect(left({ sandbox: { enabled: true, ripgrep: { command: 'x' } } })?.map(({ what }) => what)).toEqual([
      'Settings that run a command (sandbox.ripgrep)',
    ]);
    expect(left({ sandbox: { enabled: true } })).toEqual([]);
    expect(left({ sandbox: 'on' })).toEqual([]);
  });

  it('compares with the mode this machine runs ferrets in now', () => {
    expect(left({ permissions: { defaultMode: 'auto' } }, 'skip')?.map(({ what }) => what)).toEqual([
      'Your permission mode (auto)',
    ]);
    expect(left({ permissions: { defaultMode: 'auto' } }, 'auto')).toEqual([]);
    expect(left({ permissions: { defaultMode: 'plan' } }, 'auto')?.[0]?.why).toContain('“Ask me before risky actions”');
  });

  it('says that a permission mode set here does not count, and where the one that does is', () => {
    const said = left({ permissions: { defaultMode: 'plan' } });
    expect(said?.map(({ what }) => what)).toEqual(['Your permission mode (plan)']);
    expect(said?.[0]?.why).toContain('“Let ferrets act without asking”');
    expect(said?.[0]?.why).toContain('Settings, Agents');
    expect(left({ permissions: { defaultMode: 'bypassPermissions' } })).toEqual([]);
    expect(left({ permissions: { allow: ['Bash'] } })).toEqual([]);
    expect(left({ permissions: { defaultMode: 'my-private-words' } })).toEqual([]);
  });
});

describe('Claude project folders and MCP document', () => {
  const text = (body: string): KitHostDocumentRead => ({
    kind: 'text',
    text: body,
    bytes: body.length,
    source: '/fixture/home/.claude.json',
  });

  it('names its MCP document: mcpServers in .claude.json', () => {
    expect(claudeImportKit.mcpImport).toEqual({
      document: 'mcp',
      format: 'json',
      file: '.claude.json',
      table: 'mcpServers',
      knownKeys: ['type', 'command', 'args', 'env', 'url'],
      skipDisabled: false,
    });
  });

  it("lists the absolute project keys in the host's order and nothing under them", () => {
    const document = {
      projects: { '/work/a': { secret: 'never read' }, 'relative/b': {}, '/work/c': {}, '/bad\u0007name': {} },
    };
    expect(claudeImportKit.projectFolders!(text(JSON.stringify(document)))).toEqual(['/work/a', '/work/c']);
  });

  it('stops at 200 folders', () => {
    const projects = Object.fromEntries(Array.from({ length: 250 }, (_, index) => [`/p/${index}`, {}]));
    expect(claudeImportKit.projectFolders!(text(JSON.stringify({ projects })))).toHaveLength(200);
  });

  it('lists nothing for a document that is absent, empty, unreadable, not an object, or has no projects table', () => {
    expect(claudeImportKit.projectFolders!(undefined)).toEqual([]);
    expect(claudeImportKit.projectFolders!({ kind: 'absent', source: '/x' })).toEqual([]);
    expect(claudeImportKit.projectFolders!(text('  '))).toEqual([]);
    expect(claudeImportKit.projectFolders!(text('{ not json'))).toEqual([]);
    expect(claudeImportKit.projectFolders!(text('[1]'))).toEqual([]);
    expect(claudeImportKit.projectFolders!(text(JSON.stringify({ projects: ['/a'] })))).toEqual([]);
  });
});

describe('what a harvest says of where Claude Code runs', () => {
  const PROVIDERS = [
    {
      id: 'amazon-bedrock',
      label: 'Amazon Bedrock (AWS profile)',
      detect: { hosts: [], variables: ['CLAUDE_CODE_USE_BEDROCK'], keyPrefixes: [] },
    },
  ];
  const over = (skippedEnv: boolean) =>
    claudeImportKit.harvest!({
      rest: {},
      permissionMode: 'skip',
      source: '/fixture/settings.json',
      parsedEnv: { CLAUDE_CODE_USE_BEDROCK: '1' },
      providers: PROVIDERS,
      skippedEnv,
      skippedModelSet: true,
      countHooks: () => 0,
      importEnvironment: () => ({ env: {}, secretKeys: [], dropped: [], gated: [], plain: [], minted: [] }),
    }).runsOn;

  it('names it, unless the person leaves the variables out', () => {
    expect(over(false)).toEqual({ preset: 'amazon-bedrock', name: 'Amazon Bedrock' });
    expect(over(true)).toBeUndefined();
  });
});
