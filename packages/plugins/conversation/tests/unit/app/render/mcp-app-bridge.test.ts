/**
 * The host half of an MCP App, driven with fake ports. Everything the app can ask, in the order the spec fixes, and
 * every refusal: nothing before `initialized`, a sheet before every call, a draft and never a send, https only.
 */
import { describe, expect, test } from 'bun:test';
import {
  createMcpAppBridge,
  type McpAppBridge,
  type McpAppConsent,
  type McpAppGrantScope,
  McpAppGrants,
  type McpAppToolRequest,
} from '../../../../app/render/mcp-app-bridge.ts';
import {
  jsonBytes,
  MCP_APP_LIMITS,
  type McpAppCallRequest,
  type AppRef,
  parseAppMarker,
  parseMcpAppShellMessage,
} from '../../../../app/render/mcp-app-wire.ts';

const APP: AppRef = {
  bytes: 10,
  resourceUri: 'ui://chart/view',
  server: 'chart',
  serverDigest: 'd'.repeat(64),
  sha256: 'a'.repeat(64),
  tool: 'show',
};

interface Rig {
  readonly bridge: McpAppBridge;
  readonly sent: Record<string, unknown>[];
  readonly asked: McpAppToolRequest[];
  readonly canRemember: boolean[];
  runId: string | undefined;
  /** False once the ferret has stopped. */
  active: boolean;
  /** Runs while a sheet is open, before it is answered. */
  whileAsking: (() => void) | undefined;
  readonly calls: McpAppCallRequest[];
  readonly drafts: { from: string; text: string }[];
  readonly opened: string[];
  readonly links: string[];
  readonly sizes: number[];
  readonly grants: McpAppGrants;
  answer: McpAppConsent;
  yes: boolean;
  callResult: unknown;
  callFails: boolean;
}

const rig = (extra: { readonly callTimeoutMs?: number; readonly teardownMs?: number } = {}): Rig => {
  const state: Rig = {
    active: true,
    answer: 'once',
    asked: [],
    canRemember: [],
    runId: 'run-1',
    bridge: undefined as unknown as McpAppBridge,
    callFails: false,
    callResult: { content: [{ text: 'ok', type: 'text' }] },
    calls: [],
    drafts: [],
    grants: new McpAppGrants(),
    links: [],
    opened: [],
    sent: [],
    sizes: [],
    whileAsking: undefined,
    yes: true,
  };
  const bridge = createMcpAppBridge({
    app: APP,
    appName: 'Chart',
    askConsent: async (request, options) => {
      state.asked.push(request);
      state.canRemember.push(options.canRemember);
      state.whileAsking?.();
      return state.answer;
    },
    call: async request => {
      state.calls.push(request);
      if (state.callFails) throw new Error('nope');
      return state.callResult;
    },
    confirmLink: async url => {
      state.links.push(url);
      return state.yes;
    },
    context: () => ({ locale: 'en-GB', theme: 'dark', width: 640 }),
    draft: draft => state.drafts.push({ ...draft }),
    ferretActive: () => state.active,
    ferretId: 'ferret-1',
    grants: state.grants,
    openLink: url => state.opened.push(url),
    resize: height => state.sizes.push(height),
    runId: () => state.runId,
    timers: extra,
  });
  (state as { bridge: McpAppBridge }).bridge = bridge;
  bridge.attach(message => state.sent.push(message as Record<string, unknown>));
  return state;
};

const request = (id: number, method: string, params?: unknown) => ({ id, jsonrpc: '2.0', method, params });
const note = (method: string, params?: unknown) => ({ jsonrpc: '2.0', method, params });

/** The spec handshake: `ui/initialize`, its answer, then `initialized`. */
const start = async (r: Rig): Promise<void> => {
  await r.bridge.receive(request(1, 'ui/initialize', { protocolVersion: '2026-01-26' }));
  await r.bridge.receive(note('ui/notifications/initialized'));
};

const replyTo = (r: Rig, id: number): Record<string, unknown> | undefined => r.sent.find(m => m.id === id);
const errorCode = (r: Rig, id: number): unknown => (replyTo(r, id)?.error as { code?: unknown } | undefined)?.code;

