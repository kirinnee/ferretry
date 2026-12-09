/**
 * The host driven end to end through its own frame, in a DOM (react-dom, not the test renderer, because the consent
 * sheets are portalled to `<body>`): the shell's side of the channel is played by the test, so every closure the host
 * hands the bridge — the sheets, the daemon call, the draft, the link, the context — runs here. Confinement is the
 * browser file; this file proves the host's wiring.
 */
import { afterAll, afterEach, beforeAll, describe, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import should from 'should';
import { ensureDom } from '@ferretry/app/testing';

ensureDom();
import { McpAppGrants } from '../../../../app/render/mcp-app-bridge.ts';
import { McpAppHost } from '../../../../app/render/mcp-app-host.tsx';
import type { McpAppPorts } from '../../../../app/render/mcp-app-ports.ts';
import type { McpAppCallRequest, McpAppRef } from '../../../../app/render/mcp-app-wire.ts';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const HTML = '<!doctype html><p>chart</p>';
const REF: McpAppRef = {
  bytes: HTML.length,
  resourceUri: 'ui://c/v',
  server: 'chart',
  serverDigest: 'd'.repeat(64),
  sha256: createHash('sha256').update(HTML, 'utf8').digest('hex'),
  tool: 'show',
};

/**
 * happy-dom loads an iframe's `src` and fires `load` for it, which the frame (rightly) reads as a navigation. The
 * test plays the shell itself, so setting `src` must do nothing.
 */
let restoreSrc: (() => void) | null = null;
beforeAll(() => {
  const proto = window.HTMLIFrameElement.prototype;
  const original = Object.getOwnPropertyDescriptor(proto, 'src');
  Object.defineProperty(proto, 'src', { configurable: true, get: () => '', set: () => undefined });
  restoreSrc = () => {
    if (original === undefined) Reflect.deleteProperty(proto, 'src');
    else Object.defineProperty(proto, 'src', original);
  };
});
afterAll(() => restoreSrc?.());

const wait = (ms: number) =>
  act(async () => {
    await new Promise(resolve => setTimeout(resolve, ms));
  });

interface Rig {
  readonly root: Root;
  readonly container: HTMLElement;
  readonly calls: McpAppCallRequest[];
  readonly drafts: { from: string; text: string }[];
  readonly opened: string[];
  readonly port: MessagePort;
  readonly received: Record<string, unknown>[];
  readonly grants: McpAppGrants;
  /** Posts a message from the app without waiting. */
  send(message: Record<string, unknown>): void;
  /** Posts a message from the app and lets the host settle. */
  rpc(message: Record<string, unknown>): Promise<void>;
  reply(id: number): Record<string, unknown> | undefined;
  render(props?: Partial<React.ComponentProps<typeof McpAppHost>>): Promise<void>;
}

const rigs: Rig[] = [];
afterEach(async () => {
  while (rigs.length > 0) {
    const rig = rigs.pop();
    await act(async () => {
      rig?.root.unmount();
    });
    rig?.container.remove();
  }
});

const mountHost = async (extra: Partial<React.ComponentProps<typeof McpAppHost>> = {}): Promise<Rig> => {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const calls: McpAppCallRequest[] = [];
  const drafts: { from: string; text: string }[] = [];
  const opened: string[] = [];
  const grants = new McpAppGrants();
  const ports: McpAppPorts = {
    call: async (_app, request) => {
      calls.push(request);
      return { content: [{ text: 'ok', type: 'text' }] };
    },
    draft: draft => void drafts.push(draft),
    fetchHtml: async () => HTML,
    openLink: url => void opened.push(url),
  };
  const props = (over: Partial<React.ComponentProps<typeof McpAppHost>>) => (
    <McpAppHost
      app={REF}
      appName="Chart"
      deadlines={{ hardMs: 60_000, readyMs: 60_000 }}
      ferretId="f1"
      grants={grants}
      locale="en-GB"
      ports={ports}
      resultText="three bars"
      runId="run-1"
      scheme="dark"
      toolInput={{ q: 1 }}
      {...extra}
      {...over}
    />
  );
  await act(async () => {
    root.render(props({}));
  });
  await wait(40);

  // Play the shell: announce ourselves from the frame's window, take the transferred port.
  const frame = container.querySelector('iframe') as HTMLIFrameElement;
  const transferred: MessagePort[] = [];
  const contentWindow = {
    postMessage: (_m: unknown, _o: string, transfer?: readonly MessagePort[]) => {
      if (transfer !== undefined) transferred.push(...transfer);
    },
  };
  Object.defineProperty(frame, 'contentWindow', { configurable: true, value: contentWindow });
  await act(async () => {
    window.dispatchEvent(
      Object.assign(new MessageEvent('message', { data: { kind: 'shell-ready' } }), { source: contentWindow }),
    );
  });
  const port = transferred[0] as MessagePort;
  const received: Record<string, unknown>[] = [];
  port.onmessage = (event: MessageEvent) => {
    received.push(event.data as Record<string, unknown>);
  };
  const rig: Rig = {
    calls,
    container,
    drafts,
    grants,
    opened,
    port,
    received,
    async render(over = {}) {
      await act(async () => {
        root.render(props(over));
      });
    },
    reply: id => {
      const found = received.find(m => m.kind === 'rpc' && (m.message as { id?: number }).id === id);
      return found === undefined ? undefined : (found.message as Record<string, unknown>);
    },
    root,
    async rpc(message) {
      port.postMessage({ kind: 'rpc', message: { jsonrpc: '2.0', ...message } });
      await wait(25);
    },
    send(message) {
      port.postMessage({ kind: 'rpc', message: { jsonrpc: '2.0', ...message } });
    },
  };
  rigs.push(rig);
  await rig.rpc({ id: 1, method: 'ui/initialize', params: {} });
  await rig.rpc({ method: 'ui/notifications/initialized' });
  return rig;
};

const sheetOf = (kind: 'call' | 'link'): HTMLElement | null =>
  document.body.querySelector(`[data-mcp-app-sheet="${kind}"]`);
const press = async (selector: string): Promise<void> => {
  await act(async () => {
    const target = document.body.querySelector(selector) as HTMLButtonElement;
    // A real press: the pointer goes down, then the click.
    target.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    target.click();
    await new Promise(resolve => setTimeout(resolve, 25));
  });
};
const textOf = (rig: Rig, id: number): string => JSON.stringify(rig.reply(id));

describe('McpAppHost through its frame', () => {
  test('should answer the handshake with the host context, tell the app its input and result, and un-hide the frame once drawn', async () => {
    const rig = await mountHost();
    should(textOf(rig, 1)).match(/en-GB/);
    should(rig.received.map(m => m.kind)).containEql('render-app');
    await act(async () => {
      rig.port.postMessage({ kind: 'rendered' });
    });
    await wait(10);
    should(rig.container.querySelector('iframe')?.getAttribute('data-mcp-app-ready')).equal('true');
  });

  test('should use the browser language when no locale is given', async () => {
    const rig = await mountHost({ locale: undefined });
    should(textOf(rig, 1)).match(/"locale":"[a-z]/);
  });

  test('should put the app’s draft in the composer, labelled with the app', async () => {
    const rig = await mountHost();
    await rig.rpc({
      id: 2,
      method: 'ui/message',
      params: { content: { text: 'Show Q3', type: 'text' }, role: 'user' },
    });
    should(rig.drafts).eql([{ from: 'Chart', text: 'Show Q3' }]);
  });

  test('should draw a call sheet in the body, refuse on Deny at once, and reach the daemon only after Allow once', async () => {
    const rig = await mountHost();
    rig.send({ id: 2, method: 'tools/call', params: { arguments: { a: 1 }, name: 'refresh' } });
    await wait(30);
    should(sheetOf('call')).be.ok();
    should(sheetOf('call')?.parentElement).equal(document.body);
    await press('[data-mcp-app-sheet="call"] button:not([data-mcp-app-allow])');
    should(sheetOf('call')).be.null();
    should(rig.calls).eql([]);
    should(textOf(rig, 2)).match(/-32000/);

    rig.send({ id: 3, method: 'tools/call', params: { arguments: { a: 1 }, name: 'refresh' } });
    await wait(30); // act flushes React only on exit: mount the sheet first, then let the buttons arm
    await wait(900);
    await press('[data-mcp-app-allow="once"]');
    should(rig.calls).eql([{ method: 'tools/call', params: { arguments: { a: 1 }, name: 'refresh' } }]);
    should(textOf(rig, 3)).match(/"ok"/);
  });

  test('should remember "this tool" for the run, and end it when the ferret stops', async () => {
    const rig = await mountHost();
    rig.send({ id: 2, method: 'tools/call', params: { name: 'refresh' } });
    await wait(30); // act flushes React only on exit: mount the sheet first, then let the buttons arm
    await wait(900);
    await press('[data-mcp-app-allow="tool"]');
    await rig.rpc({ id: 3, method: 'tools/call', params: { name: 'refresh' } });
    should(sheetOf('call')).be.null();
    should(rig.calls.length).equal(2);
    await rig.render({ ferretActive: false });
    should(rig.grants.has({ ferretId: 'f1', runId: 'run-1', serverDigest: 'd'.repeat(64) }, 'refresh')).be.false();
  });

  test('should open a link only after the sheet, and only once the Open button is enabled', async () => {
    const rig = await mountHost();
    rig.send({ id: 2, method: 'ui/open-link', params: { url: 'https://example.com/x' } });
    await wait(30);
    should(sheetOf('link')?.textContent).match(/example\.com/);
    await wait(30); // act flushes React only on exit: mount the sheet first, then let the buttons arm
    await wait(900);
    await press('[data-mcp-app-open]');
    should(rig.opened).eql(['https://example.com/x']);
  });

  test('should stop the app, drop an open sheet and show the reason when the shell reports an error', async () => {
    const rig = await mountHost();
    rig.send({ id: 2, method: 'tools/call', params: { name: 'refresh' } });
    await wait(30);
    should(sheetOf('call')).be.ok();
    await act(async () => {
      rig.port.postMessage({ kind: 'error', message: 'boom' });
      await new Promise(resolve => setTimeout(resolve, 700));
    });
    should(sheetOf('call')).be.null();
    should(rig.container.textContent).match(/could not be shown/);
    should(rig.container.querySelector('iframe')).be.null();
  });
});
