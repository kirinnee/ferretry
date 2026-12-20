import { afterEach, describe, expect, it } from 'bun:test';
import { ensureDom, interact, type Mounted, mount } from '@ferretry/app/testing';
import type { PanelProps, PluginClient } from '@ferretry/kernel/manifest';
import { createMcpPanel } from '../../../app/features/mcp/mcp-panel.tsx';
import { McpPage } from '../../../app/features/mcp/mcp-page.tsx';
import { stepHarness } from '../../../contract/testing/index.ts';

ensureDom();

let view: Mounted | undefined;
afterEach(async () => {
  await view?.unmount();
  view = undefined;
});

const ID = (letter: string): string => letter.repeat(64);

const server = (over: Record<string, unknown> = {}) => ({
  id: ID('a'),
  name: 'acme',
  from: 'repo',
  file: '/work/app/.mcp.json',
  command: 'npx',
  args: ['acme', '--verbose'],
  env: [{ name: 'ACME_TOKEN', key: true }],
  everywhere: false,
  profiles: [],
  ...over,
});
const list = (candidates: unknown[], profiles: string[] = [], problems: string[] = []) => ({
  candidates,
  profiles,
  problems,
});
const added = (name: string, over: Record<string, unknown> = {}) =>
  server({ id: ID('f'), name, from: 'added', env: [], everywhere: true, file: undefined, ...over });

const runtimes = (...harnesses: string[]) => ({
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

const toolScan = (...mcpServers: string[]) => ({
  machine: 'studio',
  format: 'present',
  tools: [],
  harnesses: [
    {
      harness: 'claude-code',
      installed: true,
      account: { state: 'signed-in' },
      mcpServers,
      skills: [],
      secretKeys: [],
      missingCommands: [],
      problems: [],
    },
  ],
  runtimes: [],
  updates: [],
  duplicates: [],
  notes: [],
  importing: { available: true },
});

const proposal = {
  id: 'fy_fprop_AAAAAAAAAAAAAAAAAAAAAA',
  revision: 'r1',
  change: { kind: 'setup.import' },
  summary: 'Import',
  consequences: [],
  expiresAt: '2026-11-16T00:10:00.000Z',
  state: 'pending',
  preview: { kind: 'apply', operations: [], documents: [], runtimes: [] },
};

const connection = (component: string, state: string) => ({
  component,
  state,
  renewable: false,
  origin: { kind: 'global' },
  secrets: [],
});

const done = (over: Record<string, unknown> = {}) => ({
  name: 'acme',
  layer: 'global',
  profiles: [],
  secrets: [],
  unchanged: false,
  held: [],
  ...over,
});

const LIST = 'GET /v1/mcp/servers/adopt';
const ADOPT = 'POST /v1/mcp/servers/adopt';
const SCAN = 'GET /v1/runtimes/setup/scan';
const RUNTIMES = 'GET /v1/runtimes';
const AUTH = 'GET /v1/mcp/auth';
const CHECK = 'POST /v1/mcp/check';

/** A daemon as routes and their answers; a list plays in order, its last repeating. */
function world(routes: Record<string, unknown>) {
  const calls: { route: string; body?: unknown }[] = [];
  const counts = new Map<string, number>();
  const call = async (route: string, init?: { body?: unknown }): Promise<unknown> => {
    calls.push({ route, ...init });
    const held = routes[route];
    if (held === undefined) throw new Error(`no route ${route}`);
    const at = counts.get(route) ?? 0;
    counts.set(route, at + 1);
    const answer = Array.isArray(held) ? held[Math.min(at, held.length - 1)] : held;
    if (answer instanceof Error) throw answer;
    return answer;
  };
  return { calls, call, bodies: (route: string) => calls.filter(entry => entry.route === route).map(e => e.body) };
}

const open = async (routes: Record<string, unknown>) => {
  const daemon = world(routes);
  const harness = stepHarness();
  view = await mount(<McpPage step={harness.host} call={daemon.call} />);
  return { daemon, harness };
};

const find = <Found extends Element = HTMLElement>(selector: string): Found => {
  const found = view?.container.querySelector<Found>(selector);
  if (found === null || found === undefined) throw new Error(`nothing matches ${selector}`);
  return found;
};
const click = (selector: string): Promise<void> => interact(() => find(selector).click());
const text = (): string => view?.container.textContent ?? '';
const outcome = (): string | null => find('[data-testid="mcp-step"]').getAttribute('data-outcome');

/** React keeps its own copy of an input's value, so it is set through the element's native setter. */
const type = (selector: string, value: string): Promise<void> =>
  interact(() => {
    const input = find<HTMLInputElement>(selector);
    const set = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), 'value')?.set;
    set?.call(input, value);
    input.dispatchEvent(new window.Event('input', { bubbles: true }));
  });