describe('McpAppBridge handshake', () => {
  test('should answer ui/initialize with theme, display, size and locale and no identity', async () => {
    const r = rig();
    await r.bridge.receive(request(1, 'ui/initialize', { protocolVersion: '2026-01-26' }));
    const result = replyTo(r, 1)?.result as Record<string, unknown>;
    expect(result.protocolVersion).toBe('2026-01-26');
    expect(result.hostContext).toEqual({
      availableDisplayModes: ['inline'],
      containerDimensions: { maxHeight: MCP_APP_LIMITS.maxHeightPx, width: 640 },
      displayMode: 'inline',
      locale: 'en-GB',
      platform: 'web',
      theme: 'dark',
    });
    const text = JSON.stringify(result);
    for (const leak of ['ferret-1', 'sha256', 'token', 'session', 'http', APP.sha256]) expect(text).not.toContain(leak);
  });

  test('should send nothing to the app before ui/notifications/initialized', async () => {
    const r = rig();
    r.bridge.setToolInput({ a: 1 });
    r.bridge.setToolResult('done', false);
    await r.bridge.receive(request(1, 'ui/initialize', {}));
    expect(r.sent.map(m => m.method)).toEqual([undefined]);
    await r.bridge.receive(note('ui/notifications/initialized'));
    expect(r.sent.map(m => m.method)).toEqual([
      undefined,
      'ui/notifications/tool-input',
      'ui/notifications/tool-result',
    ]);
  });

  test('should send tool-input once, before the result, and the masked text as the result', async () => {
    const r = rig();
    await start(r);
    r.bridge.setToolInputPartial({ a: 1 });
    r.bridge.setToolInput({ a: 1, b: 2 });
    r.bridge.setToolInput({ a: 9 });
    r.bridge.setToolInputPartial({ a: 5 });
    r.bridge.setToolResult('masked text', true);
    r.bridge.setToolResult('second', false);
    const methods = r.sent.filter(m => m.method !== undefined);
    expect(methods.map(m => m.method)).toEqual([
      'ui/notifications/tool-input-partial',
      'ui/notifications/tool-input',
      'ui/notifications/tool-result',
    ]);
    expect(methods[1]?.params).toEqual({ arguments: { a: 1, b: 2 } });
    expect(methods[2]?.params).toEqual({ content: [{ text: 'masked text', type: 'text' }], isError: true });
  });

  test('should hold a result until the final input exists', async () => {
    const r = rig();
    await start(r);
    r.bridge.setToolResult('early', false);
    expect(r.sent.filter(m => m.method !== undefined)).toEqual([]);
    r.bridge.setToolInput({});
    expect(r.sent.filter(m => m.method !== undefined).map(m => m.method)).toEqual([
      'ui/notifications/tool-input',
      'ui/notifications/tool-result',
    ]);
  });

  test('should refuse a call made before the handshake, and a second initialize', async () => {
    const r = rig();
    await r.bridge.receive(request(1, 'tools/call', { name: 'x' }));
    expect(errorCode(r, 1)).toBe(-32002);
    expect(r.asked).toEqual([]);
    await r.bridge.receive(request(2, 'ui/initialize', {}));
    await r.bridge.receive(request(3, 'ui/initialize', {}));
    expect(errorCode(r, 3)).toBe(-32600);
  });

  test('should answer ping and refuse every other method with -32601', async () => {
    const r = rig();
    await start(r);
    await r.bridge.receive(request(2, 'ping'));
    expect(replyTo(r, 2)?.result).toEqual({});
    for (const [id, method] of [
      [3, 'ui/update-model-context'],
      [4, 'ui/request-display-mode'],
      [5, 'sampling/createMessage'],
      [6, 'ui/download-file'],
      [7, 'tools/list'],
      [8, '__proto__'],
    ] as const) {
      await r.bridge.receive(request(id, method, {}));
      expect(errorCode(r, id)).toBe(-32601);
    }
  });

  test('should refuse a malformed request that has an id and ignore one that has none', async () => {
    const r = rig();
    await start(r);
    await r.bridge.receive({ id: 5, method: 'tools/call' });
    expect(errorCode(r, 5)).toBe(-32600);
    const before = r.sent.length;
    await r.bridge.receive('hello');
    await r.bridge.receive(null);
    await r.bridge.receive({ jsonrpc: '2.0', method: 7 });
    expect(r.sent.length).toBe(before);
  });
});

const scope = (over: Partial<McpAppGrantScope> = {}): McpAppGrantScope => ({
  ferretId: 'ferret-1',
  runId: 'run-1',
  serverDigest: APP.serverDigest as string,
  ...over,
});

