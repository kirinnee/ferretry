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
  env: [{ name: 'ACME_TOKEN' }],
  headers: [],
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
/** The page's own button for the step's act (Add N servers, then Test N servers): the footer only goes on. */
const press = async (_harness: ReturnType<typeof stepHarness>): Promise<void> => {
  const button = view?.container.querySelector<HTMLButtonElement>('[data-mcp-add], [data-mcp-test-all]');
  if (button === null || button === undefined) throw new Error('the page has no Add or Test button');
  await interact(() => button.click());
};
const DARK_NEXT = { label: 'Next', disabled: true };

describe('Your MCP servers: picking', () => {
  it('skips itself when nothing is declared and nothing is added', async () => {
    const { harness } = await open({ [LIST]: list([]), [RUNTIMES]: runtimes('claude-code') });

    expect(harness.skippedWhy).toBe('not-needed');
    expect(text()).toContain('Looking for MCP servers');
  });

  it('nothing is ticked; ticking a row shows the whole command and keys by name, and offers the add', async () => {
    const { harness } = await open({
      [LIST]: list([server(), server({ id: ID('b'), name: 'untrusted', blocked: 'Trust it first.' })], [], ['bad']),
      [RUNTIMES]: runtimes('claude-code'),
    });

    expect(outcome()).toBe('pick');
    expect(text()).toContain('Trust it first.');
    expect(text()).toContain('Not read: bad');
    expect(text()).not.toContain('npx acme');
    // Nothing chosen: Next is lit (the footer registers nothing).
    expect(act(harness)).toBeNull();

    await click(`input[value="${ID('a')}"]`);

    expect(text()).toContain('npx acme --verbose');
    expect(text()).toContain('ACME_TOKEN (kept secret)');
    expect(text()).toContain('Every ferret gets it.');
    expect(find('[data-mcp-add]').textContent).toBe('Add 1 server');
    // The bottom button only goes on, and is dark until the step is done, with one line saying what is missing.
    expect(act(harness)).toMatchObject(DARK_NEXT);
    expect(find('[data-mcp-missing]').textContent).toContain('Press Add');
    // No skip of its own: the frame's *Skip for now* is the way past, and it records the page as left for later (never done).
    expect(act(harness)?.quiet).toBeUndefined();
  });

  it('lists by name, with what cannot be added last', async () => {
    await open({
      [LIST]: list([
        server({ id: ID('b'), name: 'alpha', blocked: 'Trust it first.' }),
        server({ id: ID('c'), name: 'zulu' }),
        server({ id: ID('d'), name: 'mike' }),
      ]),
      [RUNTIMES]: runtimes('claude-code'),
    });

    expect(
      [...(view?.container.querySelectorAll('[data-choice]') ?? [])].map(row => row.getAttribute('data-choice')),
    ).toEqual([ID('d'), ID('c'), ID('b')]);
  });

  it('adds for every ferret, says where the key still is, and moves to the check', async () => {
    const { daemon, harness } = await open({
      [LIST]: [list([server()]), list([added('acme')])],
      [RUNTIMES]: runtimes('claude-code'),
      [ADOPT]: done(),
      [AUTH]: { connections: [] },
    });

    await click(`input[value="${ID('a')}"]`);
    await press(harness);

    expect(daemon.bodies(ADOPT)).toEqual([{ id: ID('a'), layer: 'global' }]);
    expect(outcome()).toBe('check');
    expect(text()).toContain('Added acme for every ferret. Its key is also still in /work/app/.mcp.json.');
  });

  it('adds for picked profiles, and asks for one before it lets the person add', async () => {
    const { daemon, harness } = await open({
      [LIST]: [list([server()], ['default', 'work']), list([added('acme')])],
      [RUNTIMES]: runtimes('claude-code'),
      [ADOPT]: done({ layer: 'personal', profiles: ['work'] }),
      [AUTH]: { connections: [] },
    });
    await click(`input[value="${ID('a')}"]`);
    await click('[role="radio"][aria-checked="false"]');

    expect(find('[data-mcp-add]').textContent).toBe('Pick a profile');
    expect(find<HTMLButtonElement>('[data-mcp-add]').disabled).toBe(true);

    const box = (name: string) =>
      [...(view?.container.querySelectorAll<HTMLLabelElement>('.fy-mcp-profile') ?? [])]
        .find(label => label.textContent === name)
        ?.querySelector('input');
    await interact(() => box('default')?.click());
    await interact(() => box('work')?.click());
    await interact(() => box('default')?.click());
    await press(harness);

    expect(daemon.bodies(ADOPT)).toEqual([{ id: ID('a'), layer: 'personal', profiles: ['work'] }]);
    expect(text()).toContain('Added acme for the work profile.');
  });

  it('keeps a refused server ticked with its sentence, and retries it under another name', async () => {
    const taken = Object.assign(new Error('A server named “acme” is already added.'), { code: 'mcp_name_taken' });
    const { daemon, harness } = await open({
      [LIST]: list([server()]),
      [RUNTIMES]: runtimes(),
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

  it('adds a tool’s own server into the picked profile alone, by one request', async () => {
    const hosted = server({ id: ID('c'), name: 'gh', from: 'host', file: '~/.claude.json', env: [] });
    const { daemon, harness } = await open({
      [LIST]: [list([hosted], ['claude', 'work']), list([added('gh', { everywhere: false, profiles: ['work'] })])],
      [RUNTIMES]: runtimes('claude-code'),
      [ADOPT]: done({ name: 'gh', layer: 'personal', profiles: ['work'] }),
      [AUTH]: { connections: [] },
    });

    await click(`input[value="${ID('c')}"]`);
    expect(text()).toContain('npx acme --verbose');
    await click('[role="radio"][aria-checked="false"]');
    await interact(() =>
      [...(view?.container.querySelectorAll<HTMLLabelElement>('.fy-mcp-profile') ?? [])]
        .find(label => label.textContent === 'work')
        ?.querySelector('input')
        ?.click(),
    );
    await press(harness);

    expect(daemon.calls.filter(entry => entry.route.startsWith('POST'))).toEqual([
      { route: ADOPT, body: { id: ID('c'), layer: 'personal', profiles: ['work'] } },
    ]);
    expect(text()).toContain('Added gh for the work profile.');
  });

  it('shows a server that changed since it was looked at, as it reads now, for another yes', async () => {
    const changed = Object.assign(new Error('This changed since you looked.'), { code: 'mcp_adopt_changed' });
    const now = server({ id: ID('e'), args: ['acme', '--new'] });
    const { daemon, harness } = await open({
      [LIST]: [list([server()]), list([now])],
      [RUNTIMES]: runtimes('claude-code'),
      [ADOPT]: changed,
    });

    await click(`input[value="${ID('a')}"]`);
    await press(harness);

    expect(outcome()).toBe('pick');
    expect(text()).toContain('acme changed since you looked. Check it again, then add it.');
    // Nothing is ticked any more (the row is a new one): Next is lit.
    expect(act(harness)).toBeNull();
    await click(`input[value="${ID('e')}"]`);
    expect(text()).toContain('npx acme --new');
    expect(daemon.bodies(ADOPT)).toHaveLength(1);
  });

  it('says a failed read and tries again, and says a failed add', async () => {
    const { harness } = await open({
      [LIST]: [new Error(''), list([server()]), new Error('gone')],
      [RUNTIMES]: runtimes('claude-code'),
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

  it('tests only what is not waiting for a sign-in, marks each result, and tries one again', async () => {
    const { daemon, harness } = await open({
      [LIST]: list([
        added('web', { id: ID('1'), args: ['web-server'] }),
        added('bad', { id: ID('2') }),
        added('new', { id: ID('3') }),
      ]),
      [RUNTIMES]: runtimes('claude-code'),
      [AUTH]: { connections: [connection('web', 'needs-sign-in'), connection('bad', 'signed-in')] },
      [START]: flow,
      [FINISH]: [
        { component: 'web', connection: connection('web', 'needs-sign-in') },
        { component: 'web', connection: connection('web', 'signed-in') },
      ],
      [CHECK]: [
        new Error('no command'),
        result('new', { outcome: 'needs-sign-in' }),
        result('web', { outcome: 'connected', toolCount: 3 }),
        result('bad', { outcome: 'connected', toolCount: 1 }),
      ],
    });
    expect(outcome()).toBe('check');
    expect(text()).toContain('Needs a sign-in.');
    expect(text()).toContain('Signed in. Not tested yet.');
    // The one waiting for a sign-in is not tested yet; the list reads in name order.
    expect(find('[data-mcp-test-all]').textContent).toBe('Test 2 servers');
    expect(
      [...(view?.container.querySelectorAll('[data-server]') ?? [])].map(row => row.getAttribute('data-server')),
    ).toEqual(['bad', 'new', 'web']);
    expect(text()).toContain('npx web-server');
    expect(text()).toContain('Testing runs or calls what is shown under each server.');

    await click('[data-mcp-signin="web"]');
    // Open and Copy link are real buttons in the line; the link is only the href of Open.
    expect(find('.fy-mcp-paste [data-sign-in-open]').textContent).toContain('Open web');
    expect(find('.fy-mcp-paste [data-sign-in-copy-link]').textContent).toContain('Copy link');
    expect(view?.container.querySelectorAll('.fy-mcp-paste a')).toHaveLength(1);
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
    expect(find('[data-mcp-test-all]').textContent).toBe('Test 3 servers');

    await press(harness);

    expect(find('[data-server="web"] .fy-mcp-ok').textContent).toBe('web works: 3 tools.');
    expect(find('[data-server="web"] .fy-mcp-ok svg').getAttribute('aria-hidden')).toBe('true');
    expect(find('[data-server="bad"] .fy-mcp-problem').textContent).toBe('bad does not work: no command');
    expect(view?.container.querySelector('[data-server="bad"] .fy-mcp-problem svg')).not.toBeNull();
    // A test that asks for a sign-in reads as that, with the way to sign in and no result to try again.
    expect(find('[data-server="new"]').textContent).toContain('Needs a sign-in.');
    expect(find('[data-server="new"]').getAttribute('data-ok')).toBeNull();
    expect(view?.container.querySelector('[data-mcp-signin="new"]')).not.toBeNull();
    expect(view?.container.querySelector('[data-mcp-again="new"]')).toBeNull();
    expect(daemon.bodies(CHECK)).toEqual([
      { id: `item:${ID('2')}` },
      { id: `item:${ID('3')}` },
      { id: `item:${ID('1')}` },
    ]);
    // A failed test and a server that asks for a sign-in do not lock the page: Next is lit.
    expect(act(harness)).toBeNull();

    await click('[data-mcp-again="bad"]');

    expect(daemon.bodies(CHECK)).toHaveLength(4);
    expect(daemon.bodies(CHECK).at(-1)).toEqual({ id: `item:${ID('2')}` });
    expect(find('[data-server="bad"] .fy-mcp-ok').textContent).toBe('bad works: 1 tool.');
  });

  it('does not test one that changed: shows it as it reads now and waits for another yes', async () => {
    const changed = Object.assign(new Error('This changed since you looked.'), { code: 'mcp_adopt_changed' });
    const { daemon, harness } = await open({
      [LIST]: [
        list([added('web', { id: ID('1') })]),
        list([added('web', { id: ID('1') })]),
        list([added('web', { id: ID('2'), args: ['other'] })]),
      ],
      [RUNTIMES]: runtimes('claude-code'),
      [AUTH]: { connections: [] },
      [CHECK]: [changed, result('web', { outcome: 'connected', toolCount: 1 })],
    });

    await press(harness);

    expect(text()).toContain('It changed since you looked. Check it, then test again.');
    expect(text()).toContain('npx other');
    expect(daemon.bodies(CHECK)).toEqual([{ id: `item:${ID('1')}` }]);
    await press(harness);
    expect(daemon.bodies(CHECK).at(-1)).toEqual({ id: `item:${ID('2')}` });
    expect(text()).toContain('web works: 1 tool.');
    expect(text()).not.toContain('It changed since you looked.');
  });
});

describe('the panel', () => {
  it('reads through the client quietly, and draws nothing without a step', async () => {
    const calls: unknown[] = [];
    const client = {
      async call(route: string, init?: unknown) {
        calls.push(init);
        return route === LIST ? list([]) : runtimes();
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