const act = (harness: ReturnType<typeof stepHarness>) => {
  for (let at = harness.calls.length - 1; at >= 0; at -= 1) {
    const call = harness.calls[at];
    if (call?.kind === 'act') return call.spec;
  }
  return undefined;
};
const press = async (harness: ReturnType<typeof stepHarness>): Promise<void> => {
  const spec = act(harness);
  if (spec === null || spec === undefined) throw new Error('the footer has no act');
  await interact(() => spec.onClick());
};

describe('Your MCP servers: picking', () => {
  it('skips itself when nothing is declared and nothing is added', async () => {
    const { harness } = await open({ [LIST]: list([]), [RUNTIMES]: runtimes('claude-code'), [SCAN]: toolScan() });

    expect(harness.skippedWhy).toBe('not-needed');
    expect(text()).toContain('Looking for MCP servers');
  });

  it('nothing is ticked; ticking a row shows the whole command and keys by name, and offers the add', async () => {
    const { harness } = await open({
      [LIST]: list([server(), server({ id: ID('b'), name: 'untrusted', blocked: 'Trust it first.' })], [], ['bad']),
      [RUNTIMES]: runtimes('claude-code'),
      [SCAN]: toolScan(),
    });

    expect(outcome()).toBe('pick');
    expect(text()).toContain('Trust it first.');
    expect(text()).toContain('Not read: bad');
    expect(text()).not.toContain('npx acme');
    expect(act(harness)).toBeNull();

    await click(`input[value="${ID('a')}"]`);

    expect(text()).toContain('npx acme --verbose');
    expect(text()).toContain('ACME_TOKEN (a key)');
    expect(text()).toContain('Every ferret gets it.');
    expect(act(harness)?.label).toBe('Add 1 server');
    expect(act(harness)?.quiet?.label).toBe('Skip');
    await interact(() => act(harness)?.quiet?.onClick());
    expect(harness.calls.at(-1)).toMatchObject({ kind: 'next' });
  });

  it('adds for every ferret, says where the key still is, and moves to the check', async () => {
    const { daemon, harness } = await open({
      [LIST]: [list([server()]), list([added('acme')])],
      [RUNTIMES]: runtimes('claude-code'),
      [SCAN]: new Error('not allowed'),
      [ADOPT]: done(),
      [AUTH]: { connections: [] },
    });

    await click(`input[value="${ID('a')}"]`);
    await press(harness);

    expect(daemon.bodies(ADOPT)).toEqual([{ id: ID('a'), layer: 'global' }]);
    expect(outcome()).toBe('check');
    expect(text()).toContain('acme is added for every ferret. Its key is also still in /work/app/.mcp.json.');
  });

  it('adds for picked profiles, and asks for one before it lets the person add', async () => {
    const { daemon, harness } = await open({
      [LIST]: [list([server()], ['default', 'work']), list([added('acme')])],
      [RUNTIMES]: runtimes('claude-code'),
      [SCAN]: toolScan(),
      [ADOPT]: done({ layer: 'personal', profiles: ['work'] }),
      [AUTH]: { connections: [] },
    });
    await click(`input[value="${ID('a')}"]`);
    await click('[role="radio"][aria-checked="false"]');

    expect(act(harness)).toMatchObject({ label: 'Pick a profile', disabled: true });

    const box = (name: string) =>
      [...(view?.container.querySelectorAll<HTMLLabelElement>('.fy-mcp-profile') ?? [])]
        .find(label => label.textContent === name)
        ?.querySelector('input');
    await interact(() => box('default')?.click());
    await interact(() => box('work')?.click());
    await interact(() => box('default')?.click());
    await press(harness);

    expect(daemon.bodies(ADOPT)).toEqual([{ id: ID('a'), layer: 'personal', profiles: ['work'] }]);
    expect(text()).toContain('acme is added for work.');
  });

  it('keeps a refused server ticked with its sentence, and retries it under another name', async () => {
    const taken = Object.assign(new Error('A server named “acme” is already added.'), { code: 'mcp_name_taken' });
    const { daemon, harness } = await open({
      [LIST]: list([server()]),
      [RUNTIMES]: runtimes(),
      [SCAN]: toolScan(),
      [ADOPT]: [taken, done({ name: 'acme-two', held: ['It waits.'] })],
      [AUTH]: { connections: [] },
    });
    await click(`input[value="${ID('a')}"]`);
    await press(harness);

    expect(outcome()).toBe('pick');
    expect(text()).toContain('acme: A server named “acme” is already added.');
    expect(text()).toContain('No runtime is set up here yet');

    await type('input[aria-label="Another name for acme"]', 'acme-two');
    await press(harness);

    expect(daemon.bodies(ADOPT).at(-1)).toEqual({ id: ID('a'), layer: 'global', name: 'acme-two' });
    expect(text()).toContain('acme-two waits for you to confirm: It waits.');
  });

  it('brings a tool’s own server in through the setup import first', async () => {
    const { daemon, harness } = await open({
      [LIST]: [list([]), list([added('gh', { everywhere: false, profiles: ['claude'] })]), list([added('gh')])],
      [RUNTIMES]: runtimes('claude-code'),
      [SCAN]: toolScan('gh', 'other'),
      'POST /v1/runtimes/proposals': proposal,
      'POST /v1/runtimes/proposals/:proposalId/apply': { outcome: 'executed', executor: 'setup', summary: 'Done.' },
      [ADOPT]: done({ name: 'gh' }),
      [AUTH]: { connections: [] },
    });
    await click('input[value="claude-code:gh"]');
    await press(harness);

    expect(daemon.bodies('POST /v1/runtimes/proposals')[0]).toMatchObject({
      change: { include: ['claude-code'], skip: expect.arrayContaining(['claude-code:mcp:other']) },
    });
    expect(daemon.bodies(ADOPT)).toEqual([{ id: ID('f'), layer: 'global' }]);
  });

  it('still says a refusal when the server’s row has left the list', async () => {
    const { harness } = await open({
      [LIST]: [list([]), list([added('gh', { everywhere: false })])],
      [RUNTIMES]: runtimes('claude-code'),
      [SCAN]: toolScan('gh'),
      'POST /v1/runtimes/proposals': proposal,
      'POST /v1/runtimes/proposals/:proposalId/apply': { outcome: 'executed', executor: 'setup', summary: 'Done.' },
      [ADOPT]: new Error('it waits for a passkey'),
      [AUTH]: { connections: [] },
    });
    await click('input[value="claude-code:gh"]');
    await press(harness);

    expect(outcome()).toBe('check');
    expect(find('[role="alert"]').textContent).toBe('gh: it waits for a passkey');
  });

  it.each([
    [{ outcome: 'login-changed', result: 'applied' }, 'gh: The change did not apply as a setup import.'],
    [
      { outcome: 'executed', executor: 'setup', summary: 'Done.' },
      'gh: the import did not bring it in under this name.',
    ],
  ])('says why a tool’s server is not in after %o', async (applied, words) => {
    const { harness } = await open({
      [LIST]: list([]),
      [RUNTIMES]: runtimes('claude-code'),
      [SCAN]: toolScan('gh'),
      'POST /v1/runtimes/proposals': proposal,
      'POST /v1/runtimes/proposals/:proposalId/apply': applied,
    });
    await click('input[value="claude-code:gh"]');
    await press(harness);

    expect(text()).toContain(words);
  });

  it('says a failed read and tries again, and says a failed add', async () => {
    const { harness } = await open({
      [LIST]: [new Error(''), list([server()]), new Error('gone')],
      [RUNTIMES]: runtimes('claude-code'),
      [SCAN]: toolScan(),
      [ADOPT]: done(),
    });
    expect(outcome()).toBe('failed');
    expect(text()).toContain('This machine did not answer.');

    await click('[data-mcp-retry]');
    await click(`input[value="${ID('a')}"]`);
    await press(harness);

    expect(outcome()).toBe('failed');
    expect(text()).toContain('gone');
  });
});