describe('McpAppBridge tools/call', () => {
  test('should ask the person before every call, with the full arguments, then call and return the result', async () => {
    const r = rig();
    await start(r);
    const big = { nested: { list: Array.from({ length: 50 }, (_, i) => `item-${i}`) }, q: 'x'.repeat(2_000) };
    await r.bridge.receive(request(2, 'tools/call', { arguments: big, name: 'refresh' }));
    await r.bridge.receive(request(3, 'tools/call', { name: 'refresh' }));
    expect(r.asked.length).toBe(2);
    expect(r.asked[0]).toEqual({ arguments: big, server: 'chart', tool: 'refresh' });
    expect(r.calls).toEqual([
      { method: 'tools/call', params: { arguments: big, name: 'refresh' } },
      { method: 'tools/call', params: { arguments: {}, name: 'refresh' } },
    ]);
    expect(replyTo(r, 2)?.result).toEqual(r.callResult);
  });

  test('should never reach the daemon on Deny', async () => {
    const r = rig();
    r.answer = 'deny';
    await start(r);
    await r.bridge.receive(request(2, 'tools/call', { arguments: { a: 1 }, name: 'delete_all' }));
    expect(r.calls).toEqual([]);
    expect(errorCode(r, 2)).toBe(-32000);
  });

  test('should remember "this tool" for the ferret only, and only for that tool', async () => {
    const r = rig();
    r.answer = 'tool';
    await start(r);
    await r.bridge.receive(request(2, 'tools/call', { name: 'a' }));
    await r.bridge.receive(request(3, 'tools/call', { name: 'a' }));
    await r.bridge.receive(request(4, 'tools/call', { name: 'b' }));
    expect(r.asked.map(a => a.tool)).toEqual(['a', 'b']);
    expect(r.grants.has(scope(), 'a')).toBe(true);
    expect(r.grants.has({ ...scope(), ferretId: 'ferret-2' }, 'a')).toBe(false);
    r.grants.clearFerret('ferret-1');
    await r.bridge.receive(request(5, 'tools/call', { name: 'a' }));
    expect(r.asked.map(a => a.tool)).toEqual(['a', 'b', 'a']);
  });

  test('should scope a grant to the run: a new run id (restart, resume) asks again, and clearRun ends only that run', async () => {
    const r = rig();
    r.answer = 'tool';
    await start(r);
    await r.bridge.receive(request(2, 'tools/call', { name: 'a' }));
    await r.bridge.receive(request(3, 'tools/call', { name: 'a' }));
    expect(r.asked.length).toBe(1);
    r.runId = 'run-2';
    await r.bridge.receive(request(4, 'tools/call', { name: 'a' }));
    expect(r.asked.length).toBe(2);
    expect(r.grants.has(scope(), 'a')).toBe(true);
    expect(r.grants.has(scope({ runId: 'run-2' }), 'a')).toBe(true);
    r.grants.clearRun('run-1');
    expect(r.grants.has(scope(), 'a')).toBe(false);
    expect(r.grants.has(scope({ runId: 'run-2' }), 'a')).toBe(true);
    r.grants.clearFerret('ferret-1');
    expect(r.grants.has(scope({ runId: 'run-2' }), 'a')).toBe(false);
  });

  test('should not remember "this tool" once the ferret has stopped, though the call itself goes through', async () => {
    const r = rig();
    r.answer = 'tool';
    await start(r);
    r.whileAsking = () => {
      r.active = false;
    };
    await r.bridge.receive(request(2, 'tools/call', { name: 'a' }));
    expect(r.calls.length).toBe(1);
    expect(r.grants.has(scope(), 'a')).toBe(false);
    r.active = true;
    r.whileAsking = undefined;
    await r.bridge.receive(request(3, 'tools/call', { name: 'a' }));
    expect(r.asked.length).toBe(2);
  });

  test('should store a grant under the scope the sheet OPENED for, not the one current when it was answered', async () => {
    const r = rig();
    r.answer = 'tool';
    await start(r);
    r.whileAsking = () => {
      r.runId = 'run-2';
    };
    await r.bridge.receive(request(2, 'tools/call', { name: 'a' }));
    expect(r.grants.has(scope(), 'a')).toBe(true);
    expect(r.grants.has(scope({ runId: 'run-2' }), 'a')).toBe(false);
  });

  test('should scope a grant to the server identity: the same name with another digest is another server', () => {
    const grants = new McpAppGrants();
    grants.allow(scope(), 'a');
    expect(grants.has(scope(), 'a')).toBe(true);
    expect(grants.has(scope({ serverDigest: 'e'.repeat(64) }), 'a')).toBe(false);
    expect(grants.has(scope({ runId: 'run-9' }), 'a')).toBe(false);
  });

  test('should offer "this tool" for an app the Ferretry harness stamped with its config digest, and remember it under that digest only', async () => {
    // The harness's `serverDigest` is 64 lowercase hex (a SHA-256 of the server's config): the same fact the wire schema accepts.
    const stamped = { ...APP, serverDigest: '3f'.repeat(32) };
    expect(parseAppMarker({ call: 'c1', app: stamped })?.app.serverDigest).toBe(stamped.serverDigest);
    const asked: boolean[] = [];
    const grants = new McpAppGrants();
    const bridge = createMcpAppBridge({
      app: stamped,
      appName: 'Chart',
      askConsent: async (_request, options) => {
        asked.push(options.canRemember);
        return 'tool';
      },
      call: async () => ({}),
      confirmLink: async () => true,
      context: () => ({ locale: 'en', theme: 'light', width: 1 }),
      draft: () => undefined,
      ferretId: 'ferret-1',
      grants,
      openLink: () => undefined,
      resize: () => undefined,
      runId: () => 'run-1',
    });
    bridge.attach(() => undefined);
    await bridge.receive(request(1, 'ui/initialize', {}));
    await bridge.receive(note('ui/notifications/initialized'));
    await bridge.receive(request(2, 'tools/call', { name: 'a' }));
    await bridge.receive(request(3, 'tools/call', { name: 'a' }));
    expect(asked).toEqual([true]);
    expect(grants.has(scope({ serverDigest: stamped.serverDigest }), 'a')).toBe(true);
    // a server re-pointed at another command or address digests differently: the old grant no longer matches
    expect(grants.has(scope({ serverDigest: '4e'.repeat(32) }), 'a')).toBe(false);
  });

  test('should remember nothing, and not offer "this tool", without a run id or a server digest', async () => {
    const noRun = rig();
    noRun.answer = 'tool';
    noRun.runId = undefined;
    await start(noRun);
    await noRun.bridge.receive(request(2, 'tools/call', { name: 'a' }));
    await noRun.bridge.receive(request(3, 'tools/call', { name: 'a' }));
    expect(noRun.asked.length).toBe(2);
    expect(noRun.canRemember).toEqual([false, false]);

    const yes = rig();
    await start(yes);
    await yes.bridge.receive(request(2, 'tools/call', { name: 'a' }));
    expect(yes.canRemember).toEqual([true]);

    const noDigest = createMcpAppBridge({
      app: { ...APP, serverDigest: undefined },
      appName: 'Chart',
      askConsent: async (_request, options) => {
        expect(options.canRemember).toBe(false);
        return 'tool';
      },
      call: async () => ({}),
      confirmLink: async () => true,
      context: () => ({ locale: 'en', theme: 'light', width: 1 }),
      draft: () => undefined,
      ferretId: 'f',
      grants: noRun.grants,
      openLink: () => undefined,
      resize: () => undefined,
      runId: () => 'run-1',
    });
    noDigest.attach(() => undefined);
    await noDigest.receive(request(1, 'ui/initialize', {}));
    await noDigest.receive(note('ui/notifications/initialized'));
    await noDigest.receive(request(2, 'tools/call', { name: 'a' }));
    expect(noRun.grants.has(scope({ serverDigest: '' }), 'a')).toBe(false);
  });

  test('should deny, without a sheet, arguments over the readable cap and say so in a fixed sentence', async () => {
    const r = rig();
    await start(r);
    await r.bridge.receive(
      request(2, 'tools/call', { arguments: { a: 'x'.repeat(MCP_APP_LIMITS.argumentsReviewBytes) }, name: 'a' }),
    );
    expect(r.asked).toEqual([]);
    expect(r.calls).toEqual([]);
    expect(errorCode(r, 2)).toBe(-32000);
    expect((replyTo(r, 2)?.error as { message: string } | undefined)?.message).toContain('too large to review');
    // Just under the cap is asked.
    await r.bridge.receive(
      request(3, 'tools/call', { arguments: { a: 'x'.repeat(MCP_APP_LIMITS.argumentsReviewBytes - 100) }, name: 'a' }),
    );
    expect(r.asked.length).toBe(1);
  });

  test('should relay only fixed sentences when the daemon call fails — no route, no ferret id', async () => {
    const r = rig();
    await start(r);
    r.callFails = true;
    await r.bridge.receive(request(2, 'tools/call', { name: 'a' }));
    expect((replyTo(r, 2)?.error as { message: string } | undefined)?.message).toBe('The call failed.');
    await r.bridge.receive(request(3, 'resources/read', { uri: 'ui://chart/view' }));
    expect((replyTo(r, 3)?.error as { message: string } | undefined)?.message).toBe('The read failed.');
  });

  test('should not remember "once"', async () => {
    const r = rig();
    await start(r);
    await r.bridge.receive(request(2, 'tools/call', { name: 'a' }));
    await r.bridge.receive(request(3, 'tools/call', { name: 'a' }));
    expect(r.asked.length).toBe(2);
  });

  test('should ask one sheet at a time, even when two calls arrive together', async () => {
    let open = 0;
    let most = 0;
    const gate: (() => void)[] = [];
    const bridge = createMcpAppBridge({
      app: APP,
      appName: 'Chart',
      askConsent: () => {
        open += 1;
        most = Math.max(most, open);
        return new Promise<McpAppConsent>(resolve =>
          gate.push(() => {
            open -= 1;
            resolve('once');
          }),
        );
      },
      call: async () => ({}),
      confirmLink: async () => true,
      context: () => ({ locale: 'en', theme: 'light', width: 1 }),
      draft: () => undefined,
      ferretId: 'f',
      grants: new McpAppGrants(),
      openLink: () => undefined,
      resize: () => undefined,
    });
    const sent: Record<string, unknown>[] = [];
    bridge.attach(m => sent.push(m as Record<string, unknown>));
    await bridge.receive(request(1, 'ui/initialize', {}));
    await bridge.receive(note('ui/notifications/initialized'));
    const a = bridge.receive(request(2, 'tools/call', { name: 'a' }));
    const b = bridge.receive(request(3, 'tools/call', { name: 'b' }));
    await Promise.resolve();
    await Promise.resolve();
    expect(gate.length).toBe(1);
    gate[0]?.();
    await a;
    await Promise.resolve();
    await Promise.resolve();
    gate[1]?.();
    await b;
    expect(most).toBe(1);
  });

  test('should refuse arguments too large to show, a bad shape, and a result over the cap', async () => {
    const r = rig();
    await start(r);
    await r.bridge.receive(
      request(2, 'tools/call', { arguments: { a: 'x'.repeat(MCP_APP_LIMITS.argumentsBytes + 1) }, name: 'a' }),
    );
    expect(errorCode(r, 2)).toBe(-32602);
    await r.bridge.receive(request(3, 'tools/call', { arguments: [1], name: 'a' }));
    expect(errorCode(r, 3)).toBe(-32602);
    await r.bridge.receive(request(4, 'tools/call', { name: '' }));
    expect(errorCode(r, 4)).toBe(-32602);
    expect(r.asked).toEqual([]);
    r.callResult = { text: 'y'.repeat(MCP_APP_LIMITS.resultBytes + 1) };
    await r.bridge.receive(request(5, 'tools/call', { name: 'a' }));
    expect(errorCode(r, 5)).toBe(-32603);
  });

  test('should turn a failing daemon call into an error reply, and a slow one into a timeout', async () => {
    const r = rig({ callTimeoutMs: 20 });
    await start(r);
    r.callFails = true;
    await r.bridge.receive(request(2, 'tools/call', { name: 'a' }));
    expect(errorCode(r, 2)).toBe(-32603);

    const slow = createMcpAppBridge({
      app: APP,
      appName: 'Chart',
      askConsent: async () => 'once',
      call: () => new Promise(() => undefined),
      confirmLink: async () => true,
      context: () => ({ locale: 'en', theme: 'light', width: 1 }),
      draft: () => undefined,
      ferretId: 'f',
      grants: new McpAppGrants(),
      openLink: () => undefined,
      resize: () => undefined,
      timers: { callTimeoutMs: 20 },
    });
    const sent: Record<string, unknown>[] = [];
    slow.attach(m => sent.push(m as Record<string, unknown>));
    await slow.receive(request(1, 'ui/initialize', {}));
    await slow.receive(note('ui/notifications/initialized'));
    await slow.receive(request(2, 'tools/call', { name: 'a' }));
    expect((sent.find(m => m.id === 2)?.error as { message: string } | undefined)?.message).toContain('too long');
  });
});

