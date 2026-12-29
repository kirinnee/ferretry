/**
 * THE PRESS OF AN ACT ON AN ITEM. It goes to the question itself, by the route every answer goes, and WAITS for the machine: it is never kept in the outbox and
 * never sent later by itself, for it gives a right. It names the version that was read, so a question that changed meanwhile refuses it.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { SpecSeen } from '../../contract/slots.ts';
import { agendaCall, DaemonResponseError, requestIdHeaders } from '../lib/agenda-call.ts';
import type { AgendaRound } from '../lib/agenda-round.ts';
import type { AgendaRuntime } from '../lib/agenda-runtime.ts';
import { AGENDA_ANSWER, AGENDA_SHOW_BUTTON } from '../lib/agenda-wire.ts';
import { actStands, type ItemAct, type ItemActs, itemActsOf } from '../lib/item-acts.ts';
import { useMayAnswer } from './use-may-answer.ts';

/** How long a button that has just become the yes stays off: a finger that was on its way to another word presses nothing. */
const STILL_MS = 500;

type ActPress = 'approve' | 'not-now' | 'show';

/** What the page knows of one act beside what the machine says. */
export interface ActState {
  /** `end`: this very version stands here whole, and its last line was not in sight yet. */
  readonly stands: ReturnType<typeof actStands> | 'end';
  /** What is on its way for it. */
  readonly pressing: ActPress | undefined;
  /** Why the last press came to nothing, or that nobody knows. */
  readonly refused: string | undefined;
  /** The yes may be pressed now: this version stood here whole and to its end, with what the program says to look at before it. */
  readonly ready: boolean;
}

export interface ActsOnPage extends ItemActs {
  readonly stateOf: (act: ItemAct) => ActState;
  /** Told what the Board's view shows of the document of an act. */
  readonly onSeen: (act: ItemAct, seen: SpecSeen | null) => void;
  /** Told that what to look at before the yes stands over the document. */
  readonly onNote: (act: ItemAct) => void;
  /** Told that the last line of the document of an act came into sight. */
  readonly onEnd: (act: ItemAct) => void;
  readonly press: (act: ItemAct, what: ActPress) => void;
  /** Something is on its way: every button of the item is off. */
  readonly busy: boolean;
  /** This device may press them; where it may not there is only the way to read. */
  readonly may: boolean;
}

const CHANGED = 'It changed while you read it. Look again, then press.';
const UNKNOWN = 'No answer from the machine, so nobody knows whether it arrived. Look again before you press.';

/** The sentence a press that came to nothing leaves beside its button. */
const actRefusal = (failure: unknown): string => {
  if (!(failure instanceof DaemonResponseError) || failure.status < 400) return UNKNOWN;
  return failure.code === 'ask_changed' || failure.code === 'closed' ? CHANGED : failure.message;
};

const keyOf = (act: ItemAct): string => `${act.id}.v${String(act.asked)}`;

export function useItemActs(
  runtime: AgendaRuntime,
  item: AgendaRound | undefined,
  /** Reads the item again. */
  again: () => void,
  still: number = STILL_MS,
): ActsOnPage {
  const acts = useMemo(() => itemActsOf(item), [item]);
  const may = useMayAnswer();
  const [seen, setSeen] = useState<Readonly<Record<string, SpecSeen | null>>>({});
  const [pressing, setPressing] = useState<{ readonly key: string; readonly what: ActPress } | undefined>();
  const [refused, setRefused] = useState<Readonly<Record<string, string>>>({});
  const [noted, setNoted] = useState<ReadonlySet<string>>(new Set());
  const [read, setRead] = useState<ReadonlySet<string>>(new Set());
  const shown = useRef(seen);
  shown.current = seen;
  const giving = useRef(false);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);

  const standsOf = (act: ItemAct): ActState['stands'] => {
    const key = keyOf(act);
    const stands = actStands(act, seen[key]);
    return stands === 'press' && !read.has(key) && seen[key]?.read !== true ? 'end' : stands;
  };
  /** The acts whose whole text stood here, since a moment ago. */
  const armed = acts.each
    .filter(act => act.state === 'open' && noted.has(keyOf(act)) && standsOf(act) === 'press')
    .map(keyOf)
    .join(' ');
  const [ripe, setRipe] = useState('');
  useEffect(() => {
    const timer = setTimeout(() => setRipe(armed), still);
    return () => clearTimeout(timer);
  }, [armed, still]);

  const onSeen = useCallback((act: ItemAct, now: SpecSeen | null) => {
    const key = keyOf(act);
    setSeen(held => {
      const before = held[key];
      // A tab that is left keeps what it showed; one that shows another text, or not all of it, takes the yes away.
      if (
        now === null ||
        (before?.version === now.version &&
          before.newest === now.newest &&
          before.whole === now.whole &&
          before.read === now.read &&
          before.canApprove === now.canApprove)
      )
        return held;
      return { ...held, [key]: now };
    });
  }, []);

  const onNote = useCallback((act: ItemAct) => {
    const key = keyOf(act);
    setNoted(held => (held.has(key) ? held : new Set([...held, key])));
  }, []);

  const onEnd = useCallback((act: ItemAct) => {
    const key = keyOf(act);
    shown.current[key]?.onEnd?.();
    setRead(held => (held.has(key) ? held : new Set([...held, key])));
  }, []);

  const { client } = runtime;
  const press = useCallback(
    (act: ItemAct, what: ActPress): void => {
      if (giving.current) return;
      giving.current = true;
      const key = keyOf(act);
      setPressing({ key, what });
      setRefused(({ [key]: _gone, ...others }) => others);
      const headers = requestIdHeaders();
      const sent =
        what === 'show'
          ? agendaCall(client, AGENDA_SHOW_BUTTON, { params: { id: act.id }, body: {}, headers })
          : agendaCall(client, AGENDA_ANSWER, {
              params: { id: act.id },
              body: { etag: key, reply: { type: 'choice', choice: what } },
              headers,
            });
      void sent
        .catch((failure: unknown) => {
          if (live.current) setRefused(held => ({ ...held, [key]: actRefusal(failure) }));
        })
        .finally(() => {
          giving.current = false;
          if (!live.current) return;
          setPressing(undefined);
          again();
        });
    },
    [client, again],
  );

  const ripeNow = new Set(ripe.split(' '));
  return {
    ...acts,
    onSeen,
    onNote,
    onEnd,
    press,
    busy: pressing !== undefined,
    may,
    stateOf: act => {
      const key = keyOf(act);
      const stands = standsOf(act);
      return {
        stands,
        pressing: pressing?.key === key ? pressing.what : undefined,
        refused: refused[key],
        ready: act.state === 'open' && stands === 'press' && ripeNow.has(key),
      };
    },
  };
}
