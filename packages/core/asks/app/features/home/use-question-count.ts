/**
 * HOW MANY QUESTIONS WAIT ON THE OWNER, from the machine's own live counts: the Device Sync object `agenda:summary` (Asks' source:
 * open asks on the owner, by kind). No request and no timer: the object is followed, and it moves when an ask does.
 *
 * It names nobody and holds no word of any ask, so the first page can say HOW MANY and send the person to "Waiting on you", where
 * they are answered. Only {@link OWNER_QUESTION_KINDS} are counted: the cards of the Requests modal (a code, a sign-in) and the
 * notices that ask nothing are other kinds and are never counted twice.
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
  | { readonly status: 'ready'; readonly questions: number };

const isCount = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value >= 0;

/** The questions a summary document counts, or `undefined` when it is not a summary this app can read. */
export function questionsOf(document: unknown): number | undefined {
  if (typeof document !== 'object' || document === null || Array.isArray(document)) return undefined;
  const { owner, kinds } = document as { readonly owner?: unknown; readonly kinds?: unknown };
  if (!isCount(owner) || typeof kinds !== 'object' || kinds === null || Array.isArray(kinds)) return undefined;
  const held = kinds as Readonly<Record<string, unknown>>;
  let questions = 0;
  for (const kind of OWNER_QUESTION_KINDS) {
    const n = held[kind];
    if (n === undefined) continue;
    if (!isCount(n)) return undefined;
    questions += n;
  }
  return questions;
}

/** What one view of the object says. */
export function countOf(view: ObjectView | undefined, linked: boolean): QuestionCount {
  if (!linked) return { status: 'failed' };
  if (view === undefined || view.status === 'loading') return { status: 'reading' };
  if (view.status === 'gone' || view.status === 'unsupported') return { status: 'failed' };
  const questions = view.value === undefined ? undefined : questionsOf(view.value);
  if (questions === undefined) return { status: view.status === 'unreadable' ? 'failed' : 'reading' };
  return { status: 'ready', questions };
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
  sync.register('agenda', value => questionsOf(value) !== undefined);
  const release = sync.acquire();
  const leave = sync.store.follow(AGENDA_SUMMARY);
  return () => {
    leave();
    release();
  };
}
