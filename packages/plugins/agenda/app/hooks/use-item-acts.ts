/**
 * THE PRESS OF AN ACT ON AN ITEM. It goes to the question itself, by the route every answer goes, and WAITS for the machine: it is never kept in the outbox and
 * never sent later by itself, for it gives a right. It names the version that was read, so a question that changed meanwhile refuses it. What stands in the
 * message box goes with it (`ActAlong`), as with every other answer.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { SpecSeen } from '../../contract/slots.ts';
import { agendaCall, DaemonResponseError, requestIdHeaders } from '../lib/agenda-call.ts';
import { type AgendaRound, goesWithWords, readAgendaRound } from '../lib/agenda-round.ts';
import type { AgendaRuntime } from '../lib/agenda-runtime.ts';
import { AGENDA_ANSWER } from '../lib/agenda-wire.ts';
import { yesWarnings } from '../lib/yes-warnings.ts';
import { actStands, type ItemAct, type ItemActs, itemActsOf } from '../lib/item-acts.ts';
import { useMayAnswer } from './use-may-answer.ts';

/** How long a button that has just become the yes stays off: a finger that was on its way to another word presses nothing. */
const STILL_MS = 500;

type ActPress = 'approve' | 'not-now';

/** What stands in the message box of the page, for the press of an act. */
export interface ActAlong {
  /** Why it cannot go now, in one sentence. */
  readonly holds: () => string | undefined;
  /** `inAnswer`: the question takes words with this very answer. `said` goes in it; `counted` sends the rest as a message once the answer was taken. */
  readonly take: (inAnswer: boolean) => { readonly said: string; readonly counted?: (() => void) | undefined };
  /** The machine took the press. The words that went in it (`said`, empty for none) leave the box. */
  readonly taken: (said: string) => void;
}

/** What the page knows of one act beside what the machine says. */
export interface ActState {
  readonly stands: ReturnType<typeof actStands>;
  /** What is on its way for it. */
  readonly pressing: ActPress | undefined;
  /** Why the last press came to nothing, or that nobody knows. */
  readonly refused: string | undefined;
  /** The yes may be pressed now: it has stood there for a moment, and nothing newer is known. */
  readonly ready: boolean;
  /** What its yes can do that matters, in the program's words; `unread`: its question could not be read. */
  readonly care: string | undefined;
  readonly unread: boolean;
}

export interface ActsOnPage extends ItemActs {
  readonly stateOf: (act: ItemAct) => ActState;
  /** Told what the Board's view shows of the document of an act. */
  readonly onSeen: (act: ItemAct, seen: SpecSeen | null) => void;
  readonly press: (act: ItemAct, what: ActPress) => void;
  /** Reads the questions that could not be read once more. */
  readonly readQuestions: () => void;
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

/** What came of the last press stands beside the button of the same thing: a press that is refused because of a newer version is said where that one is drawn. */
const thingOf = (act: ItemAct): string => `${act.kind}:${act.thing}`;

export function useItemActs(
  runtime: AgendaRuntime,
  item: AgendaRound | undefined,
  /** Reads the item again. */
  again: () => void,
  along: ActAlong,
  still: number = STILL_MS,
): ActsOnPage {
  const acts = useMemo(() => itemActsOf(item), [item]);
  const may = useMayAnswer();
  const [seen, setSeen] = useState<Readonly<Record<string, SpecSeen | null>>>({});
  const [pressing, setPressing] = useState<{ readonly key: string; readonly what: ActPress } | undefined>();
  const [refused, setRefused] = useState<Readonly<Record<string, string>>>({});
  const giving = useRef(false);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);

  const standsOf = (act: ItemAct): ActState['stands'] => actStands(act, seen[keyOf(act)]);
  /** The acts whose button came a moment ago. */
  const armed = acts.each
    .filter(act => act.state !== 'ended' && standsOf(act) === 'press')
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
          before.canApprove === now.canApprove)
      )
        return held;
      return { ...held, [key]: now };
    });
  }, []);

  const { client } = runtime;
  const box = useRef(along);
  box.current = along;
  /**
   * The questions of the acts, by version. Only a question knows which of its answers take words, and it is read before the press: what stands in the box is taken
   * at the press itself, for a page that is left a moment later has no box any more.
   */
  const questions = useRef(new Map<string, AgendaRound>());
  /** What each says of its yes; `null`: it could not be read. */
  const [care, setCare] = useState<Readonly<Record<string, string | undefined | null>>>({});
  const [tries, setTries] = useState(0);
  const asking = acts.each
    .filter(act => act.state !== 'ended')
    .map(act => `${act.id} ${keyOf(act)}`)
    .join('\n');
  // biome-ignore lint/correctness/useExhaustiveDependencies: `tries` asks again for those that could not be read
  useEffect(() => {
    if (asking === '') return;
    const told = (key: string, words: string | undefined | null): void => {
      if (live.current) setCare(held => (key in held && held[key] === words ? held : { ...held, [key]: words }));
    };
    for (const each of asking.split('\n')) {
      const [id = '', key = ''] = each.split(' ');
      if (questions.current.has(key)) continue;
      readAgendaRound(client, id).then(
        question => {
          if (question !== undefined) questions.current.set(key, question);
          told(key, question === undefined ? null : yesWarnings(question.agenda.whereWeAre));
        },
        // Not known: the words follow as a message.
        () => told(key, null),
      );
    }
  }, [client, asking, tries]);
  const readQuestions = useCallback(() => setTries(count => count + 1), []);
  const press = useCallback(
    (act: ItemAct, what: ActPress): void => {
      if (giving.current) return;
      const key = keyOf(act);
      const thing = thingOf(act);
      const held = box.current.holds();
      if (held !== undefined) {
        setRefused(before => ({ ...before, [thing]: held }));
        return;
      }
      giving.current = true;
      setPressing({ key, what });
      setRefused(({ [thing]: _gone, ...others }) => others);
      const headers = requestIdHeaders();
      const choice = { type: 'choice', choice: what } as const;
      const question = questions.current.get(key);
      const { said, counted } = box.current.take(question !== undefined && goesWithWords(question, choice));
      const sent = agendaCall(client, AGENDA_ANSWER, {
        params: { id: act.id },
        body: { etag: key, reply: said === '' ? choice : { ...choice, text: said } },
        headers,
      });
      void sent
        .then(() => {
          box.current.taken(said);
          counted?.();
        })
        .catch((failure: unknown) => {
          if (live.current) setRefused(held => ({ ...held, [thing]: actRefusal(failure) }));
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
    press,
    readQuestions,
    busy: pressing !== undefined,
    may,
    stateOf: act => {
      const key = keyOf(act);
      const stands = standsOf(act);
      return {
        stands,
        pressing: pressing?.key === key ? pressing.what : undefined,
        refused: refused[thingOf(act)],
        ready: act.state !== 'ended' && stands === 'press' && ripeNow.has(key),
        care: act.state === 'ended' ? undefined : (care[key] ?? undefined),
        unread: act.state !== 'ended' && care[key] === null,
      };
    },
  };
}
