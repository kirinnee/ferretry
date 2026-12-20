import type { ApiRequest, SessionPrincipal, SyncSource } from '@ferretry/kernel/contract';
import type { CallContext } from '../../../../core/kernel/contract/route.ts';
import type { SocketDownstream } from '../../../../core/kernel/contract/socket.ts';
import { syncAccept } from '../../../../core/kernel/host/sync/lib/socket.ts';

export const LOCAL = { kind: 'local', privileged: false } as ApiRequest['arrival'];

export const deviceRequest = (kind: SessionPrincipal['kind'] = 'device'): ApiRequest =>
  ({
    method: 'GET',
    path: '/v1/sync',
    arrival: { kind: 'carried' },
    principal: { kind },
  }) as unknown as ApiRequest;

/** The kernel's socket, written to by the real handler: it keeps every frame so a test can read what a device was told. */
export class Wire implements SocketDownstream {
  readonly frames: Record<string, unknown>[] = [];
  send(frame: string | Uint8Array, permit?: () => boolean, onDenied?: () => void): number | undefined {
    if (permit !== undefined && !permit()) {
      onDenied?.();
      return 0;
    }
    this.frames.push(JSON.parse(typeof frame === 'string' ? frame : new TextDecoder().decode(frame)));
    return 1;
  }
  close(): void {}
  bufferedBytes(): number {
    return 0;
  }
  of(t: string): Record<string, unknown>[] {
    return this.frames.filter(frame => frame.t === t);
  }
  /** The ids of the rows the device holds after reading every frame, the way a device applies them. */
  rows(): string[] {
    const held: string[] = [];
    for (const frame of this.frames) {
      if (frame.t === 'sync-reset')
        held.splice(0, held.length, ...(frame.snapshot as { id: string }[]).map(row => row.id));
      if (frame.t === 'sync-change') {
        const change = frame.change as { op: string; items: { id: string }[] };
        for (const item of change.items) held.push(item.id);
      }
    }
    return held;
  }
}

/** A device's connection to the kernel's REAL `/v1/sync` handler over `items`, and a way to ask the socket to recheck its grants. */
export function syncSocket(items: readonly { readonly item: SyncSource }[], object: string) {
  const rechecks = new Set<() => void>();
  const connect = async (request: ApiRequest = deviceRequest()) => {
    const wire = new Wire();
    const accept = syncAccept({
      sources: () => items.map(each => each.item),
      rechecks: listener => {
        rechecks.add(listener);
        return () => rechecks.delete(listener);
      },
    });
    const handler = await (await accept({ request } as unknown as CallContext))(wire);
    await handler.open();
    return {
      wire,
      subscribe: (from: unknown = 'none') =>
        handler.fromClient(JSON.stringify({ t: 'sync-subscribe', objects: [{ id: object, from }] })),
      close: () => handler.close(),
    };
  };
  return {
    connect,
    recheck: () => {
      for (const listener of rechecks) listener();
    },
  };
}
