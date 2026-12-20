import { describe, expect, test } from 'bun:test';
import type { PluginClient } from '@ferretry/kernel/manifest';
import type { McpAdoptCandidate } from '@ferretry/plugin-mcp/contract';
import { runMcpImport, runMcpSignIn, runMcpStatus, runMcpTest } from '../../../cli/lib/mcp-setup.ts';

const ID = (letter: string): string => letter.repeat(64);

const candidate = (over: Partial<McpAdoptCandidate>): McpAdoptCandidate => ({
  id: ID('a'),
  name: 'acme',
  from: 'repo',
  file: '/work/app/.mcp.json',
  command: 'npx',
  args: ['acme'],
  env: [
    { name: 'ACME_TOKEN', key: true },
    { name: 'MODE', key: false, value: 'x' },
  ],
  everywhere: false,
  profiles: [],
  ...over,
});

const harness = (mcpServers: string[] = []) => ({
  harness: 'claude-code',
  installed: true,
  account: { state: 'signed-in' },
  mcpServers,
  skills: ['review'],
  secretKeys: [],
  missingCommands: [],
  problems: [],
});

const scan = (mcpServers: string[] = []) => ({
  machine: 'studio',
  format: 'present',
  tools: [],
  harnesses: [harness(mcpServers)],
  runtimes: [],
  updates: [],
  duplicates: [],
  notes: [],
  importing: { available: true },
});

const catalog = (harnesses: readonly string[]) => ({
  format: 'present',
  runtimes: harnesses.map(name => ({
    id: name,
    name,
    wrapper: name,
    harness: name,
    credential: { id: 'main', store: 'ferretry' },
    profile: 'default',
    stack: { harness: name, available: { available: true }, applied: [], skipped: [], conflicts: [], partial: [] },
    modelSet: { source: 'harness-default' },
    sameAs: [],
    launch: { available: true },
  })),
});

const adopted = (over: Record<string, unknown> = {}) => ({
  name: 'acme',
  layer: 'global',
  profiles: [],
  secrets: [],
  unchanged: false,
  held: [],
  ...over,
});

type Answer = unknown | Error | ((init: { body?: any; params?: any } | undefined) => unknown);

/** A daemon as routes and their answers; a list plays in order, its last repeating. */
function world(routes: Record<string, Answer>, answers: readonly string[] | undefined = []) {
  const calls: { route: string; body?: unknown; params?: unknown }[] = [];
  const reports: string[] = [];
  const warnings: string[] = [];
  const questions: string[] = [];
  const typed = [...(answers ?? [])];
  const counts = new Map<string, number>();
  const client = {
    call: async (route: string, init?: { body?: unknown; params?: unknown }) => {
      calls.push({ route, ...init });
      const held = routes[route];
      if (held === undefined) throw new Error(`no route ${route}`);
      const at = counts.get(route) ?? 0;
      counts.set(route, at + 1);
      const next = Array.isArray(held) ? held[Math.min(at, held.length - 1)] : held;
      const answer = typeof next === 'function' ? (next as (value: unknown) => unknown)(init) : next;
      if (answer instanceof Error) throw answer;
      return answer;
    },
  } as unknown as PluginClient;
  return {
    deps: {
      client,
      bin: 'fy',
      prompt:
        answers === undefined
          ? undefined
          : {
              ask: async (message: string) => {
                questions.push(message);
                return typed.shift() ?? '';
              },
            },
      out: { report: (text: string) => reports.push(text), warn: (text: string) => warnings.push(text) },
    },
    calls,
    text: () => reports.join('\n'),
    warned: () => warnings.join('\n'),
    questions,
  };
}

const LIST = 'GET /v1/mcp/servers/adopt';
const ADOPT = 'POST /v1/mcp/servers/adopt';
const SCAN = 'GET /v1/runtimes/setup/scan';
const RUNTIMES = 'GET /v1/runtimes';
const PROPOSE = 'POST /v1/runtimes/proposals';
const APPLY = 'POST /v1/runtimes/proposals/:proposalId/apply';

const list = (candidates: McpAdoptCandidate[], profiles: string[] = [], problems: string[] = []) => ({
  candidates,
  profiles,
  problems,
});

const refusal = (code: string, message: string): Error => Object.assign(new Error(message), { code });

const view = {
  id: 'fy_fprop_AAAAAAAAAAAAAAAAAAAAAA',
  revision: 'r1',
  change: { kind: 'setup.import' },
  summary: 'Import',
  consequences: [],
  expiresAt: '2026-11-16T00:10:00.000Z',
  state: 'pending',
  preview: { kind: 'apply', operations: [], documents: [], runtimes: [] },
};

