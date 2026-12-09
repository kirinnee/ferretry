/**
 * THE VOICE HOST'S BULK LANE: a thread of its own that hashes model files and writes downloads (`bulk-ops.ts`), so that work
 * never waits on, or makes late, a real-time call (voice detection, a decode, a spoken line), which run on their own threads.
 * It is a declared worker program of the plugin, so a compiled `fyd` embeds it and `fyd --check` proves it is there.
 *
 * A failure says what failed and never a path. Started on its own (`fyd --check`) it answers a probe and does nothing else.
 */
import { BulkError, hashFile, Puts } from './bulk-ops.ts';
import type { BulkRequest, HostReply } from '../lib/host/protocol.ts';

declare const self: {
  onmessage: ((event: { readonly data: BulkRequest }) => void) | null;
  postMessage(reply: HostReply | { readonly probe: true; readonly ok: true }): void;
};

const puts = new Puts();

async function answer(request: BulkRequest): Promise<HostReply> {
  switch (request.kind) {
    case 'bulk.hash':
      return { id: request.id, ok: true, ...(await hashFile(request)) };
    case 'bulk.put.begin':
      await puts.begin(request.id, request);
      return { id: request.id, ok: true, kind: 'bulk.put.begin', put: request.id };
    case 'bulk.put.chunk':
      await puts.chunk(request.put, request.data);
      return { id: request.id, ok: true, kind: 'bulk.put.chunk' };
    case 'bulk.put.end':
      return { id: request.id, ok: true, kind: 'bulk.put.end', identity: await puts.end(request.put) };
    case 'bulk.put.abort':
      await puts.abort(request.put);
      return { id: request.id, ok: true, kind: 'bulk.put.abort' };
  }
}

self.onmessage = event => {
  const request = event.data;
  if ((request as { probe?: unknown }).probe === true) {
    self.postMessage({ probe: true, ok: true });
    return;
  }
  void answer(request).then(
    reply => self.postMessage(reply),
    (error: unknown) =>
      self.postMessage({
        id: request.id,
        ok: false,
        sentence:
          error instanceof BulkError ? error.message : 'A speech file could not be read or saved on this machine.',
      }),
  );
};
