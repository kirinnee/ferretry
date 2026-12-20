/**
 * The row's side of an MCP App: nothing without the page's scope, one quiet line while the switch is off, the host when it
 * is on — and a refresh that rebuilt every row's objects does not restart a running app.
 */
import { afterEach, describe, spyOn, test } from 'bun:test';
import { createHash } from 'node:crypto';
import type { ReactElement } from 'react';
import type { ReactTestRenderer } from 'react-test-renderer';
import should from 'should';
import { ensureDom, render as mountTree, run, runAsync } from '@ferretry/app/testing';

ensureDom();
import type { ToolCall } from '../../../../app/chat/transcript-entries.ts';
import { McpAppGrants } from '../../../../app/render/mcp-app-bridge.ts';
import {
  McpAppHostPiece,
  McpAppMount,
  type McpAppMountContext,
  McpAppMountScope,
} from '../../../../app/render/mcp-app-mount.tsx';
import type { McpAppPorts } from '../../../../app/render/mcp-app-ports.ts';
import type { AppRef } from '../../../../app/render/mcp-app-wire.ts';

const HTML = '<!doctype html><p>chart</p>';
const APP: AppRef = {
  bytes: HTML.length,
  resourceUri: 'ui://c/v',
  server: 'chart',
  sha256: createHash('sha256').update(HTML, 'utf8').digest('hex'),
  tool: 'show',
};
const CALL: ToolCall = {
  app: APP,
  key: 'k1',
  result: { text: 'three bars' },
  use: { input: { series: [1, 2] }, name: 'chart__show' },
};

const mounted: ReactTestRenderer[] = [];
afterEach(() => {
  while (mounted.length > 0) {
    try {
      run(() => mounted.pop()?.unmount());
    } catch {
      // Already unmounted.
    }
  }
});

const fetched = { n: 0 };
const ports: McpAppPorts = {
  call: async () => ({}),
  draft: () => undefined,
  fetchHtml: async () => {
    fetched.n += 1;
    return HTML;
  },
  openLink: () => undefined,
};
const scope = (over: Partial<McpAppMountContext> = {}): McpAppMountContext => ({
  enabled: true,
  enabledServers: new Set(['chart']),
  unreviewedServers: new Set(),
  ferretActive: true,
  ferretId: 'f1',
  grants: new McpAppGrants(),
  ports,
  runId: 'f1#0',
  scheme: 'dark',
  ...over,
});

const mount = async (element: ReactElement): Promise<ReactTestRenderer> => {
  const tree = mountTree(element, {
    createNodeMock: () => ({ addEventListener() {}, removeEventListener() {}, set src(_v: string) {} }),
  });
  mounted.push(tree);
  await runAsync(async () => {
    await new Promise(resolve => setTimeout(resolve, 30));
  });
  return tree;
};
const within = (value: McpAppMountContext | undefined, call: ToolCall = CALL): ReactElement => (
  <McpAppMountScope.Provider value={value}>
    <McpAppMount call={call} />
  </McpAppMountScope.Provider>
);

