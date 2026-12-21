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
  env: [{ name: 'ACME_TOKEN' }, { name: 'MODE', value: 'debug' }],
  headers: [],
  everywhere: false,
  profiles: [],
  ...over,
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
const RUNTIMES = 'GET /v1/runtimes';

const list = (candidates: McpAdoptCandidate[], profiles: string[] = [], problems: string[] = []) => ({
  candidates,
  profiles,
  problems,
});

const refusal = (code: string, message: string): Error => Object.assign(new Error(message), { code });

describe('fy onboard mcp import', () => {
  test('shows each server in full, adds what was picked and says where the key still is', async () => {
    // Arrange
    const subject = world(
      {
        [LIST]: list([candidate({}), candidate({ id: ID('b'), name: 'left' })], [], ['x.toml: not read']),
        [RUNTIMES]: catalog(['claude-code']),
        [ADOPT]: adopted({ secrets: ['MCPKEY_ACME_ACME_TOKEN'] }),
      },
      ['g', ''],
    );

    // Act
    const actual = await runMcpImport(subject.deps);

    // Assert
    expect(actual).toBe(0);
    expect(subject.text()).toContain('acme — /work/app/.mcp.json\n  runs: npx acme\n  with: ACME_TOKEN (kept secret)');
    expect(subject.text()).toContain('  with: MODE=debug');
    expect(subject.text()).toContain('acme is added for every ferret.');
    expect(subject.text()).toContain('MCPKEY_ACME_ACME_TOKEN');
    expect(subject.text()).toContain('still in /work/app/.mcp.json: Ferretry did not change that file.');
    expect(subject.warned()).toContain('Not read: x.toml: not read');
    expect(subject.calls.filter(call => call.route === ADOPT).map(call => call.body)).toEqual([
      { id: ID('a'), layer: 'global' },
    ]);
    expect(subject.questions[0]).toBe('Add acme? g for every ferret, Enter to leave it:');
  });

  test('a tool’s own server is added into the picked profile alone, by one request', async () => {
    const hosted = candidate({ id: ID('c'), name: 'gh', from: 'host', file: '~/.claude.json', env: [] });
    const subject = world(
      {
        [LIST]: list([hosted], ['claude', 'work']),
        [RUNTIMES]: catalog(['claude-code']),
        [ADOPT]: adopted({ name: 'gh', layer: 'personal', profiles: ['work'] }),
      },
      ['p', 'work'],
    );

    const actual = await runMcpImport(subject.deps);

    expect(actual).toBe(0);
    expect(subject.calls.map(call => call.route)).toEqual([LIST, RUNTIMES, ADOPT]);
    expect(subject.calls.at(-1)?.body).toEqual({ id: ID('c'), layer: 'personal', profiles: ['work'] });
    expect(subject.text()).toContain('gh is added for work.');
    expect(subject.text()).not.toContain('claude,');
  });

  test('a server changed since it was shown is shown and asked about again', async () => {
    const changed = refusal('mcp_adopt_changed', 'This changed since you looked.');
    const now = candidate({ id: ID('e'), args: ['acme', '--new'] });
    const answered = world(
      {
        [LIST]: [list([candidate({})]), list([now])],
        [RUNTIMES]: catalog(['claude-code']),
        [ADOPT]: [changed, adopted()],
      },
      ['g', 'g'],
    );
    const gone = world({ [LIST]: [list([candidate({})]), list([])], [RUNTIMES]: catalog([]), [ADOPT]: changed }, ['g']);
    const blocked = world(
      {
        [LIST]: [list([candidate({})]), list([candidate({ blocked: 'Now it has a key.' })])],
        [RUNTIMES]: catalog([]),
        [ADOPT]: changed,
      },
      ['g'],
    );

    const codes = [await runMcpImport(answered.deps), await runMcpImport(gone.deps), await runMcpImport(blocked.deps)];

    expect(codes).toEqual([0, 1, 1]);
    expect(answered.text()).toContain('runs: npx acme --new');
    expect(answered.questions).toHaveLength(2);
    expect(answered.calls.at(-1)?.body).toEqual({ id: ID('e'), layer: 'global' });
    expect(blocked.text()).toContain('Cannot add it: Now it has a key.');
  });

  test('offers profiles when there are some, and adds only the ones typed that exist', async () => {
    const subject = world(
      {
        [LIST]: list([candidate({}), candidate({ id: ID('b'), name: 'two', args: ['two'] })], ['default', 'work']),
        [RUNTIMES]: catalog(['claude-code']),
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
        [ADOPT]: [taken, adopted({ held: ['It waits.'] })],
      },
      ['g', 'acme-two'],
    );
    const dropped = world({ [LIST]: list([candidate({})]), [RUNTIMES]: catalog([]), [ADOPT]: taken }, ['g', '']);
    const refused = world(
      {
        [LIST]: list([candidate({})]),
        [RUNTIMES]: catalog(['claude-code']),
        [ADOPT]: refusal('mcp_adopt_blocked', 'It was not allowed.'),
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
    expect(refused.warned()).toContain('acme: It was not allowed.');
  });

  test('a blocked server is shown with its reason and never asked about', async () => {
    const subject = world({
      [LIST]: list([candidate({ blocked: 'Trust it first.' })]),
      [RUNTIMES]: catalog(['claude-code']),
    });

    const actual = await runMcpImport(subject.deps);

    expect(actual).toBe(0);
    expect(subject.questions).toEqual([]);
    expect(subject.text()).toContain('Cannot add it: Trust it first.');
    expect(subject.text()).toContain('Nothing was added.');
  });

  test('says when there is nothing to add, and needs a terminal', async () => {
    const none = world({ [LIST]: list([]), [RUNTIMES]: catalog(['claude-code']) });
    const done = world({
      [LIST]: list([candidate({ from: 'added', everywhere: true })]),
      [RUNTIMES]: catalog(['claude-code']),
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
  const added = (letter: string, name: string, over: Partial<McpAdoptCandidate> = {}) =>
    candidate({ id: ID(letter), name, from: 'added', ...over });

  test('shows each added server, starts it only after a yes, bound to what was shown', async () => {
    const subject = world(
      {
        [LIST]: list([added('a', 'web'), added('b', 'bad'), added('c', 'skipped')]),
        [CHECK]: [result('web', { outcome: 'connected', toolCount: 2 }), new Error('no command')],
      },
      ['y', 'Y', ''],
    );

    const actual = await runMcpTest(subject.deps, undefined);

    expect(actual).toBe(1);
    expect(subject.text()).toContain('web — added here\n  runs: npx acme');
    expect(subject.text()).toContain('web works: 2 tools.');
    expect(subject.warned()).toBe('bad does not work: no command');
    expect(subject.questions[0]).toBe('Test web? It runs or calls what is shown. y to test, Enter to skip:');
    expect(subject.calls.filter(call => call.route === CHECK).map(call => call.body)).toEqual([
      { id: `item:${ID('a')}` },
      { id: `item:${ID('b')}` },
    ]);
  });

  test('one changed since it was shown is shown again and needs a new yes', async () => {
    const changed = refusal('mcp_adopt_changed', 'This changed since you looked.');
    const yes = world(
      {
        [LIST]: [list([added('a', 'web')]), list([added('b', 'web', { args: ['other'] })])],
        [CHECK]: [changed, result('web', { outcome: 'connected', toolCount: 1 })],
      },
      ['y', 'y'],
    );
    const gone = world({ [LIST]: [list([added('a', 'web')]), list([])], [CHECK]: changed }, ['y']);

    const codes = [await runMcpTest(yes.deps, 'web'), await runMcpTest(gone.deps, 'web')];

    expect(codes).toEqual([0, 1]);
    expect(yes.text()).toContain('runs: npx other');
    expect(yes.calls.at(-1)?.body).toEqual({ id: `item:${ID('b')}` });
  });

  test('a server that does not connect fails; an unknown name and none added are said', async () => {
    const one = world({ [LIST]: list([added('a', 'web')]), [CHECK]: result('web', { outcome: 'needs-sign-in' }) }, [
      'y',
    ]);
    const unknown = world({ [LIST]: list([added('a', 'web')]) });
    const none = world({ [LIST]: list([]) });

    const codes = [
      await runMcpTest(one.deps, 'web'),
      await runMcpTest(unknown.deps, 'other'),
      await runMcpTest(none.deps, undefined),
    ];

    expect(codes).toEqual([1, 1, 0]);
    expect(one.text()).toContain('web needs a sign-in first.');
    expect(unknown.text()).toBe('No added server is named other.');
    expect(none.text()).toContain('Next: `fy onboard mcp import`.');
  });

  test('with nobody to ask, nothing is started', async () => {
    const subject = world({}, undefined);
    Object.assign(subject.deps, { prompt: undefined });

    const actual = await runMcpTest(subject.deps, undefined);

    expect(actual).toBe(1);
    expect(subject.warned()).toContain('needs a terminal');
    expect(subject.calls).toEqual([]);
  });
});