describe('Your MCP servers: sign in and test', () => {
  const result = (name: string, over: Record<string, unknown>) => ({
    id: `item:${name}`,
    name,
    transport: 'http',
    elapsedMs: 1,
    checkedAt: '2026-11-16T00:00:00Z',
    ...over,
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

  it('signs in by pasting the address, then tests every server and says each in one sentence', async () => {
    const { daemon, harness } = await open({
      [LIST]: list([added('web'), added('bad'), added('new')]),
      [RUNTIMES]: runtimes('claude-code'),
      [SCAN]: toolScan(),
      [AUTH]: { connections: [connection('web', 'needs-sign-in'), connection('bad', 'signed-in')] },
      [START]: flow,
      [FINISH]: [
        { component: 'web', connection: connection('web', 'needs-sign-in') },
        { component: 'web', connection: connection('web', 'signed-in') },
      ],
      [CHECK]: [
        result('web', { outcome: 'connected', toolCount: 3 }),
        new Error('no command'),
        result('new', { outcome: 'needs-sign-in' }),
      ],
    });
    expect(outcome()).toBe('check');
    expect(text()).toContain('Needs a sign-in.');
    expect(text()).toContain('Signed in. Not tested yet.');
    expect(act(harness)?.label).toBe('Test 3 servers');

    await click('[data-mcp-signin="web"]');
    expect(find<HTMLAnchorElement>('.fy-mcp-paste a').getAttribute('href')).toBe(flow.authorizeUrl);
    const paste = 'input[aria-label="The address you land on after signing in to web"]';
    const submit = () =>
      interact(() => {
        find('.fy-mcp-paste').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
      });
    await submit();
    expect(daemon.bodies(FINISH)).toEqual([]);
    await type(paste, 'http://127.0.0.1:9/callback?done');
    await submit();
    expect(text()).toContain('The sign-in did not finish. Try again.');
    await submit();
    expect(view?.container.querySelector('.fy-mcp-paste')).toBeNull();

    await press(harness);

    expect(text()).toContain('web works: 3 tools.');
    expect(text()).toContain('bad does not work: no command');
    expect(text()).toContain('new needs a sign-in first.');
    expect(daemon.bodies(CHECK)).toEqual([{ id: 'item:web' }, { id: 'item:bad' }, { id: 'item:new' }]);
    expect(act(harness)).toBeNull();
  });
});

describe('the panel', () => {
  it('reads through the client quietly, and draws nothing without a step', async () => {
    const calls: unknown[] = [];
    const client = {
      async call(route: string, init?: unknown) {
        calls.push(init);
        return route === LIST ? list([]) : route === RUNTIMES ? runtimes() : toolScan();
      },
    } as unknown as PluginClient;
    const Panel = createMcpPanel(client);
    const harness = stepHarness();

    view = await mount(<Panel {...({} as PanelProps)} />);
    expect(text()).toBe('');
    await view.unmount();
    view = await mount(<Panel {...({ step: harness.host } as unknown as PanelProps)} />);

    expect(harness.skippedWhy).toBe('not-needed');
    expect(calls[0]).toEqual({ quiet: true });
  });
});
