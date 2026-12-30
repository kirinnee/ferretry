/**
 * WHAT SEVERAL WAITING ITEMS ASK, READ LATE AND ONCE. A reply in the chat carries every item that waits with its question and choices, but a chat with many
 * of them opens as fast as one with none: nothing is read before he writes. At his first letter each is read once, and anew only the one that changed.
 * What is not back at the send goes by its sign and title. What could not be read is asked for again when he begins anew, or half a minute later: never
 * at each letter, for a machine that has too much to do would get more of it.
 */
import { AsksChangedV2 } from '@ferretry/core-asks/contract/v2';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { AskFull, AskRow } from '../../contract/index.ts';
import type { AgendaRuntime } from '../lib/agenda-runtime.ts';
import { type AgendaRound, readAgendaRound } from '../lib/agenda-round.ts';
import { readAsk } from '../lib/ask-find.ts';

/** One item as it was read: an agenda's round, or the whole of any other kind. */
export type WaitingText = { readonly round: AgendaRound } | { readonly ask: AskFull };

/** What was asked for, under which state of the item, and what stands for it. */
interface Held {
  readonly key: string;
  readonly row: string;
  text?: WaitingText;
  /** When it could not be read. */
  failedAt?: number;
}

const rowKey = (row: AskRow): string => [row.at, row.state, row.waiting, row.title].join('|');

/** Many answers that come one after another are one drawing of the chat. */
const TOGETHER_MS = 60;
/** What could not be read is asked for again after this long. */
export const AGAIN_MS = 30_000;

export function useWaitingTexts(
  { client, onBack }: Pick<AgendaRuntime, 'client' | 'onBack'>,
  rows: readonly AskRow[],
  /** Words stand in the box. */
  writing: boolean,
): ReadonlyMap<string, WaitingText> {
  const asked = useRef(new Map<string, Held>());
  /** How often an item was said to have changed. */
  const changes = useRef(new Map<string, number>());
  const [turn, setTurn] = useState(0);
  const later = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const keyOf = (row: AskRow): string => `${rowKey(row)}|${changes.current.get(row.id) ?? 0}`;
  useEffect(() => {
    if (!writing) {
      // Asked for again when he begins anew; what was read before stands until then.
      for (const [id, { failedAt, ...held }] of asked.current)
        if (failedAt !== undefined) asked.current.set(id, { ...held, key: '' });
      return;
    }
    for (const row of rows) {
      const key = keyOf(row);
      const last = asked.current.get(row.id);
      if (last?.key === key && (last.failedAt === undefined || performance.now() - last.failedAt < AGAIN_MS)) continue;
      // Said to have changed, and the list shows it as it was: a reply keeps its questions and choices until the new reading is there.
      const held: Held = { key, row: rowKey(row), ...(last?.row === rowKey(row) ? { text: last.text } : {}) };
      asked.current.set(row.id, held);
      const came = (text: WaitingText | undefined): void => {
        if (asked.current.get(row.id) !== held) return;
        if (text === undefined) {
          held.failedAt = performance.now();
          return;
        }
        held.text = text;
        later.current ??= setTimeout(() => {
          later.current = undefined;
          setTurn(last => last + 1);
        }, TOGETHER_MS);
      };
      (row.type === 'agenda'
        ? readAgendaRound(client, row.id).then(round => (round === undefined ? undefined : { round }))
        : readAsk(client, row.id).then(ask => ({ ask }))
      ).then(came, () => came(undefined));
    }
  });
  useEffect(() => {
    /** The one it names; with no name (the connection was away, so what changed was never heard) every one that was read. */
    const changed = (id?: string): void => {
      const ids = id === undefined ? [...asked.current.keys()] : asked.current.has(id) ? [id] : [];
      if (ids.length === 0) return;
      for (const each of ids) changes.current.set(each, (changes.current.get(each) ?? 0) + 1);
      setTurn(last => last + 1);
    };
    const leave = [client.subscribe?.(AsksChangedV2, change => changed(change?.ask)), onBack?.(() => changed())];
    return () => {
      clearTimeout(later.current);
      later.current = undefined;
      for (const each of leave) each?.();
    };
  }, [client, onBack]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `turn` says that what the refs hold is new
  return useMemo(() => {
    const texts = new Map<string, WaitingText>();
    for (const row of rows) {
      const held = asked.current.get(row.id);
      if (held?.text !== undefined && held.row === rowKey(row)) texts.set(row.id, held.text);
    }
    return texts;
  }, [rows, turn]);
}
