import type { workerMachine } from './worker-machine.ts';

/**
 * The machine's real rendezvous, served on 127.0.0.1 for a worker that is a PROCESS: every frame of the program's WebSocket goes to the
 * rendezvous and back, nothing is changed on the way. `relay-preload.ts` points the program at `port`.
 */
export function servedRelay(machine: Awaited<ReturnType<typeof workerMachine>>): {
  readonly port: number;
  readonly stop: () => void;
} {
  type Adapted = ReturnType<typeof machine.bridge.openSocket>;
  const server = Bun.serve<{ path: string; adapted?: Adapted }>({
    hostname: '127.0.0.1',
    port: 0,
    fetch: (request, bun) =>
      bun.upgrade(request, { data: { path: new URL(request.url).pathname } })
        ? undefined
        : new Response('no', { status: 400 }),
    websocket: {
      open: ws => {
        const adapted = machine.bridge.openSocket(`https://relay.example${ws.data.path}`);
        ws.data.adapted = adapted;
        adapted.onmessage = event => ws.send(new Uint8Array(event.data as ArrayBuffer));
        adapted.onclose = event => ws.close(event.code >= 1000 && event.code < 5000 ? event.code : 1011, event.reason);
      },
      message: (ws, message) => {
        // The edge answers a ping itself; no other text is part of the protocol.
        if (typeof message === 'string') return void (message === 'fy-ping' && ws.send('fy-pong'));
        const bytes = message;
        ws.data.adapted?.send(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
      },
      close: ws => ws.data.adapted?.close(),
    },
  });
  if (server.port === undefined) throw new Error('the served relay has no port');
  return { port: server.port, stop: () => void server.stop(true) };
}
