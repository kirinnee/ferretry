/**
 * HOW MANY QUESTIONS WAIT ON THE OWNER, from the machine's own live counts: the Device Sync object `agenda:summary` (Asks' source:
 * open asks on the owner, by kind). No request and no timer: the object is followed, and it moves when an ask does.
 *
 * It names nobody and holds no word of any ask, so the first page can say HOW MANY and send the person to "Waiting on you", where
 * they are answered. Two numbers come out of it: the QUESTIONS ({@link OWNER_QUESTION_KINDS}) and every OTHER ask on the owner
 * that is not a notice (a prompt a ferret stopped at, a permission, a code, a sign-in): those are what the Requests cards explain,
 * and the page says "more things wait" for whatever the cards do not (never 0 while something is above them).
 *
 * SAYS NOTHING FALSE. `reading` until the machine has said anything; `failed` when this device does not get the object (no Device
 * Sync, a machine that answers the old way, a refused or unreadable object). A copy the link has not confirmed lately still counts: the
 * page says the computer is not answering, and what it drew before stays.
 */
import { type DeviceSync, type ObjectView, useDeviceSync } from '@ferretry/app';
import { useEffect, useMemo, useSyncExternalStore } from 'react';
import { OWNER_QUESTION_KINDS } from '../../../contract/v2/index.ts';

export const AGENDA_SUMMARY = 'agenda:summary';

export type QuestionCount =
  | { readonly status: 'reading' }
  | { readonly status: 'failed' }
  | {
      readonly status: 'ready';
      readonly questions: number;
      /** Asks on the owner of any other kind but a notice (the cards of the Requests modal are among them). */
      readonly others: number;
    };

/** Kinds that ask nothing of the person (a notice) or are not asks of theirs (a Work topic): never counted. */
const NOT_ASKING: readonly string[] = ['notice', 'topic'];

const isCount = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value >= 0;

/** What a summary document says of the owner's open asks, or `undefined` when it is not a summary this app can read. */
export function countsOf(document: unknown): { readonly questions: number; readonly others: number } | undefined {
  if (typeof document !== 'object' || document === null || Array.isArray(document)) return undefined;
  const { owner, kinds } = document as { readonly owner?: unknown; readonly kinds?: unknown };
  if (!isCount(owner) || typeof kinds !== 'object' || kinds === null || Array.isArray(kinds)) return undefined;
  let questions = 0;
  let others = 0;
  for (const [kind, n] of Object.entries(kinds as Readonly<Record<string, unknown>>)) {
    if (!isCount(n)) return undefined;
    if ((OWNER_QUESTION_KINDS as readonly string[]).includes(kind)) questions += n;
    else if (!NOT_ASKING.includes(kind)) others += n;
  }
  return { questions, others };
}

/** What one view of the object says. */
export function countOf(view: ObjectView | undefined, linked: boolean): QuestionCount {
  if (!linked) return { status: 'failed' };
  if (view === undefined || view.status === 'loading') return { status: 'reading' };
  if (view.status === 'gone' || view.status === 'unsupported') return { status: 'failed' };
  const counts = view.value === undefined ? undefined : countsOf(view.value);
  if (counts === undefined) return { status: view.status === 'unreadable' ? 'failed' : 'reading' };
  return { status: 'ready', ...counts };
}

const none = (): (() => void) => () => undefined;

export function useQuestionCount(daemon: string | undefined, enabled: boolean): QuestionCount {
  const sync = useDeviceSync(daemon);
  const mode = useSyncExternalStore(
    sync?.subscribeMode ?? none,
    () => sync?.mode() ?? 'polled',
    () => 'polled',
  );
  const linked = sync !== undefined && mode === 'sync';
  const subscribe = useMemo(
    () => (sync === undefined ? none : (listener: () => void) => sync.store.subscribe(listener)),
    [sync],
  );
  const view = useSyncExternalStore(
    subscribe,
    () => (enabled && linked ? sync?.store.get(AGENDA_SUMMARY) : undefined),
    () => undefined,
  );
  useEffect(() => follow(sync, enabled && linked), [sync, enabled, linked]);
  return enabled ? countOf(view, linked) : { status: 'reading' };
}

/** Follows the object while this view shows it; the returned function lets go. */
function follow(sync: DeviceSync | undefined, on: boolean): (() => void) | undefined {
  if (sync === undefined || !on) return undefined;
  sync.register('agenda', value => countsOf(value) !== undefined);
  const release = sync.acquire();
  const leave = sync.store.follow(AGENDA_SUMMARY);
  return () => {
    leave();
    release();
  };
}
