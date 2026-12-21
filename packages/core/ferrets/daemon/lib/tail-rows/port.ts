/**
 * The worker thread's whole program: answer each request the main thread posts, in order, and say so. It never throws to the
 * thread's edge (the server turns every failure into an answer), and a request that is not one is ignored.
 */
import type { RowsReply, RowsRequest, RowsServer } from './serve.ts';

/** The slice of a worker's global scope this uses. */
export interface RowsScope {
  onmessage: ((event: { readonly data: unknown }) => void) | null;
  postMessage(message: unknown): void;
}

const isRequest = (value: unknown): value is RowsRequest => {
  if (typeof value !== 'object' || value === null) return false;
  const request = value as Record<string, unknown>;
  return (
    typeof request.id === 'number' &&
    typeof request.key === 'string' &&
    ['version', 'poll', 'close'].includes(request.op as string)
  );
};

/** Serves `server` on `scope`. A load probe (`fyd --check`) is answered and nothing else is opened. */
export function serveRows(scope: RowsScope, server: RowsServer, probe: boolean): void {
  scope.onmessage = event => {
    const data = event.data;
    if (probe) {
      if ((data as { probe?: unknown } | null)?.probe === true) scope.postMessage({ probe: true });
      return;
    }
    if (!isRequest(data)) return;
    const reply: RowsReply = server.handle(data);
    scope.postMessage(reply);
  };
}
