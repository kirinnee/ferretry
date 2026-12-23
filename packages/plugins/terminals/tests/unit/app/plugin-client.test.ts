import { describe, expect, it } from 'bun:test';
import type { PluginClient, PluginSocketListeners } from '@ferretry/kernel/manifest';
import type { TerminalDeckHost } from '../../../app/components/session-terminal-deck.tsx';
import { pluginTerminalDeckDependencies, STREAM_DROPPED_CODE } from '../../../app/lib/plugin-client.ts';
import { daemonConnection, daemonSessionScope } from '../../../app/shell.ts';
import { TerminalChanged } from '../../../contract/index.ts';
import { shouldReopenTerminalStream } from '../../../app/lib/terminal-co-control.ts';
import { terminalListing, terminalView } from '../../support/app/terminal-deck.ts';

const TERMINAL = '7f0d2c5e0a1b';

const HOST: TerminalDeckHost = {
  loadXterm: async () => {
    throw new Error('not in a unit test');
  },
  watchTheme: () => () => undefined,
  confirmLink: () => true,
  writeClipboard: async () => undefined,
};

function recording(reply: (route: string) => unknown) {
  const calls: { route: string; init?: unknown }[] = [];
  const client: PluginClient = {
    call: async <Answer>(route: string, init?: unknown): Promise<Answer> => {
      calls.push(init === undefined ? { route } : { route, init });
      return reply(route) as Answer;
    },
    subscribe: () => () => undefined,
  };
  return { calls, client };
}

const DAEMON = daemonConnection('d');
const scope = daemonSessionScope(DAEMON, 'wren');
const WREN_LISTING = terminalListing([terminalView(TERMINAL, {}, 'wren')], 'wren');

