/** A transparent loopback CDP wire: count actual Chrome shots and pause their replies to exercise real races. No production hooks. */
export async function cdpTap(port: number) {
  const version = (await (await fetch(`http://127.0.0.1:${String(port)}/json/version`)).json()) as {
    webSocketDebuggerUrl: string;
  };
  type Peer = { send(data: string): unknown; close(): unknown };
  const peers = new Set<Peer>();
  const delays = new Set<ReturnType<typeof setTimeout>>();
  const state: {
    delayNativeMs?: number;
    shots: number;
    onShot?: (stage: 'before' | 'after', index: number) => Promise<void>;
    /** When set, every shot start, shot end and screencast frame is appended with the wall time it crossed the wire (and the frame's own render time). */
    trace?: Array<{ kind: 'shot-start' | 'shot-end' | 'frame'; at: number; rendered?: number }>;
  } = { shots: 0 };
  const server = Bun.serve<{ upstream: WebSocket; queued: string[]; shots: Map<number, number> }>({
    hostname: '127.0.0.1',
    port: 0,
    fetch: (request, server) => {
      const upstream = new WebSocket(version.webSocketDebuggerUrl);
      const data = { upstream, queued: [] as string[], shots: new Map<number, number>() };
      if (server.upgrade(request, { data })) return;
      upstream.close();
      return new Response('CDP websocket only', { status: 400 });
    },
    websocket: {
      open: socket => {
        peers.add(socket);
        peers.add(socket.data.upstream);
        socket.data.upstream.onopen = () => {
          for (const value of socket.data.queued) socket.data.upstream.send(value);
          socket.data.queued.length = 0;
        };
        socket.data.upstream.onmessage = event => {
          const text = String(event.data);
          const response = JSON.parse(text) as {
            id?: number;
            method?: string;
            params?: { metadata?: { timestamp?: number } };
          };
          if (response.method === 'Page.screencastFrame')
            state.trace?.push({
              kind: 'frame',
              at: Date.now(),
              ...(typeof response.params?.metadata?.timestamp === 'number'
                ? { rendered: response.params.metadata.timestamp * 1000 }
                : {}),
            });
          if (response.id !== undefined && socket.data.shots.has(response.id))
            state.trace?.push({ kind: 'shot-end', at: Date.now() });
          if (response.method === 'Page.screencastFrame' && state.delayNativeMs) {
            const timer = setTimeout(() => {
              delays.delete(timer);
              socket.send(text);
            }, state.delayNativeMs);
            delays.add(timer);
            return;
          }
          const index = response.id === undefined ? undefined : socket.data.shots.get(response.id);
          if (index === undefined) {
            socket.send(text);
            return;
          }
          socket.data.shots.delete(response.id as number);
          void (async () => {
            await state.onShot?.('after', index);
            socket.send(text);
          })();
        };
        socket.data.upstream.onclose = () => socket.close();
      },
      message: (socket, bytes) => {
        const text = String(bytes);
        const request = JSON.parse(text) as { id: number; method?: string };
        const forward = () => {
          if (socket.data.upstream.readyState === WebSocket.OPEN) socket.data.upstream.send(text);
          else socket.data.queued.push(text);
        };
        if (request.method !== 'Page.captureScreenshot') {
          forward();
          return;
        }
        state.shots += 1;
        state.trace?.push({ kind: 'shot-start', at: Date.now() });
        const index = state.shots;
        socket.data.shots.set(request.id, index);
        void (async () => {
          await state.onShot?.('before', index);
          forward();
        })();
      },
      close: socket => {
        socket.data.upstream.close();
        peers.delete(socket);
        peers.delete(socket.data.upstream);
      },
    },
  });
  return {
    state,
    endpoint: `ws://127.0.0.1:${String(server.port)}/cdp`,
    close: () => {
      for (const timer of delays) clearTimeout(timer);
      for (const peer of peers) peer.close();
      server.stop(true);
    },
  };
}