describe('McpAppBridge size while a sheet is open', () => {
  test('should hold size-changed while a call sheet is open and apply the last one after the answer', async () => {
    const sizes: number[] = [];
    let answer: ((value: McpAppConsent) => void) | null = null;
    const bridge = createMcpAppBridge({
      app: APP,
      appName: 'Chart',
      askConsent: () => new Promise<McpAppConsent>(resolve => (answer = resolve)),
      call: async () => ({}),
      confirmLink: async () => true,
      context: () => ({ locale: 'en', theme: 'light', width: 1 }),
      draft: () => undefined,
      ferretId: 'f',
      grants: new McpAppGrants(),
      openLink: () => undefined,
      resize: height => sizes.push(height),
    });
    bridge.attach(() => undefined);
    await bridge.receive(request(1, 'ui/initialize', {}));
    await bridge.receive(note('ui/notifications/initialized'));
    await bridge.receive(note('ui/notifications/size-changed', { height: 100 }));
    expect(sizes).toEqual([100]);
    const pending = bridge.receive(request(2, 'tools/call', { name: 'a' }));
    await Promise.resolve();
    await Promise.resolve();
    await bridge.receive(note('ui/notifications/size-changed', { height: 600 }));
    await bridge.receive(note('ui/notifications/size-changed', { height: 700 }));
    expect(sizes).toEqual([100]);
    (answer as unknown as (value: McpAppConsent) => void)('deny');
    await pending;
    expect(sizes).toEqual([100, 700]);
  });

  test('should hold size-changed while a link sheet is open too', async () => {
    const sizes: number[] = [];
    let answer: ((value: boolean) => void) | null = null;
    const bridge = createMcpAppBridge({
      app: APP,
      appName: 'Chart',
      askConsent: async () => 'once',
      call: async () => ({}),
      confirmLink: () => new Promise<boolean>(resolve => (answer = resolve)),
      context: () => ({ locale: 'en', theme: 'light', width: 1 }),
      draft: () => undefined,
      ferretId: 'f',
      grants: new McpAppGrants(),
      openLink: () => undefined,
      resize: height => sizes.push(height),
    });
    bridge.attach(() => undefined);
    await bridge.receive(request(1, 'ui/initialize', {}));
    await bridge.receive(note('ui/notifications/initialized'));
    const pending = bridge.receive(request(2, 'ui/open-link', { url: 'https://example.com/' }));
    await Promise.resolve();
    await Promise.resolve();
    await bridge.receive(note('ui/notifications/size-changed', { height: 500 }));
    expect(sizes).toEqual([]);
    (answer as unknown as (value: boolean) => void)(false);
    await pending;
    expect(sizes).toEqual([500]);
  });
});

