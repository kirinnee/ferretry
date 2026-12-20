import { expect, test } from 'bun:test';
import type { PluginClient, PluginSocketListeners } from '@ferretry/kernel/manifest';
import type { CompiledAccess } from '../../../src/loading/compiled-access.ts';
import { DaemonWall, type FetchedPluginPort, type FrameHandlers } from '../../../src/loading/wall.ts';
import type { ToFrame } from '../../../src/loading/wall-wire.ts';

const handlers: FrameHandlers = {
  onDescribed: () => undefined,
  onFailed: () => undefined,
  onRendered: () => undefined,
  onBeat: () => undefined,
  onError: () => undefined,
  onResize: () => undefined,
};
const settle = () => new Promise(resolve => setTimeout(resolve, 0));
const SOCKET = 'GET /v1/board/live';
const ROUTE = 'GET /v1/board/:id';

interface Raw {
  readonly listeners: PluginSocketListeners;
  readonly sent: (string | Uint8Array)[];
  readonly closed: unknown[][];
}

/** One wall, one gate, one compiled client whose answers, revision and socket ends the test controls. */
function rig() {
  let revision = 'one';
  let present = true;
  let clock = 0;
  const calls: { key: string; init: Parameters<PluginClient['call']>[1] }[] = [];
  const rawRequests: Parameters<FetchedPluginPort['request']>[1][] = [];
  const holds: (() => void)[] = [];
  const raws: Raw[] = [];
  const hold = (): Promise<void> => new Promise(resolve => holds.push(resolve));
  let waiting = false;
  const client: PluginClient = {
    call: async <T>() => null as T,
    callWithStatus: async <T>(key: string, init?: Parameters<PluginClient['call']>[1]) => {
      calls.push({ key, init });
      if (waiting) await hold();
      return { status: 200, body: { secret: 'body' } as T };
    },
    conditional: async () => {
      if (waiting) await hold();
      return { status: 200, etag: 'e', body: { secret: 'conditional' } };
    },
    subscribe: () => () => undefined,
    socket: (_key, _params, listeners) => {
      const raw: Raw = { listeners, sent: [], closed: [] };
      raws.push(raw);
      return { send: frame => raw.sent.push(frame), close: (...args) => raw.closed.push(args) };
    },
  };
  const access = (): CompiledAccess | undefined =>
    present
      ? {
          client,
          routes: new Set([ROUTE]),
          sockets: new Set([SOCKET]),
          events: new Map(),
          revision,
        }
      : undefined;
  const wall = new DaemonWall(
    'd',
    {
      request: async (_plugin, request) => {
        rawRequests.push(request);
        return { status: 200, body: null };
      },
      listen: () => () => undefined,
    },
    access,
    () => 'This app does not know board 2. Update the app.',
    () => clock,
  );
  const sent: ToFrame[] = [];
  const gate = wall.open('board', message => sent.push(message), handlers);
  const open = (id: number, params: Record<string, string> = {}) =>
    gate.receive({ kind: 'socket-open', id, key: SOCKET, params });
  return {
    wall,
    gate,
    sent,
    calls,
    rawRequests,
    raws,
    open,
    holdAnswers: () => {
      waiting = true;
    },
    release: () => {
      for (const done of holds.splice(0)) done();
    },
    revoke: (next?: string) => {
      if (next === undefined) present = false;
      else revision = next;
      wall.revalidate();
    },
    moveRevisionQuietly: (next: string) => {
      revision = next;
    },
    tick: (ms: number) => {
      clock += ms;
    },
    closes: () => sent.filter(message => message.kind === 'socket' && message.event === 'close'),
    responses: () => sent.filter(message => message.kind === 'response'),
  };
}

test('FINDING 4: a frame never supplies a read as a person press, whatever quiet flag it sends', async () => {
  const s = rig();
  s.gate.receive({ kind: 'request', id: 1, method: 'GET', path: '/v1/board/x', quiet: false });
  s.gate.receive({ kind: 'request', id: 2, method: 'GET', path: '/v1/board/x' });
  s.gate.receive({ kind: 'request', id: 3, method: 'GET', path: '/x', route: ROUTE, params: {}, quiet: false });
  s.gate.receive({ kind: 'request', id: 4, method: 'GET', path: '/x', route: ROUTE, params: {} });
  await settle();
  expect(s.rawRequests.map(request => request.quiet)).toEqual([true, true]);
  expect(s.calls.map(call => call.init?.quiet)).toEqual([true, true]);
  s.gate.close();
});

test('FINDING 1: an answer that arrives after the access was revoked is replaced by the refusal, and the call is aborted', async () => {
  const s = rig();
  s.holdAnswers();
  s.gate.receive({ kind: 'request', id: 1, method: 'GET', path: '/x', route: ROUTE, params: {} });
  s.gate.receive({ kind: 'request', id: 2, method: 'GET', path: '/x', route: ROUTE, params: {}, conditional: {} });
  await settle();
  s.revoke();
  expect(s.calls[0]?.init?.signal?.aborted).toBe(true);
  s.release();
  await settle();
  const bodies = JSON.stringify(s.responses());
  expect(bodies).not.toContain('secret');
  expect(s.responses()).toHaveLength(2);
  expect(bodies).toContain('compiled_plugin_refused');
});