describe('McpAppMount', () => {
  test('should hold the host’s place with its own empty box while the host loads, then swap in the frame (the first test to mount a host: later ones find it loaded)', async () => {
    // The first paint, before the lazy host has arrived: the same box (one marker line), no words, no frame.
    const tree = mountTree(within(scope()), {
      createNodeMock: () => ({ addEventListener() {}, removeEventListener() {}, set src(_v: string) {} }),
    });
    mounted.push(tree);
    const box = tree.root.findByProps({ 'data-mcp-app-loading': '' });
    should(box.props.className).equal('fy-mcp-app');
    should(tree.root.findAllByType('iframe')).have.length(0);
    await runAsync(async () => {
      await new Promise(resolve => setTimeout(resolve, 50));
    });
    should(tree.root.findAllByProps({ 'data-mcp-app-loading': '' })).have.length(0);
    should(tree.root.findAllByType('iframe')).have.length(1);
  });

  test('should draw nothing without the page’s scope, or for a call with no app', async () => {
    const none = await mount(within(undefined));
    should(none.toJSON()).be.null();
    const plain = await mount(within(scope(), { key: 'k2', use: { name: 'Read' } }));
    should(plain.toJSON()).be.null();
  });

  test('should show only the existing tool text, fetch nothing and make no frame while this server is off', async () => {
    fetched.n = 0;
    const tree = await mount(within(scope({ enabled: false })));

    should(tree.root.findAllByType('iframe')).have.length(0);
    should(fetched.n).equal(0);
    should(tree.toJSON()).be.null();
  });

  test('a never-approved server has one quiet Review link without fetching or framing; an explicit off stays quiet', async () => {
    fetched.n = 0;
    const tree = await mount(
      within(
        scope({ enabled: false, unreviewedServers: new Set(['chart']), reviewHref: '/d/d1/settings/mcp?ferretId=f1' }),
      ),
    );
    should(tree.root.findAllByProps({ 'data-mcp-screen-hint': '' })).have.length(1);
    should(JSON.stringify(tree.toJSON())).containEql('This tool has a screen.');
    should(tree.root.findByType('a').props.href).equal('/d/d1/settings/mcp?ferretId=f1&server=chart');
    should(tree.root.findAllByType('iframe')).have.length(0);
    should(fetched.n).equal(0);
    await runAsync(async () =>
      tree.update(within(scope({ enabled: false, reviewHref: '/d/d1/settings/mcp?ferretId=f1' }))),
    );
    should(tree.toJSON()).be.null();
  });

  test('should run the app in a frame when the switch is on, with the call’s own input and result', async () => {
    fetched.n = 0;
    const tree = await mount(within(scope()));

    should(tree.root.findAllByType('iframe')).have.length(1);
    should(fetched.n).equal(1);
  });

  test('should keep a running app across a refresh that rebuilt the call’s objects', async () => {
    fetched.n = 0;
    const tree = await mount(within(scope()));
    await runAsync(async () => {
      tree.update(
        within(scope(), { ...CALL, app: { ...APP }, use: { input: { series: [1, 2] }, name: 'chart__show' } }),
      );
      await new Promise(resolve => setTimeout(resolve, 30));
    });

    should(fetched.n).equal(1);
    should(tree.root.findAllByType('iframe')).have.length(1);
  });

  test('should give an app with no result yet, a non-object input and an error result what they are', async () => {
    const running = await mount(within(scope(), { app: APP, key: 'k3', use: { input: 'raw', name: 'chart__show' } }));
    should(running.root.findAllByType('iframe')).have.length(1);
    const failed = await mount(
      within(scope(), { app: APP, key: 'k4', result: { isError: true, text: 'boom' }, use: { input: [1], name: 'x' } }),
    );
    should(failed.root.findAllByType('iframe')).have.length(1);
  });

  describe('when the host chunk cannot be fetched', () => {
    const lost = async (): Promise<never> => {
      throw new Error('Failed to fetch dynamically imported module');
    };
    const inChat = (value: McpAppMountContext | undefined = scope()): ReactElement => (
      <main>
        <p data-chat="">the conversation</p>
        {within(value)}
      </main>
    );

    test('should draw one inline could-not-load line in place of the app, and keep the chat around it', async () => {
      const quiet = [
        spyOn(console, 'warn').mockImplementation(() => undefined),
        spyOn(console, 'error').mockImplementation(() => undefined),
      ];
      const restore = McpAppHostPiece.swapLoader(lost);
      try {
        const tree = await mount(inChat());

        should(String(tree.root.findByProps({ 'data-chat': '' }).children.join(''))).equal('the conversation');
        should(tree.root.findAllByType('iframe')).have.length(0);
        const line = tree.root.findByProps({ 'data-lazy-piece-failed': '' });
        should(line.props.role).equal('alert');
        should(JSON.stringify(tree.toJSON())).match(/Could not load the app/);
      } finally {
        restore();
        for (const spy of quiet) spy.mockRestore();
      }
    });

    test('should reload the page on Reload, not import the chunk again, and keep the line until then', async () => {
      const reloads = spyOn(window.location, 'reload').mockImplementation(() => undefined);
      const quiet = [
        spyOn(console, 'warn').mockImplementation(() => undefined),
        spyOn(console, 'error').mockImplementation(() => undefined),
        reloads,
      ];
      fetched.n = 0;
      const restoreLost = McpAppHostPiece.swapLoader(lost);
      try {
        const tree = await mount(inChat());
        should(tree.root.findAllByType('iframe')).have.length(0);

        const reload = tree.root.findByProps({ 'data-lazy-piece-failed': '' }).findAllByType('button')[0];
        should(reload?.children.join('')).equal('Reload');
        await runAsync(async () => {
          reload?.props.onClick();
          await new Promise(resolve => setTimeout(resolve, 50));
        });

        should(reloads.mock.calls).have.length(1);
        should(tree.root.findAllByProps({ 'data-lazy-piece-failed': '' })).have.length(1);
        should(fetched.n).equal(0);
      } finally {
        restoreLost();
        for (const spy of quiet) spy.mockRestore();
      }
    });
  });
});
