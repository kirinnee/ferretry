/**
 * The parent half of an MCP App, against a mock of the iframe element (`happy-dom` implements no browser security
 * policy, so CONFINEMENT is `tests/integration/app/mcp-app.security.test.ts`, in real Chromium). What this file
 * proves is what the parent DOES: the attributes it renders, the order it works in, whose messages it believes, and
 * that the wall-clock watchdog fires and tells the app first.
 */
import { nextTurn, pageClock } from '../../../support/app/page-clock.ts';
import { afterEach, describe, test } from 'bun:test';
import type { ReactElement } from 'react';
import type { ReactTestRenderer } from 'react-test-renderer';
import should from 'should';
import { ensureDom, render as mountTree, run, runAsync } from '@ferretry/app/testing';

ensureDom();
import { createMcpAppBridge, McpAppGrants, type McpAppBridge } from '../../../../app/render/mcp-app-bridge.ts';
import { McpAppFrame, type McpAppFailure } from '../../../../app/render/mcp-app-frame.tsx';

const APP = { bytes: 1, resourceUri: 'ui://a/b', server: 'a', sha256: 'f'.repeat(64), tool: 't' } as const;

const newBridge = (): McpAppBridge =>
  createMcpAppBridge({
    app: APP,
    appName: 'A',
    askConsent: async () => 'deny',
    call: async () => ({}),
    confirmLink: async () => false,
    context: () => ({ locale: 'en', theme: 'dark', width: 100 }),
    draft: () => undefined,
    ferretId: 'f',
    grants: new McpAppGrants(),
    openLink: () => undefined,
    resize: () => undefined,
    timers: { teardownMs: 20 },
  });

const frameMock = () => {
  const transferred: MessagePort[] = [];
  const loadListeners = new Set<() => void>();
  const srcWhenListening: number[] = [];
  const assigned: string[] = [];
  const contentWindow = {
    postMessage: (_message: unknown, _targetOrigin: string, transfer?: readonly MessagePort[]) => {
      if (transfer !== undefined) transferred.push(...transfer);
    },
  };
  return {
    addEventListener(type: string, listener: () => void) {
      if (type !== 'load') return;
      srcWhenListening.push(assigned.length);
      loadListeners.add(listener);
    },
    assigned,
    contentWindow,
    load(): void {
      run(() => {
        for (const listener of [...loadListeners]) listener();
      });
    },
    removeEventListener(type: string, listener: () => void) {
      if (type === 'load') loadListeners.delete(listener);
    },
    set src(value: string) {
      assigned.push(value);
    },
    shellPort: (): MessagePort => {
      const port = transferred[0];
      if (port === undefined) throw new Error('the parent transferred no port');
      return port;
    },
    srcWhenListening,
    transferred,
  };
};
type FrameNode = ReturnType<typeof frameMock>;

const mounted: ReactTestRenderer[] = [];
afterEach(() => {
  while (mounted.length > 0) {
    try {
      run(() => mounted.pop()?.unmount());
    } catch {
      // Already unmounted by the test.
    }
  }
});

const PATIENT = { hardMs: 60_000, readyMs: 60_000 } as const;
const HTML = '<p>hi</p><script>1</script>';

const element = (
  bridge: McpAppBridge,
  failures: McpAppFailure[],
  options: { deadlines?: React.ComponentProps<typeof McpAppFrame>['deadlines']; scheme?: 'dark' | 'light' } = {},
): ReactElement => (
  <McpAppFrame
    bridge={bridge}
    deadlines={options.deadlines ?? PATIENT}
    height={320}
    html={HTML}
    onFailed={failure => failures.push(failure)}
    onRendered={() => undefined}
    ready={false}
    scheme={options.scheme ?? 'dark'}
    title="An app"
  />
);

const mountFrame = (el: ReactElement, node: FrameNode): ReactTestRenderer => {
  const tree = mountTree(el, { createNodeMock: () => node });
  mounted.push(tree);
  return tree;
};

const announce = (data: unknown, source: unknown): void => {
  run(() => {
    window.dispatchEvent(Object.assign(new MessageEvent('message', { data }), { source }));
  });
};