describe('fy onboard mcp import', () => {
  test('shows each server in full, adds what was picked and says where the key still is', async () => {
    // Arrange
    const subject = world(
      {
        [LIST]: list([candidate({}), candidate({ id: ID('b'), name: 'left' })], [], ['x.toml: not read']),
        [RUNTIMES]: catalog(['claude-code']),
        [SCAN]: scan(),
        [ADOPT]: adopted({ secrets: ['MCPKEY_ACME_ACME_TOKEN'] }),
      },
      ['g', ''],
    );

    // Act
    const actual = await runMcpImport(subject.deps);

    // Assert
    expect(actual).toBe(0);
    expect(subject.text()).toContain('acme — /work/app/.mcp.json\n  runs: npx acme\n  with: ACME_TOKEN (a key)');
    expect(subject.text()).toContain('  with: MODE=x');
    expect(subject.text()).toContain('acme is added for every ferret.');
    expect(subject.text()).toContain('MCPKEY_ACME_ACME_TOKEN');
    expect(subject.text()).toContain('still in /work/app/.mcp.json: Ferretry did not change that file.');
    expect(subject.warned()).toContain('Not read: x.toml: not read');
    expect(subject.calls.filter(call => call.route === ADOPT).map(call => call.body)).toEqual([
      { id: ID('a'), layer: 'global' },
    ]);
    expect(subject.questions[0]).toBe('Add acme? g for every ferret, Enter to leave it:');
  });

  test('offers profiles when there are some, and adds only the ones typed that exist', async () => {
    const subject = world(
      {
        [LIST]: list([candidate({}), candidate({ id: ID('b'), name: 'two', args: ['two'] })], ['default', 'work']),
        [RUNTIMES]: catalog(['claude-code']),
        [SCAN]: scan(),
        [ADOPT]: adopted({ layer: 'personal', profiles: ['work'], unchanged: true }),
      },
      ['p', 'work, nope', 'p', 'nope'],
    );

    await runMcpImport(subject.deps);

    expect(subject.questions[0]).toContain('p for some profiles');
    expect(subject.calls.filter(call => call.route === ADOPT).map(call => call.body)).toEqual([
      { id: ID('a'), layer: 'personal', profiles: ['work'] },
    ]);
    expect(subject.text()).toContain('acme was there already.');
  });

  test('a taken name asks for another; a blank answer leaves it, as does any other refusal', async () => {
    const taken = refusal('mcp_name_taken', 'A server named “acme” is already added.');
    const renamed = world(
      {
        [LIST]: list([candidate({})]),
        [RUNTIMES]: catalog(['claude-code']),
        [SCAN]: scan(),
        [ADOPT]: [taken, adopted({ held: ['It waits.'] })],
      },
      ['g', 'acme-two'],
    );
    const dropped = world({ [LIST]: list([candidate({})]), [RUNTIMES]: catalog([]), [SCAN]: scan(), [ADOPT]: taken }, [
      'g',
      '',
    ]);
    const refused = world(
      {
        [LIST]: list([candidate({})]),
        [RUNTIMES]: catalog(['claude-code']),
        [SCAN]: scan(),
        [ADOPT]: refusal('mcp_adopt_changed', 'This changed since you looked.'),
      },
      ['g'],
    );

    const codes = [
      await runMcpImport(renamed.deps),
      await runMcpImport(dropped.deps),
      await runMcpImport(refused.deps),
    ];

    expect(codes).toEqual([0, 1, 1]);
    expect(renamed.calls.at(-1)?.body).toEqual({ id: ID('a'), layer: 'global', name: 'acme-two' });
    expect(renamed.text()).toContain('acme waits for you to confirm: It waits.');
    expect(dropped.text()).toContain('No runtime is set up here yet');
    expect(refused.warned()).toContain('acme: This changed since you looked.');
  });

  test('brings a tool’s own server in through the setup import, then places it', async () => {
    const added = candidate({ id: ID('c'), name: 'gh', from: 'added', env: [] });
    const subject = world(
      {
        [LIST]: [list([]), list([added])],
        [RUNTIMES]: catalog(['claude-code']),
        [SCAN]: scan(['gh', 'other', 'lost']),
        [PROPOSE]: view,
        [APPLY]: { outcome: 'executed', executor: 'setup', summary: 'Imported gh.' },
        [ADOPT]: adopted({ name: 'gh' }),
      },
      ['g', '', 'g'],
    );

    const actual = await runMcpImport(subject.deps);

    expect(subject.calls.find(call => call.route === PROPOSE)?.body).toEqual({
      change: {
        kind: 'setup.import',
        include: ['claude-code'],
        skip: [
          'claude-code:instructions',
          'claude-code:settings',
          'claude-code:env',
          'claude-code:model-set',
          'claude-code:skill:review',
          'claude-code:mcp:other',
        ],
      },
    });
    expect(subject.text()).toContain('Imported gh.');
    expect(subject.calls.find(call => call.route === ADOPT)?.body).toEqual({ id: ID('c'), layer: 'global' });
    expect(subject.warned()).toContain('lost: the import did not bring it in under this name.');
    expect(actual).toBe(1);
  });

  test('says every profile an imported server is in, under the tool’s name when two tools shared it', async () => {
    const added = candidate({ id: ID('d'), name: 'claude-gh', from: 'added', env: [], profiles: ['claude'] });
    const subject = world(
      {
        [LIST]: [list([], ['claude', 'work']), list([added], ['claude', 'work'])],
        [RUNTIMES]: catalog(['claude-code']),
        [SCAN]: scan(['gh']),
        [PROPOSE]: view,
        [APPLY]: { outcome: 'executed', executor: 'setup', summary: 'Imported.' },
        [ADOPT]: adopted({ name: 'claude-gh', layer: 'personal', profiles: ['work'], unchanged: true }),
      },
      ['p', 'work'],
    );

    const actual = await runMcpImport(subject.deps);

    expect(actual).toBe(0);
    expect(subject.text()).toContain('claude-gh is added for claude, work.');
  });

  test('an import that did not apply is said', async () => {
    const subject = world(
      {
        [LIST]: list([]),
        [RUNTIMES]: catalog(['claude-code']),
        [SCAN]: scan(['gh']),
        [PROPOSE]: view,
        [APPLY]: { outcome: 'login-changed', result: 'applied' },
      },
      ['g'],
    );

    await runMcpImport(subject.deps);

    expect(subject.warned()).toContain('gh: The change did not apply as a setup import.');
  });

  test('an import that is refused is said, and nothing is placed', async () => {
    const subject = world(
      {
        [LIST]: list([]),
        [RUNTIMES]: catalog(['claude-code']),
        [SCAN]: scan(['gh']),
        [PROPOSE]: new Error('nothing was changed'),
      },
      ['g'],
    );

    const actual = await runMcpImport(subject.deps);

    expect(actual).toBe(1);
    expect(subject.warned()).toContain('gh: nothing was changed');
    expect(subject.calls.some(call => call.route === ADOPT)).toBe(false);
  });

  test('a blocked server is shown with its reason and never asked about', async () => {
    const subject = world({
      [LIST]: list([candidate({ blocked: 'Trust it first.' })]),
      [RUNTIMES]: catalog(['claude-code']),
      [SCAN]: new Error('not allowed'),
    });

    const actual = await runMcpImport(subject.deps);

    expect(actual).toBe(0);
    expect(subject.questions).toEqual([]);
    expect(subject.text()).toContain('Cannot add it: Trust it first.');
    expect(subject.text()).toContain('Nothing was added.');
    expect(subject.warned()).toContain('Your tools’ own setups were not read: not allowed');
  });

  test('says when there is nothing to add, and needs a terminal', async () => {
    const none = world({ [LIST]: list([]), [RUNTIMES]: catalog(['claude-code']), [SCAN]: scan() });
    const done = world({
      [LIST]: list([candidate({ from: 'added', everywhere: true })]),
      [RUNTIMES]: catalog(['claude-code']),
      [SCAN]: scan(),
    });
    const noTerminal = world({}, undefined);
    Object.assign(noTerminal.deps, { prompt: undefined });

    const codes = [await runMcpImport(none.deps), await runMcpImport(done.deps), await runMcpImport(noTerminal.deps)];

    expect(codes).toEqual([0, 0, 1]);
    expect(none.text()).toBe('No MCP servers were found to add.');
    expect(done.text()).toBe('Nothing left to add. Added: acme.');
    expect(noTerminal.warned()).toContain('needs a terminal');
    expect(noTerminal.calls).toEqual([]);
  });
});

