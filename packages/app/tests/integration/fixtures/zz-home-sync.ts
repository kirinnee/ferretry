import { toFleetRow } from '../../../../core/ferrets/contract/index.ts';
import { answerFor } from './zz-home-answers.ts';
import type { ShellRuntime } from '../../../src/shell/runtime.ts';
import type { DeviceSync } from '../../../src/shell/device-sync.ts';
import type { ObjectView } from '../../../src/sync/store.ts';
import { JsonValueSchema } from '@ferretry/std';

/** Static invented conversations use the same object surface as a connected shell, never a page route. */
export function conversationSync(runtime: ShellRuntime, rows: readonly object[]): void {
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
            if (id === 'agenda:summary') { let v = snapshots.get(id); if (v === undefined) { v = { id, generation: 0, status: 'live', value: new URLSearchParams(location.search).get('clear') === '1' ? { owner: 0, ferret: 0, snoozed: 0, kinds: {} } : { owner: 2, ferret: 0, snoozed: 0, kinds: { form: 1, reply: 1 } }, version: { epoch: 1, seq: 1 }, more: false, asOf: Date.now(), gaps: [] }; snapshots.set(id, v); } return v; }
            if (id === 'fleet:rows' && new URLSearchParams(location.search).get('live') === '1') { let v = snapshots.get(id); if (v === undefined) { const got = answerFor({ method: 'GET', path: '/v1/ferrets' } as never)?.body as any; const list = Array.isArray(got) ? got : got.ferrets; v = { id, generation: 0, status: 'live', value: Object.fromEntries(list.map((f: any) => [f.id, toFleetRow(f)])) as never, version: { epoch: 1, seq: 1 }, more: false, asOf: Date.now(), gaps: [] }; snapshots.set(id, v); } return v; }
            if (!id.startsWith('conversation:')) return base?.store.get(id);
            let view = snapshots.get(id);
            if (view === undefined) {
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
          return (id: string) => (id.startsWith('conversation:') || id === 'agenda:summary' || id === 'fleet:rows' ? () => {} : (base?.store.follow(id) ?? (() => {})));
        if (key === 'subscribe' && base === undefined) return () => () => {};
        if (key === 'link' && base === undefined) return () => (new URLSearchParams(location.search).get('live') === '1' ? 'open' : 'stopped');
        if (key === 'connection' && base === undefined) return () => 'live';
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
        if (key === 'mode') return () => (new URLSearchParams(location.search).get('live') === '1' ? 'sync' : 'polled');
        if (key === 'subscribeMode' && base === undefined) return () => () => {};
        const value = Reflect.get(target, key, target);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    }) as DeviceSync;
    devices.set(daemon, sync);
    return sync;
  };
}