test('FINDING 1: a gate is bound to the plugin revision it was admitted for', async () => {
  const s = rig();
  s.revoke('two');
  s.gate.receive({ kind: 'request', id: 1, method: 'GET', path: '/x', route: ROUTE, params: {} });
  await settle();
  expect(s.calls).toHaveLength(0);
  expect(JSON.stringify(s.responses())).toContain('compiled_plugin_refused');
});

test('FINDING 1: revoking closes the gate sockets and tells the frame why', () => {
  const s = rig();
  s.open(1);
  s.revoke();
  expect(s.raws[0]?.closed).toHaveLength(1);
  expect(JSON.stringify(s.closes())).toContain('Update the app');
});

test('FINDING 2: a closed socket keeps its slot until its stream really ended', () => {
  const s = rig();
  for (const id of [1, 2, 3, 4]) s.open(id);
  s.gate.receive({ kind: 'socket-close', id: 1 });
  s.open(5);
  expect(s.raws).toHaveLength(4);
  expect(s.closes()).toHaveLength(1);
  // The old stream's late frames belong to a socket the frame already closed.
  const before = s.sent.length;
  s.raws[0]?.listeners.onFrame('late');
  expect(s.sent).toHaveLength(before);
  s.raws[0]?.listeners.onClose('gone');
  expect(s.sent).toHaveLength(before);
  s.open(6);
  expect(s.raws).toHaveLength(5);
});

test('FINDING 2: a stale socket callback never reaches a replacement that took its id', () => {
  const s = rig();
  s.open(1);
  s.gate.receive({ kind: 'socket-close', id: 1 });
  s.raws[0]?.listeners.onClose('ended');
  s.open(1);
  const before = s.sent.length;
  s.raws[0]?.listeners.onFrame('from the old stream');
  s.raws[0]?.listeners.onClose('old close');
  expect(s.sent).toHaveLength(before);
  s.raws[1]?.listeners.onFrame('from the new one');
  expect(s.sent.at(-1)).toMatchObject({ kind: 'socket', id: 1, event: 'frame', frame: 'from the new one' });
});

test('FINDING 3: a socket frame is counted in bytes, not characters', () => {
  const s = rig();
  s.open(1);
  // 400 000 three-byte characters are under a million characters and over a MiB.
  s.gate.receive({ kind: 'socket-send', id: 1, frame: '€'.repeat(400_000) });
  s.gate.receive({ kind: 'socket-send', id: 1, frame: 'fine' });
  expect(s.raws[0]?.sent).toEqual(['fine']);
});

test('FINDING 3: params, query and headers share one budget, and a request body is counted in bytes', async () => {
  const s = rig();
  const many = Object.fromEntries(Array.from({ length: 12 }, (_, index) => [`key${index}`, 'x'.repeat(2_000)]));
  s.open(1, many);
  expect(s.raws).toHaveLength(0);
  expect(JSON.stringify(s.closes())).toContain('too large');
  s.gate.receive({ kind: 'request', id: 5, method: 'GET', path: '/x', route: ROUTE, params: many });
  s.gate.receive({ kind: 'request', id: 6, method: 'POST', path: '/v1/board/x', body: { text: '€'.repeat(400_000) } });
  await settle();
  expect(s.calls).toHaveLength(0);
  expect(s.rawRequests).toHaveLength(0);
  expect(s.responses()).toHaveLength(2);
});

test('FINDING 3: a socket that writes faster than the fixed limit is closed alone, with a named reason', () => {
  const s = rig();
  s.open(1);
  s.open(2);
  for (let index = 0; index < 40; index += 1) s.gate.receive({ kind: 'socket-send', id: 1, frame: 'tick' });
  expect(s.raws[0]?.sent.length).toBeLessThanOrEqual(32);
  expect(s.raws[0]?.closed).toEqual([[1008, 'write_limit']]);
  expect(JSON.stringify(s.closes())).toContain('wrote faster');
  s.gate.receive({ kind: 'socket-send', id: 2, frame: 'ok' });
  expect(s.raws[1]?.sent).toEqual(['ok']);
  // The window rolls: after a second the same socket id is free to be used by a new stream once confirmed ended.
  s.tick(2_000);
  s.raws[0]?.listeners.onClose('ended');
  s.open(3);
  s.gate.receive({ kind: 'socket-send', id: 3, frame: 'again' });
  expect(s.raws[2]?.sent).toEqual(['again']);
});

test('FINDING 1: a read that answers after the revision moved on, with no revalidation yet, is still refused', async () => {
  const s = rig();
  s.holdAnswers();
  s.gate.receive({ kind: 'request', id: 1, method: 'GET', path: '/x', route: ROUTE, params: {}, conditional: {} });
  await settle();
  s.moveRevisionQuietly('two');
  s.release();
  await settle();
  expect(JSON.stringify(s.responses())).not.toContain('secret');
  expect(JSON.stringify(s.responses())).toContain('compiled_plugin_refused');
});