describe('McpAppBridge resources, messages, links and size', () => {
  test('should read only ui:// resources', async () => {
    const r = rig();
    await start(r);
    await r.bridge.receive(request(2, 'resources/read', { uri: 'file:///etc/passwd' }));
    await r.bridge.receive(request(3, 'resources/read', { uri: 'https://x.test/a' }));
    expect(errorCode(r, 2)).toBe(-32602);
    expect(errorCode(r, 3)).toBe(-32602);
    expect(r.calls).toEqual([]);
    await r.bridge.receive(request(4, 'resources/read', { uri: 'ui://chart/view' }));
    expect(r.calls).toEqual([{ method: 'resources/read', params: { uri: 'ui://chart/view' } }]);
  });

  test('should put ui/message in the composer as a labelled draft and send nothing', async () => {
    const r = rig();
    await start(r);
    await r.bridge.receive(request(2, 'ui/message', { content: { text: 'Show me Q3', type: 'text' }, role: 'user' }));
    expect(r.drafts).toEqual([{ from: 'Chart', text: 'Show me Q3' }]);
    expect(r.calls).toEqual([]);
    expect(replyTo(r, 2)?.result).toEqual({});
    // The official SDK sends an ARRAY of blocks; they join into one draft, and a non-text block is refused.
    await r.bridge.receive(
      request(4, 'ui/message', {
        content: [
          { text: 'one', type: 'text' },
          { text: 'two', type: 'text' },
        ],
        role: 'user',
      }),
    );
    expect(r.drafts.at(-1)).toEqual({ from: 'Chart', text: 'one\ntwo' });
    await r.bridge.receive(
      request(5, 'ui/message', { content: [{ data: 'x', mimeType: 'image/png', type: 'image' }], role: 'user' }),
    );
    expect(errorCode(r, 5)).toBe(-32602);
    await r.bridge.receive(request(3, 'ui/message', { content: { text: 'x', type: 'text' }, role: 'assistant' }));
    expect(errorCode(r, 3)).toBe(-32602);
    for (let i = 0; i < MCP_APP_LIMITS.draftsPerApp + 2; i += 1)
      await r.bridge.receive(request(10 + i, 'ui/message', { content: { text: 'again', type: 'text' }, role: 'user' }));
    expect(r.drafts.length).toBe(MCP_APP_LIMITS.draftsPerApp);
  });

  test('should open only confirmed https links, with the full address shown', async () => {
    const r = rig();
    await start(r);
    await r.bridge.receive(request(2, 'ui/open-link', { url: 'https://example.com/a?b=1#c' }));
    expect(r.links).toEqual(['https://example.com/a?b=1#c']);
    expect(r.opened).toEqual(['https://example.com/a?b=1#c']);
    r.yes = false;
    await r.bridge.receive(request(3, 'ui/open-link', { url: 'https://example.com/no' }));
    expect(r.opened.length).toBe(1);
    expect((replyTo(r, 3)?.error as { message: string } | undefined)?.message).toBe('Link opening denied by user');
    for (const [id, url] of [
      [4, 'http://example.com'],
      [5, 'javascript:alert(1)'],
      [6, 'data:text/html,hi'],
      [7, 'https://user:pw@example.com'],
      [8, 'nonsense'],
      [9, 'file:///etc/passwd'],
    ] as const) {
      await r.bridge.receive(request(id, 'ui/open-link', { url }));
      expect(errorCode(r, id)).toBe(-32602);
    }
    expect(r.links.length).toBe(2);
  });

  test('should clamp size-changed and ignore a bad one', async () => {
    const r = rig();
    await start(r);
    await r.bridge.receive(note('ui/notifications/size-changed', { height: 9_999_999, width: 5 }));
    await r.bridge.receive(note('ui/notifications/size-changed', { height: 1 }));
    await r.bridge.receive(note('ui/notifications/size-changed', { height: 'tall' }));
    await r.bridge.receive(note('ui/notifications/size-changed', { height: 400.4 }));
    expect(r.sizes).toEqual([MCP_APP_LIMITS.maxHeightPx, MCP_APP_LIMITS.minHeightPx, 400]);
  });
});

