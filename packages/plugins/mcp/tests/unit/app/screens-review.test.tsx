import { afterEach, expect, test } from 'bun:test';
import type { Mounted } from '@ferretry/app/testing';
import { McpScreensPanel } from '../../../app/mcp-apps/review.tsx';
import { sha256Hex } from '../../../contract/rules.ts';
import { scriptedClient, type Call } from './mcp-fixtures.ts';
import { click, mountSettled } from './mcp-view-support.tsx';

const html = '<h1>Chart</h1>';
const review = {
  id: 'charts',
  server: 'Charts',
  source: 'This machine',
  digest: 'a'.repeat(64),
  serverId: '1'.repeat(64),
  snapshot: '11111111-1111-4111-8111-111111111111',
  screens: [{ uri: 'ui://chart', name: 'Chart', html, sha256: sha256Hex(html), bytes: 14, tools: ['chart'] }],
};
let mounted: Mounted | undefined;
afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
});
test('the preview and full text use the daemon read, and the app draws the approval outside the frame', async () => {
  const calls: Call[] = [];
  mounted = await mountSettled(
    <McpScreensPanel
      id="charts"
      client={scriptedClient(
        {
          'POST /v1/mcp/screens/read': review,
          'POST /v1/mcp/screens/approve': { server: 'Charts', count: 1 },
        },
        calls,
      )}
    />,
  );
  const root = mounted.container;
  expect(root.querySelector('iframe')).toBeNull();
  await click(root, 'button');
  expect(root.querySelector('pre')?.textContent).toBe(html);
  const frame = root.querySelector('iframe');
  expect(frame?.getAttribute('sandbox')).toBe('allow-scripts');
  expect(root.querySelector('footer')?.textContent).toContain('Allow this screen and turn on');
  await click(root, 'footer button');
  expect(calls.at(-1)?.body).toMatchObject({ snapshot: review.snapshot, pins: { 'ui://chart': sha256Hex(html) } });
  expect(root.textContent).toContain('allowed and on');
  expect(root.querySelector<HTMLInputElement>('[data-mcp-server-screens-switch]')?.checked).toBe(true);
});
test('a server that loads scripts stays readable, has no preview and cannot be approved', async () => {
  const refused = {
    ...review,
    screens: [{ ...review.screens[0], refusal: 'This screen loads scripts from the web.' }],
  };
  mounted = await mountSettled(
    <McpScreensPanel id="charts" client={scriptedClient({ 'POST /v1/mcp/screens/read': refused })} />,
  );
  await click(mounted.container, 'button');
  expect(mounted.container.querySelector('iframe')).toBeNull();
  expect(mounted.container.querySelector<HTMLButtonElement>('footer button')?.disabled).toBe(true);
  expect(mounted.container.querySelector('pre')?.textContent).toBe(html);
});

test('the per-server switch calls the daemon, leaves other servers alone, and follows its effective answer', async () => {
  let on = false;
  const calls: Call[] = [];
  const client = scriptedClient(
    {
      'GET /v1/mcp/screens/status': () => ({
        servers: [{ server: 'Charts', serverId: '1'.repeat(64), revision: 'a'.repeat(16), on, approved: true }],
      }),
      'POST /v1/mcp/screens/switch': (call: Call) => {
        on = (call.body as { on: boolean }).on;
        return { server: 'Charts', on };
      },
    },
    calls,
  );
  mounted = await mountSettled(<McpScreensPanel id="charts" client={client} />);
  const selector = '[data-mcp-server-screens-switch]';
  expect(mounted.container.querySelector<HTMLInputElement>(selector)?.checked).toBe(false);
  await click(mounted.container, selector);
  expect(mounted.container.querySelector<HTMLInputElement>(selector)?.checked).toBe(true);
  expect(calls.find(call => call.route.endsWith('/switch'))?.body).toEqual({ id: 'charts', on: true });
  await click(mounted.container, selector);
  expect(mounted.container.querySelector<HTMLInputElement>(selector)?.checked).toBe(false);
});

test('every page must be on screen before one Allow, with progress beside the button', async () => {
  const two = { ...review, screens: [review.screens[0], { ...review.screens[0], uri: 'ui://table', name: 'Table' }] };
  mounted = await mountSettled(
    <McpScreensPanel id="charts" client={scriptedClient({ 'POST /v1/mcp/screens/read': two })} />,
  );
  await click(mounted.container, 'button');
  expect(mounted.container.querySelector('[data-mcp-screen-progress]')?.textContent).toBe('1 of 2 looked at');
  expect(mounted.container.querySelector<HTMLButtonElement>('footer button')?.disabled).toBe(true);
  await click(mounted.container, 'fieldset button:nth-child(2)');
  expect(mounted.container.querySelector('[data-mcp-screen-progress]')?.textContent).toBe('2 of 2 looked at');
  expect(mounted.container.querySelector<HTMLButtonElement>('footer button')?.disabled).toBe(false);
  expect(mounted.container.querySelector('details')?.open).toBe(false);
});

test('an older approved definition stays visibly on and can still be turned off', async () => {
  let on = true;
  const calls: Call[] = [];
  const client = scriptedClient(
    {
      'GET /v1/mcp/screens/status': () => ({
        servers: [
          { server: 'Charts', serverId: '1'.repeat(64), revision: 'a'.repeat(16), on, approved: true, changed: true },
        ],
      }),
      'POST /v1/mcp/screens/switch': () => {
        on = false;
        return { server: 'Charts', on };
      },
    },
    calls,
  );
  mounted = await mountSettled(<McpScreensPanel id="charts" client={client} />);
  expect(mounted.container.textContent).toContain(
    'On for the version you approved. This server changed: review again.',
  );
  const toggle = mounted.container.querySelector<HTMLInputElement>('[data-mcp-server-screens-switch]');
  expect(toggle?.checked).toBe(true);
  expect(toggle?.disabled).toBe(false);
  await click(mounted.container, '[data-mcp-server-screens-switch]');
  expect(calls.at(-1)?.route).toBe('GET /v1/mcp/screens/status');
  expect(toggle?.checked).toBe(false);
});