describe('pluginTerminalDeckDependencies', () => {
  it('tells the deck a shell of its own ferret ended, and nothing else the daemon says about terminals', () => {
    let deliver: (payload: unknown) => void = () => undefined;
    let stopped = 0;
    const client: PluginClient = {
      call: async () => undefined as never,
      subscribe: ((event: { name: string }, listener: (payload: unknown) => void) => {
        expect(event.name).toBe(TerminalChanged.name);
        deliver = listener;
        return () => {
          stopped += 1;
        };
      }) as PluginClient['subscribe'],
    };
    const heard: string[] = [];
    const stop = pluginTerminalDeckDependencies(client, HOST).onTerminalEnded?.(DAEMON, scope, id => heard.push(id));

    deliver({ ferret: 'wren', terminal: TERMINAL, change: 'closed' });
    deliver({ ferret: 'other', terminal: '0a0b0c0d0e0f', change: 'closed' });
    deliver({ ferret: 'wren', terminal: '1a1b1c1d1e1f', change: 'opened' });
    deliver({ ferret: 'wren', terminal: '2a2b2c2d2e2f', change: 'taken-over' });
    expect(heard).toEqual([TERMINAL]);

    stop?.();
    expect(stopped).toBe(1);
  });

  it('lists a ferret’s terminals by the manifest route key, parsing the answer', async () => {
    const { calls, client } = recording(() => WREN_LISTING);
    const deps = pluginTerminalDeckDependencies(client, HOST);

    expect(await deps.list(DAEMON, scope)).toEqual(WREN_LISTING);
    expect(calls).toEqual([
      { route: 'GET /v1/ferrets/:ferretId/terminals', init: { params: { ferretId: 'wren' }, quiet: true } },
    ]);
  });

  it('renames and closes one terminal by its parsed id', async () => {
    const { calls, client } = recording(route =>
      route.startsWith('PATCH') ? terminalView(TERMINAL, { title: 'build' }, 'wren') : { closed: true },
    );
    const deps = pluginTerminalDeckDependencies(client, HOST);

    await deps.rename(DAEMON, scope, TERMINAL, 'build');
    await expect(deps.close(DAEMON, scope, 'not an id')).rejects.toThrow();
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      route: 'PATCH /v1/ferrets/:ferretId/terminals/:terminalId',
      init: { params: { ferretId: 'wren', terminalId: TERMINAL }, body: { title: 'build' } },
    });
  });

  const HANDLERS = (seen: { bytes: Uint8Array[]; closed: [number, string][]; opened: number }) => ({
    onOpen: () => (seen.opened += 1),
    onBytes: (bytes: Uint8Array) => seen.bytes.push(bytes),
    onClosed: (code: number, reason: string) => seen.closed.push([code, reason]),
    onRefused: () => undefined,
  });

  /** A shell client whose one socket hands the test its listeners, and records what was sent and how it was closed. */
  const streaming = () => {
    const sent: (string | Uint8Array)[] = [];
    const left: { code?: number; reason?: string }[] = [];
    const opened: { key: string; params: Readonly<Record<string, string>> }[] = [];
    const heard: { listeners?: PluginSocketListeners } = {};
    const client: PluginClient = {
      call: async () => undefined as never,
      subscribe: () => () => undefined,
      socket: (key, params, given) => {
        opened.push({ key, params });
        heard.listeners = given;
        return { send: frame => sent.push(frame), close: (code, reason) => left.push({ code, reason }) };
      },
    };
    return { client, sent, left, opened, heard };
  };

  it('streams over the shell socket: bytes reach the pane, text frames are dropped, a drop is retried', async () => {
    const seen: { bytes: Uint8Array[]; closed: [number, string][]; opened: number } = {
      bytes: [],
      closed: [],
      opened: 0,
    };
    const { client, sent, opened, heard } = streaming();
    const deps = pluginTerminalDeckDependencies(client, HOST);

    const stream = await deps.attach(DAEMON, scope, TERMINAL, HANDLERS(seen));
    // Not open until the daemon accepts the stream: a frame sent before is dropped.
    expect(seen.opened).toBe(0);
    heard.listeners?.onOpen?.();
    heard.listeners?.onFrame(new Uint8Array([104, 105]));
    heard.listeners?.onFrame('{"daemon":"json"}');
    stream.control('{"type":"resize","cols":80,"rows":24}');
    heard.listeners?.onClose('carrier lost');

    expect(opened).toEqual([
      {
        key: 'GET /v1/ferrets/:ferretId/terminals/:terminalId/stream',
        params: { ferretId: 'wren', terminalId: TERMINAL },
      },
    ]);
    expect(seen.opened).toBe(1);
    expect(seen.bytes).toEqual([new Uint8Array([104, 105])]);
    expect(sent).toEqual(['{"type":"resize","cols":80,"rows":24}']);
    expect(seen.closed).toEqual([[STREAM_DROPPED_CODE, 'carrier lost']]);
    expect(shouldReopenTerminalStream(STREAM_DROPPED_CODE)).toBe(true);
  });

  for (const code of [1008, 1009]) {
    it(`a close with the daemon's ${code} reaches the deck as that code, which is final`, async () => {
      const seen: { bytes: Uint8Array[]; closed: [number, string][]; opened: number } = {
        bytes: [],
        closed: [],
        opened: 0,
      };
      const { client, heard } = streaming();
      await pluginTerminalDeckDependencies(client, HOST).attach(DAEMON, scope, TERMINAL, HANDLERS(seen));

      heard.listeners?.onOpen?.();
      heard.listeners?.onClose('policy violation', code);

      expect(seen.closed).toEqual([[code, 'policy violation']]);
      expect(shouldReopenTerminalStream(seen.closed[0]?.[0] ?? 0)).toBe(false);
    });
  }

  it('leaves with the code and reason the deck gives, so a deliberate leave is never spelled as a drop', async () => {
    const seen = { bytes: [], closed: [], opened: 0 };
    const { client, left } = streaming();
    const stream = await pluginTerminalDeckDependencies(client, HOST).attach(DAEMON, scope, TERMINAL, HANDLERS(seen));

    stream.close(1000, 'terminal tab detached');

    expect(left).toEqual([{ code: 1000, reason: 'terminal tab detached' }]);
  });

  it('refuses to stream through a client that has no sockets', async () => {
    const { client } = recording(() => undefined);
    const deps = pluginTerminalDeckDependencies(client, HOST);

    await expect(
      deps.attach(DAEMON, scope, TERMINAL, { onOpen() {}, onBytes() {}, onClosed() {}, onRefused() {} }),
    ).rejects.toThrow('cannot open a terminal stream');
  });
});

describe('pluginTerminalDeckDependencies: a shell opening', () => {
  it('tells the deck a shell of its own ferret opened, and nothing else the daemon says about terminals', () => {
    let deliver: (payload: unknown) => void = () => undefined;
    const client: PluginClient = {
      call: async () => undefined as never,
      subscribe: ((_event: unknown, listener: (payload: unknown) => void) => {
        deliver = listener;
        return () => undefined;
      }) as PluginClient['subscribe'],
    };
    const heard: string[] = [];
    pluginTerminalDeckDependencies(client, HOST).onTerminalOpened?.(DAEMON, scope, id => heard.push(id));
    deliver({ ferret: 'wren', terminal: TERMINAL, change: 'opened' });
    deliver({ ferret: 'other', terminal: '0a0b0c0d0e0f', change: 'opened' });
    deliver({ ferret: 'wren', terminal: '1a1b1c1d1e1f', change: 'closed' });
    expect(heard).toEqual([TERMINAL]);
  });
});