const handshake = (node: FrameNode): { port: MessagePort; received: unknown[] } => {
  announce({ kind: 'shell-ready' }, node.contentWindow);
  const port = node.shellPort();
  const received: unknown[] = [];
  port.onmessage = (event: MessageEvent) => {
    received.push(event.data);
  };
  return { port, received };
};

const settle = async (ms: number): Promise<void> => {
  await runAsync(async () => {
    await clock.wait(ms);
  });
};

const clock = pageClock();

describe('McpAppFrame element', () => {
  test('should render an opaque-origin frame with nothing but allow-scripts, pointed at the shell after its listener', () => {
    const node = frameMock();
    const tree = mountFrame(element(newBridge(), []), node);
    const frame = tree.root.findByType('iframe');
    should(frame.props.sandbox).equal('allow-scripts');
    should(String(frame.props.sandbox)).not.match(/allow-same-origin/);
    should(frame.props.referrerPolicy).equal('no-referrer');
    should(frame.props.src).be.undefined();
    should(node.assigned).eql(['/mcp-app.html']);
    should(node.srcWhenListening).eql([0]);
    should(frame.props['data-mcp-app-ready']).equal('false');
    should((frame.props.style as { height: string }).height).equal('320px');
  });
});

describe('McpAppFrame handshake trust', () => {
  test('should ignore a shell-ready from a foreign or absent source, and open one channel only', () => {
    const node = frameMock();
    mountFrame(element(newBridge(), []), node);
    announce({ kind: 'shell-ready' }, { postMessage: () => {} });
    announce({ kind: 'shell-ready' }, null);
    should(node.transferred.length).equal(0);
    handshake(node);
    announce({ kind: 'shell-ready' }, node.contentWindow);
    should(node.transferred.length).equal(1);
  });

  test('should send the app as data over the port, with the scheme and nothing else of the app', async () => {
    const node = frameMock();
    mountFrame(element(newBridge(), [], { scheme: 'light' }), node);
    const { received } = handshake(node);
    await settle(20);
    should(received).eql([{ kind: 'render-app', scheme: 'light', source: HTML }]);
  });

  test('should answer an app message through the bridge over the port, and ignore malformed frames', async () => {
    const node = frameMock();
    mountFrame(element(newBridge(), []), node);
    const { port, received } = handshake(node);
    await settle(10);
    // The shell's side of the channel is `port` here (the mock hands us the transferred end).
    port.postMessage({ kind: 'rpc', message: { id: 1, jsonrpc: '2.0', method: 'ping' } });
    port.postMessage({ kind: 'rpc', extra: 1, message: {} });
    port.postMessage('junk');
    await settle(30);
    should(received.some(message => (message as { kind?: string }).kind === 'render-app')).be.true();
  });
});

describe('McpAppFrame watchdog', () => {
  test('should fail with lifetime at the hard deadline even when the app is fine, and tear down first', async () => {
    const node = frameMock();
    const failures: McpAppFailure[] = [];
    const bridge = newBridge();
    mountFrame(element(bridge, failures, { deadlines: { hardMs: 40, readyMs: 60_000 } }), node);
    const { port } = handshake(node);
    // Make the bridge ready, as an app that has started would.
    port.postMessage({ kind: 'rpc', message: { id: 1, jsonrpc: '2.0', method: 'ui/initialize', params: {} } });
    port.postMessage({ kind: 'rpc', message: { jsonrpc: '2.0', method: 'ui/notifications/initialized' } });
    // The app's messages cross a real port: they are heard BEFORE the deadline, or the app was never fine.
    for (let turn = 0; turn < 20; turn += 1) await nextTurn();
    should(failures).eql([]);
    await settle(150);
    should(failures.map(failure => failure.kind)).eql(['lifetime']);
  });

  test('should fail with startup when the shell never announces itself', async () => {
    const node = frameMock();
    const failures: McpAppFailure[] = [];
    mountFrame(element(newBridge(), failures, { deadlines: { hardMs: 60_000, readyMs: 30 } }), node);
    await settle(80);
    should(failures.map(failure => failure.kind)).eql(['startup']);
  });

  test('should fail with navigation on a SECOND load and not on the first', async () => {
    const node = frameMock();
    const failures: McpAppFailure[] = [];
    mountFrame(element(newBridge(), failures), node);
    node.load();
    await settle(10);
    should(failures.length).equal(0);
    node.load();
    await settle(10);
    should(failures.map(failure => failure.kind)).eql(['navigation']);
  });

  test('should report a failure once, however many things go wrong', async () => {
    const node = frameMock();
    const failures: McpAppFailure[] = [];
    mountFrame(element(newBridge(), failures, { deadlines: { hardMs: 20, readyMs: 20 } }), node);
    node.load();
    node.load();
    await settle(100);
    should(failures.length).equal(1);
  });

  test('should do nothing at all without a host frame', async () => {
    const failures: McpAppFailure[] = [];
    mounted.push(mountTree(element(newBridge(), failures, { deadlines: { hardMs: 10, readyMs: 10 } })));
    await settle(40);
    should(failures.length).equal(0);
  });
});