describe('McpAppBridge teardown and close', () => {
  test('should send ui/resource-teardown as a request and wait for the answer', async () => {
    const r = rig({ teardownMs: 5_000 });
    await start(r);
    const done = r.bridge.teardown('removed');
    const asked = r.sent.find(m => m.method === 'ui/resource-teardown');
    expect(asked?.params).toEqual({ reason: 'removed' });
    await r.bridge.receive({ id: asked?.id, jsonrpc: '2.0', result: {} });
    await done;
  });

  test('should hear only the answer once a teardown has begun, and start over after reset()', async () => {
    const r = rig({ teardownMs: 5_000 });
    await start(r);
    const done = r.bridge.teardown('removed');
    await r.bridge.receive(request(2, 'tools/call', { name: 'late' }));
    await r.bridge.receive(request(3, 'ui/message', { content: { text: 'late', type: 'text' }, role: 'user' }));
    expect(r.asked).toEqual([]);
    expect(r.drafts).toEqual([]);
    const asked = r.sent.find(m => m.method === 'ui/resource-teardown');
    await r.bridge.receive({ id: asked?.id, jsonrpc: '2.0', result: {} });
    await done;
    // A remount: a new app instance, a new handshake, the same arguments sent again.
    r.bridge.setToolInput({ a: 1 });
    r.bridge.reset();
    r.bridge.attach(message => r.sent.push(message as Record<string, unknown>));
    const before = r.sent.length;
    await r.bridge.receive(request(1, 'ui/initialize', {}));
    expect(r.bridge.ready).toBe(false);
    await r.bridge.receive(note('ui/notifications/initialized'));
    expect(r.sent.slice(before).map(m => m.method)).toEqual([undefined, 'ui/notifications/tool-input']);
  });

  test('should stop waiting after the teardown window', async () => {
    const r = rig({ teardownMs: 10 });
    await start(r);
    // The app never answers; the 10 ms window ends the wait, so this resolves (a hang would time the test out).
    await r.bridge.teardown('x');
    expect(r.sent.some(m => m.method === 'ui/resource-teardown')).toBe(true);
  });

  test('should send nothing and answer nothing once closed', async () => {
    const r = rig();
    await start(r);
    r.bridge.close();
    const before = r.sent.length;
    await r.bridge.receive(request(2, 'ping'));
    r.bridge.setToolResult('late', false);
    expect(r.sent.length).toBe(before);
    expect(r.asked).toEqual([]);
  });

  test('should refuse a call whose sheet was dismissed by closing', async () => {
    const r = rig();
    const bridge = createMcpAppBridge({
      app: APP,
      appName: 'Chart',
      askConsent: () => Promise.resolve('deny'),
      call: async () => ({}),
      confirmLink: async () => false,
      context: () => ({ locale: 'en', theme: 'light', width: 1 }),
      draft: () => undefined,
      ferretId: 'f',
      grants: r.grants,
      openLink: () => undefined,
      resize: () => undefined,
    });
    bridge.attach(() => undefined);
    await bridge.receive(request(1, 'ui/initialize', {}));
    await bridge.receive(note('ui/notifications/initialized'));
    bridge.close();
    await bridge.receive(request(2, 'tools/call', { name: 'a' }));
    expect(r.calls).toEqual([]);
  });
});

