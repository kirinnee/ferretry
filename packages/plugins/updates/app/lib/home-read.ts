/**
 * THE ONE READ OF THE DAEMON'S UPDATE STATE THE FIRST PAGE'S TWO PLACES SHARE (`home.needs` and `home.foot`).
 *
 * One store per client (a `WeakMap`): the first panel drawn reads `GET /v1/daemon/update` once, there is no timer, and it
 * reads again when the daemon says a release is out or an update finished, and once when the computer comes back after a gap
 * (only if the read failed or is older than the gap). A read that fails after a good one keeps the
 * good one but says it failed (`newestFailed`); one that never worked is `failed`, never "up to date".
 */
import { staleAfterGap, UpdateDoorSchema, useComputerBack } from '@ferretry/app';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { useSyncExternalStore } from 'react';
import {
  type DaemonUpdateView,
  DaemonUpdateViewSchema,
  UpdateAvailable,
  UpdateFinished,
} from '../../contract/index.ts';
import type { SaidBuilds } from './home-words.ts';

export type UpdatesHomeRead =
  | { readonly kind: 'reading' }
  | { readonly kind: 'failed' }
  /** `checking`: from before the page was left, and its fresh read is still out. `newestFailed`: the read after this one failed, so it is old: the line may stand, "up to date" may not be said. */
  | {
      readonly kind: 'ok';
      readonly view: DaemonUpdateView;
      readonly newestFailed?: true;
      readonly checking?: true;
      /** Only on the test build, and a moment after the view: the computer may ask GitHub first. Nothing waits for it. */
      readonly builds?: SaidBuilds;
    };

export interface UpdatesHomeStore {
  readonly subscribe: (listener: () => void) => () => void;
  readonly snapshot: () => UpdatesHomeRead;
  /** The computer came back after being down since `before`: read again if the read failed or is older than the gap. */
  readonly back: (before: number) => void;
}

const READING: UpdatesHomeRead = { kind: 'reading' };
const FAILED: UpdatesHomeRead = { kind: 'failed' };

export function createUpdatesHomeStore(client: PluginClient): UpdatesHomeStore {
  const listeners = new Set<() => void>();
  let held: UpdatesHomeRead = READING;
  let stop: (() => void) | undefined;
  let live = false;
  let lastOkAt: number | undefined;
  let inFlight = false;
  /** Only the newest read counts: an older one that lands late says what was so before. */
  let newest = 0;
  /** The computer came back while a read was out: that read left before the return, so one more is made after it. */
  let again = false;
  /** Both places hear the return in the same moment: what they ask is gathered into one decision. */
  let returning = false;
  const set = (next: UpdatesHomeRead): void => {
    held = next;
    for (const listener of [...listeners]) listener();
  };
  const kept = (): { readonly builds?: SaidBuilds } =>
    held.kind === 'ok' && held.builds !== undefined ? { builds: held.builds } : {};
  /** The numbers of the public versions, from the update door. A computer that does not say them keeps its words without. */
  const name = async (turn: number): Promise<void> => {
    const door = await client.call('GET /v1/update-door', { quiet: true }).then(
      answer => UpdateDoorSchema.safeParse(answer).data,
      () => undefined,
    );
    if (turn !== newest || !live || held.kind !== 'ok') return;
    // A door that says nothing takes back what the one before said: after an update that is another version's number.
    const { builds: before, ...rest } = held;
    if (door !== undefined) set({ ...rest, builds: { runs: door.runs, newest: door.newest } });
    else if (before !== undefined) set(rest);
  };
  const read = async (): Promise<void> => {
    inFlight = true;
    newest += 1;
    const turn = newest;
    try {
      const view = DaemonUpdateViewSchema.parse(await client.call('GET /v1/daemon/update'));
      if (turn !== newest) return;
      lastOkAt = Date.now();
      // One more read follows when the link came back meanwhile: this answer left before that, so it is not sure yet.
      // The numbers of the read before stand until the door has answered this one, so the words do not change twice; not when the answer is
      // another one: after an update, or when a new version comes out, they would name the wrong version until then.
      const same = held.kind === 'ok' && held.view.previewBehind === view.previewBehind;
      if (live) set({ kind: 'ok', view, ...(again ? { checking: true } : {}), ...(same ? kept() : {}) });
      if (live && view.previewBehind !== undefined) void name(turn);
    } catch {
      if (turn !== newest) return;
      if (live && held.kind !== 'ok') set(FAILED);
      else if (live && held.kind === 'ok') set({ kind: 'ok', view: held.view, newestFailed: true, ...kept() });
    } finally {
      if (turn === newest) {
        inFlight = false;
        if (again && live) {
          again = false;
          void read();
        }
      }
    }
  };
  return {
    subscribe: listener => {
      listeners.add(listener);
      if (listeners.size === 1) {
        live = true;
        void read();
        const offAvailable = client.subscribe(UpdateAvailable, () => void read());
        const offFinished = client.subscribe(UpdateFinished, () => void read());
        stop = () => {
          live = false;
          offAvailable();
          offFinished();
          // Nobody listens from here on: the next to draw this waits for a fresh read before it may say "up to date".
          if (held.kind === 'ok') held = { ...held, checking: true };
        };
      }
      return () => {
        listeners.delete(listener);
        if (listeners.size > 0) return;
        stop?.();
        stop = undefined;
      };
    },
    snapshot: () => held,
    back: before => {
      // Both of this plugin's places hear the computer come back: the one read is made once, whoever asks first.
      if (!live || returning) return;
      returning = true;
      queueMicrotask(() => {
        returning = false;
        if (!live) return;
        if (!inFlight && !staleAfterGap(lastOkAt, before)) return;
        // What is held was read before the link came back: its line may stand, "up to date" may not, until the new read is in.
        if (held.kind === 'ok') set({ ...held, checking: true });
        if (inFlight) again = true;
        else void read();
      });
    },
  };
}

const stores = new WeakMap<object, UpdatesHomeStore>();

export function updatesHomeStore(client: PluginClient): UpdatesHomeStore {
  const known = stores.get(client);
  if (known !== undefined) return known;
  const made = createUpdatesHomeStore(client);
  stores.set(client, made);
  return made;
}

export function useUpdatesHomeRead(
  client: PluginClient,
  store: UpdatesHomeStore = updatesHomeStore(client),
): UpdatesHomeRead {
  // Its events are only heard while the feed is live: a release announced while it was down is read when it comes back.
  useComputerBack(before => store.back(before));
  return useSyncExternalStore(store.subscribe, store.snapshot, store.snapshot);
}