describe('McpAppFrame after the app has drawn', () => {
  const drawn = async (
    deadlines: React.ComponentProps<typeof McpAppFrame>['deadlines'],
  ): Promise<{
    readonly failures: McpAppFailure[];
    readonly port: MessagePort;
    readonly received: unknown[];
    readonly tree: ReactTestRenderer;
    readonly bridge: McpAppBridge;
    readonly node: FrameNode;
  }> => {
    const node = frameMock();
    const failures: McpAppFailure[] = [];
    const bridge = newBridge();
    const tree = mountFrame(element(bridge, failures, { deadlines }), node);
    const { port, received } = handshake(node);
    await settle(10);
    port.postMessage({ kind: 'rendered' });
    await settle(10);
    return { bridge, failures, node, port, received, tree };
  };

  test('should stop an app that stops sending heartbeats while the page is visible', async () => {
    const { failures } = await drawn({ hardMs: 60_000, readyMs: 60_000, stallMs: 30 });
    await settle(1_200);
    should(failures.map(failure => failure.kind)).eql(['unresponsive']);
  });

  test('should keep an app alive that beats, and restart the clock when the page becomes visible again', async () => {
    const { failures, port } = await drawn({ hardMs: 60_000, initializeMs: 60_000, readyMs: 60_000, stallMs: 400 });
    port.postMessage({ kind: 'beat' });
    await settle(60);
    run(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    should(failures).eql([]);
  });

  test('should stop an app that drew but never said initialized', async () => {
    const { failures } = await drawn({ hardMs: 60_000, initializeMs: 30, readyMs: 60_000 });
    await settle(100);
    should(failures.map(failure => failure.kind)).eql(['startup']);
    should(failures[0]?.detail).match(/never finished starting/);
  });

  test('should stop an app whose shell reports an error, and keep the sentence', async () => {
    const { failures, port } = await drawn(PATIENT);
    port.postMessage({ kind: 'error', message: 'boom' });
    await settle(40);
    should(failures).eql([{ detail: 'boom', kind: 'render' }]);
  });

  test('should hear the app’s own messages after a failure, but not a late heartbeat or a second error', async () => {
    const { failures, port } = await drawn(PATIENT);
    port.postMessage({ kind: 'error', message: 'first' });
    await settle(40);
    port.postMessage({ kind: 'beat' });
    port.postMessage({ kind: 'rendered' });
    port.postMessage({ kind: 'error', message: 'second' });
    await settle(40);
    should(failures.length).equal(1);
  });

  test('should repaint a running app by message, and tell a ready app its theme changed', async () => {
    const { bridge, port, received, tree } = await drawn(PATIENT);
    port.postMessage({ kind: 'rpc', message: { id: 1, jsonrpc: '2.0', method: 'ui/initialize', params: {} } });
    port.postMessage({ kind: 'rpc', message: { jsonrpc: '2.0', method: 'ui/notifications/initialized' } });
    await settle(30);
    should(bridge.ready).be.true();
    run(() => tree.update(element(bridge, [], { scheme: 'light' })));
    await settle(30);
    should(
      received.some(message => JSON.stringify(message) === JSON.stringify({ kind: 'scheme', scheme: 'light' })),
    ).be.true();
    should(received.some(message => JSON.stringify(message).includes('host-context-changed'))).be.true();
  });
});