describe('McpAppBridge edges', () => {
  test('should refuse a malformed ui/initialize, an over-long draft and a notification it does not know', async () => {
    const refused: string[] = [];
    const sent: Record<string, unknown>[] = [];
    const bridge = createMcpAppBridge({
      app: APP,
      appName: 'Chart',
      askConsent: async () => 'once',
      call: async () => ({}),
      confirmLink: async () => true,
      context: () => ({ locale: 'en', theme: 'light', width: 1 }),
      draft: () => undefined,
      ferretId: 'f',
      grants: new McpAppGrants(),
      onRefused: method => refused.push(method),
      openLink: () => undefined,
      resize: () => undefined,
    });
    bridge.attach(m => sent.push(m as Record<string, unknown>));
    await bridge.receive(request(1, 'ui/initialize', 'nope'));
    expect((sent[0]?.error as { code: number } | undefined)?.code).toBe(-32602);
    await bridge.receive(request(2, 'ui/initialize', {}));
    await bridge.receive(note('ui/notifications/initialized'));
    await bridge.receive(note('ui/notifications/not-a-thing'));
    expect(refused).toEqual(['ui/notifications/not-a-thing']);
    const half = { text: 'x'.repeat(5_000), type: 'text' };
    await bridge.receive(request(3, 'ui/message', { content: [half, half], role: 'user' }));
    expect((sent.find(m => m.id === 3)?.error as { message: string } | undefined)?.message).toContain('too long');
  });

  test('should tell a running app the theme changed, and ignore a theme change before it is ready', async () => {
    const r = rig();
    r.bridge.setTheme('light');
    expect(r.sent).toEqual([]);
    await start(r);
    r.bridge.setTheme('light');
    expect(r.sent.at(-1)).toEqual({
      jsonrpc: '2.0',
      method: 'ui/notifications/host-context-changed',
      params: { theme: 'light' },
    });
  });

  test('should survive a port that throws when it is posted to', async () => {
    const r = rig();
    r.bridge.attach(() => {
      throw new Error('port closed');
    });
    await r.bridge.receive(request(1, 'ping'));
    expect(r.sent).toEqual([]);
  });

  test('should measure a value that cannot be serialised as unmeasurable', () => {
    const cycle: Record<string, unknown> = {};
    cycle.self = cycle;
    expect(jsonBytes(cycle)).toBeNull();
    expect(jsonBytes(undefined)).toBe(0);
    expect(jsonBytes({ a: 1 })).toBe(7);
  });

  test('should read only exact shell messages', () => {
    expect(parseMcpAppShellMessage('x')).toBeNull();
    expect(parseMcpAppShellMessage([])).toBeNull();
    expect(parseMcpAppShellMessage({ kind: 'beat' })).toEqual({ kind: 'beat' });
    expect(parseMcpAppShellMessage({ extra: 1, kind: 'beat' })).toBeNull();
    expect(parseMcpAppShellMessage({ kind: 'rpc', message: { a: 1 } })).toEqual({ kind: 'rpc', message: { a: 1 } });
    expect(parseMcpAppShellMessage({ kind: 'rpc' })).toBeNull();
    expect(parseMcpAppShellMessage({ kind: 'error', message: 'e'.repeat(500) })).toEqual({
      kind: 'error',
      message: 'e'.repeat(240),
    });
    expect(parseMcpAppShellMessage({ kind: 'error', message: 5 })).toBeNull();
    expect(parseMcpAppShellMessage({ kind: 'mystery' })).toBeNull();
  });
});
