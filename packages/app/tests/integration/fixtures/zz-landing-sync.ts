/**
 * SCRATCH (throwaway): the repo's `conversation-sync.ts` for several ferrets at once. Static invented conversations use the same
 * object surface as a connected shell, never a page route; each ferret's chat reads its own rows.
 */
import type { ShellRuntime } from '../../../src/shell/runtime.ts';
import type { DeviceSync } from '../../../src/shell/device-sync.ts';
import type { ObjectView } from '../../../src/sync/store.ts';
import { JsonValueSchema } from '@ferretry/std';

export function landingConversationSync(runtime: ShellRuntime, byFerret: Readonly<Record<string, readonly object[]>>): void {
  const original = runtime.deviceSync.bind(runtime);
  const snapshots = new Map<string, ObjectView>();
  const devices = new Map<string, DeviceSync>();
  runtime.deviceSync = daemon => {
    const known = devices.get(daemon);
    if (known !== undefined) return known;
    const base = original(daemon);
    const store = new Proxy(base?.store ?? {}, {
      get(target, key) {
        if (key === 'get')
          return (id: string): ObjectView | undefined => {
            if (!id.startsWith('conversation:')) return base?.store.get(id);
            let view = snapshots.get(id);
            if (view === undefined) {
              const rows = byFerret[id.slice('conversation:'.length)] ?? [];
              view = {
                id,
                generation: 0,
                status: 'live',
                value: JsonValueSchema.parse(rows),
                version: { epoch: 1, seq: rows.length },
                more: false,
                asOf: 0,
                gaps: [],
              };
              snapshots.set(id, view);
            }
            return view;
          };
        if (key === 'follow')
          return (id: string) => (id.startsWith('conversation:') ? () => {} : (base?.store.follow(id) ?? (() => {})));
        if (key === 'subscribe' && base === undefined) return () => () => {};
        if (key === 'link' && base === undefined) return () => 'stopped';
        if (key === 'connection' && base === undefined) return () => 'offline';
        const value = Reflect.get(target, key, target);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
    const sync = new Proxy(base ?? {}, {
      get(target, key) {
        if (key === 'store') return store;
        if (key === 'acquire' && base === undefined) return () => () => {};
        if (key === 'register' && base === undefined) return () => {};
        // Only conversation rows are invented here; other screens still use their scripted reads.
        if (key === 'mode' && base === undefined) return () => 'polled';
        if (key === 'subscribeMode' && base === undefined) return () => () => {};
        const value = Reflect.get(target, key, target);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    }) as DeviceSync;
    devices.set(daemon, sync);
    return sync;
  };
}