const connection = (component: string, state: string) => ({
  component,
  state,
  renewable: false,
  origin: { kind: 'global' },
  secrets: [],
});

describe('fy onboard mcp status', () => {
  test('lists what is added and which still needs a sign-in', async () => {
    const subject = world({
      [LIST]: list([candidate({ from: 'added', name: 'web' })]),
      [RUNTIMES]: catalog(['claude-code']),
      'GET /v1/mcp/auth': { connections: [connection('web', 'needs-sign-in'), connection('old', 'signed-in')] },
    });

    const actual = await runMcpStatus(subject.deps);

    expect(actual).toBe(0);
    expect(subject.text()).toBe('Added: web.\n  • web: sign in with `fy onboard mcp signin web`\n  ✓ old: signed in');
  });

  test('on a new machine says what is missing and the next step', async () => {
    const subject = world({ [LIST]: list([]), [RUNTIMES]: catalog([]), 'GET /v1/mcp/auth': { connections: [] } });

    await runMcpStatus(subject.deps);

    expect(subject.text()).toBe(
      'No runtime is set up here yet, so no ferret can use a server. Next: `fy daemon setup`.\n' +
        'No MCP servers are added yet.\nNext: `fy onboard mcp import`.',
    );
  });
});

const flow = {
  flowId: 'f1',
  component: 'web',
  authorizeUrl: 'https://auth.example.test/authorize',
  mode: 'paste',
  redirectUri: 'http://127.0.0.1:9/callback',
  issuer: 'https://auth.example.test',
  expiresAt: '2026-11-16T00:10:00.000Z',
};
const START = 'POST /v1/mcp/auth/:component';
const FINISH = 'POST /v1/mcp/auth/flows/:flowId';

