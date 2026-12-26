/**
 * THE MCP PAGE UNDER THE REAL FRAME: "Add 1 server" turns into "Test 1 server" in the same place (the page button now, guarded by useButtonSettle, the frame guard's own rule), on the same page, once the add has
 * finished. A second tap meant for Add (a double press) must not start the servers: the frame's settling time starts again when the work
 * ends. The page is the real `McpPage` over quick answers, in the real `FlowPage` and `StepPageFrame`; the presses are pointer clicks.
 */
import { afterEach, describe, expect, it } from 'bun:test';
import { ensureDom, interact, type Mounted, mount, must } from '@ferretry/app/testing';
import { McpPage } from '../../../app/features/mcp/mcp-page.tsx';
import { FlowPage, type FlowPageProps } from '../../../app/features/setup-flow/page-frame.tsx';
import { pageClock } from '../support/page-clock.ts';

ensureDom();

let view: Mounted | undefined;
afterEach(async () => {
  await view?.unmount();
  view = undefined;
});

const ID = 'a'.repeat(64);
const SERVER = {
  id: ID,
  name: 'acme',
  from: 'repo',
  file: '/work/app/.mcp.json',
  command: 'npx',
  args: ['acme'],
  env: [],
  headers: [],
  everywhere: false,
  profiles: [],
};
const ADDED = { ...SERVER, id: 'f'.repeat(64), from: 'added', everywhere: true, file: undefined };
const RUNTIME = {
  id: 'claude-code',
  name: 'claude-code',
  wrapper: 'claude-code',
  harness: 'claude-code',
  credential: { id: 'main', store: 'ferretry' },
  profile: 'default',
  stack: {
    harness: 'claude-code',
    available: { available: true },
    applied: [],
    skipped: [],
    conflicts: [],
    partial: [],
  },
  modelSet: { source: 'harness-default' },
  sameAs: [],
  launch: { available: true },
};

/** A daemon with quick answers: the list, then the list with the server added; every call is kept. */
const daemon = () => {
  const calls: string[] = [];
  let lists = 0;
  const call = async (route: string): Promise<unknown> => {
    calls.push(route);
    switch (route) {
      case 'GET /v1/mcp/servers/adopt':
        lists += 1;
        return { candidates: lists === 1 ? [SERVER] : [ADDED], profiles: [], problems: [] };
      case 'GET /v1/runtimes':
        return { format: 'present', runtimes: [RUNTIME] };
      case 'POST /v1/mcp/servers/adopt':
        return { name: 'acme', layer: 'global', profiles: [], secrets: [], unchanged: false, held: [] };
      case 'GET /v1/mcp/auth':
        return { connections: [] };
      case 'POST /v1/mcp/check':
        return {
          id: 'item:acme',
          name: 'acme',
          transport: 'stdio',
          elapsedMs: 1,
          checkedAt: '2026-11-16T00:00:00Z',
          outcome: 'connected',
          toolCount: 1,
        };
      default:
        throw new Error(`no route ${route}`);
    }
  };
  return { calls, call };
};

// The page's timers, `Date.now` and `performance.now` are a hand-moved clock: the settle costs no real time.
const clock = pageClock();
const wait = (ms: number): Promise<void> => clock.wait(ms);
const main = (): HTMLButtonElement =>
  must(view?.container.querySelector<HTMLButtonElement>('[data-mcp-add], [data-mcp-test-all]'), 'the page button');
/** A real pointer press: a click with `detail` 1. */
const tap = (): Promise<void> =>
  interact(() => {
    main().dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }));
  });

const open = async () => {
  const world = daemon();
  const props: FlowPageProps = {
    step: {
      key: 'onboarding.mcp',
      plugin: 'onboarding',
      id: 'mcp',
      title: 'Your MCP servers',
      phase: 'daemon',
      order: 55,
      appliesTo: [],
      onlyOn: [],
      stepHost: true,
    },
    daemon: 'fy_daemon_a',
    progress: {
      segments: [{ id: 'onboarding.mcp', label: 'Your setup' }],
      current: 'onboarding.mcp',
      step: 1,
      of: 1,
      pages: true,
    },
    direction: 'forward',
    canBack: true,
    segment: () => ({}),
    remember: () => undefined,
    onDone: () => undefined,
    onSkip: () => undefined,
    onNotNeeded: () => undefined,
    onNext: () => undefined,
    onBack: () => undefined,
    onLater: () => undefined,
    render: host => <McpPage step={host} call={world.call} />,
  };
  view = await mount(<FlowPage {...props} />);
  await wait(900);
  await interact(() =>
    must(view?.container.querySelector<HTMLInputElement>(`input[value="${ID}"]`), 'the row').click(),
  );
  expect(main().textContent).toContain('Add 1 server');
  return world;
};

const checks = (calls: string[]): number => calls.filter(route => route === 'POST /v1/mcp/check').length;

describe('Add 1 server turns into Test 1 server in place', () => {
  for (const gap of [150, 300, 450])
    it(`a second press ${gap} ms after the add finished starts no check`, async () => {
      const world = await open();
      await tap();
      await wait(40);
      expect(main().textContent).toContain('Test 1 server');
      await wait(gap);
      await tap();
      expect(checks(world.calls)).toBe(0);
    });

  it('a press 800 ms after the work ended counts', async () => {
    const world = await open();
    await tap();
    await wait(40);
    expect(main().textContent).toContain('Test 1 server');
    await wait(800);
    await tap();
    expect(checks(world.calls)).toBe(1);
  });
});