describe('fy onboard mcp signin', () => {
  test.each([
    ['signed-in', 0, 'web: signed in.'],
    ['needs-sign-in', 1, 'web: not signed in.'],
  ])('opens the address, takes the one pasted back, and says %s', async (state, code, words) => {
    const subject = world({ [START]: flow, [FINISH]: { component: 'web', connection: connection('web', state) } }, [
      'http://127.0.0.1:9/callback?done',
    ]);

    const actual = await runMcpSignIn(subject.deps, 'web');

    expect(actual).toBe(code);
    expect(subject.text()).toContain('https://auth.example.test/authorize');
    expect(subject.text()).toContain(words);
  });

  test('stops on a blank paste, says a failure, and asks for a name and a terminal', async () => {
    const blank = world({ [START]: flow }, ['']);
    const failed = world({ [START]: new Error('no sign-in there') }, []);
    const unnamed = world({}, []);
    const noTerminal = world({}, undefined);
    Object.assign(noTerminal.deps, { prompt: undefined });

    const codes = [
      await runMcpSignIn(blank.deps, 'web'),
      await runMcpSignIn(failed.deps, 'web'),
      await runMcpSignIn(unnamed.deps, undefined),
      await runMcpSignIn(noTerminal.deps, 'web'),
    ];

    expect(codes).toEqual([1, 1, 2, 1]);
    expect(failed.warned()).toBe('web: no sign-in there');
    expect(unnamed.warned()).toContain('Name the server');
    expect(noTerminal.warned()).toContain('needs a terminal');
  });
});

const CHECK = 'POST /v1/mcp/check';
const result = (name: string, over: Record<string, unknown>) => ({
  id: `item:${name}`,
  name,
  transport: 'stdio',
  elapsedMs: 1,
  checkedAt: '2026-11-16T00:00:00Z',
  ...over,
});

describe('fy onboard mcp test', () => {
  test('tests every added server and says each in one sentence', async () => {
    const subject = world({
      [LIST]: list([candidate({ from: 'added', name: 'web' }), candidate({ from: 'added', name: 'bad' })]),
      [CHECK]: [result('web', { outcome: 'connected', toolCount: 2 }), new Error('no command')],
    });

    const actual = await runMcpTest(subject.deps, undefined);

    expect(actual).toBe(1);
    expect(subject.text()).toBe('web works: 2 tools.');
    expect(subject.warned()).toBe('bad does not work: no command');
    expect(subject.calls.filter(call => call.route === CHECK).map(call => call.body)).toEqual([
      { id: 'item:web' },
      { id: 'item:bad' },
    ]);
  });

  test('one named server that does not connect fails; with none added it says the next step', async () => {
    const one = world({ [CHECK]: result('web', { outcome: 'needs-sign-in' }) });
    const none = world({ [LIST]: list([]) });

    const codes = [await runMcpTest(one.deps, 'web'), await runMcpTest(none.deps, undefined)];

    expect(codes).toEqual([1, 0]);
    expect(one.text()).toBe('web needs a sign-in first.');
    expect(none.text()).toContain('Next: `fy onboard mcp import`.');
  });
});
