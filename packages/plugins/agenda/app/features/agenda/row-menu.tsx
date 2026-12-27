/**
 * THE MENU OF ONE ROW OF THE AGENDA, the same in a ferret's list and in the Inbox. Three ways open it, as on a ferret's row: "…" at the row's
 * end, a right-click, and a held finger (or the Menu key on a focused row). It offers only what works for that row (`lib/row-acts.ts`).
 *
 * One menu serves a whole list, and nothing is read for a row until its owner chooses something: a list of a hundred rows asks the machine for
 * nothing more than the list.
 *
 * - **Later** and **Bring back** go through the one way an item is put off (`lib/later-act.ts`); an agenda's round is read at the press, and
 *   an agenda that has another title than its row by then is not put off: the owner has not seen it.
 * - A **Request** goes through its own doors (`lib/request-acts.ts`), whatever kind of ask it is: Later, Bring back and, where the machine allows it, Put away.
 * - **Not needed** is asked once more, under the row, with the title the item has NOW: it is read at the press, and closing it names the version
 *   that was read, so an item rewritten since refuses instead of being closed unseen.
 * - A list this device only HELD (a locked machine) is read-only: its rows have no menu at all, a tap still opens one (owner ruling, 5.0).
 * - What the machine refuses, or nobody knows it took, is said under the row, once: a list whose rows tell the kept refusal themselves
 *   (`rowsTell`, the Inbox) is not told it a second time here.
 */

import { Ban, Clock, Ellipsis, Link, Tag } from 'lucide-react';
import { type ReactNode, useRef, useState } from 'react';
import type { AskRow } from '../../../contract/index.ts';
import { readAgendaRound } from '../../lib/agenda-round.ts';
import { useAgendaLinks } from '../../lib/agenda-links.ts';
import type { AgendaRuntime } from '../../lib/agenda-runtime.ts';
import { NOT_SURE } from '../../lib/answer-words.ts';
import { type AskAnswer, boardOf, notNeededBody } from '../../lib/ask-answer.ts';
import type { AnswerOutcome } from '../../lib/ask-answers.ts';
import { readAsk } from '../../lib/ask-find.ts';
import { laterAct } from '../../lib/later-act.ts';
import { LATER_CHOICES } from '../../lib/later-times.ts';
import { laterRequest, putAwayRequest } from '../../lib/request-acts.ts';
import { rowActs } from '../../lib/row-acts.ts';
import {
  Button,
  ContextMenu,
  type ContextMenuItem,
  type OpenedBy,
  type TabMenuGesture,
  useInputModality,
  useSwallowLiftClick,
  useTabMenuGesture,
} from '../../shell.ts';
import { roundIsOpen } from './agenda-round.tsx';
import { OwnTime } from './ask-top.tsx';

/** What a row draws of its menu. */
export interface RowMenuDoor {
  /** For the row's own button: right-click, a held finger, the Menu key. */
  readonly gesture: TabMenuGesture;
  /** The "…" at the row's end. */
  readonly more: ReactNode;
  /** What stands under the row: the time to pick, "Close it?", or what the machine said. */
  readonly below: ReactNode;
}

type Asking =
  | { readonly id: string; readonly kind: 'time' }
  | { readonly id: string; readonly kind: 'close'; readonly title: string; readonly version: number };

/** A fitting sign for an entry of the menu (natalie's drawing: topic, clock, link, crossed circle) or none, never a ">". */
const sign = (Icon: typeof Clock) => <Icon aria-hidden="true" size={17} />;

/** The place of a sign, empty: an entry without one keeps its words where the others have theirs (natalie, 2026-12-27). */
const blank = <span aria-hidden="true" style={{ display: 'inline-block', width: 17, height: 17 }} />;

const wordsOf = (failure: unknown): string =>
  failure instanceof Error && failure.message !== '' ? failure.message : 'The machine did not take that.';

export function useRowMenu({
  runtime,
  held,
  onOpen,
  answerOf,
  topicOf,
  rowsTell = false,
}: {
  readonly runtime: AgendaRuntime;
  /** The list is what this device held: its rows have no menu until the machine has answered. */
  readonly held: boolean;
  readonly onOpen: (row: AskRow) => void;
  /** The one-tap answer of a row, for a list whose rows do not carry it on their face. */
  readonly answerOf?: ((row: AskRow) => AskAnswer | undefined) | undefined;
  /** Opens the topic a row is on ("Open topic", the row says its name): the one place a topic is reached by a finger from the Inbox. */
  readonly topicOf?: ((row: AskRow) => (() => void) | undefined) | undefined;
  /** The rows of this list say by themselves why the last answer to them was not taken. */
  readonly rowsTell?: boolean;
}): { readonly doorOf: (row: AskRow) => RowMenuDoor | undefined; readonly menu: ReactNode } {
  const daemon = runtime.connection.daemonId;
  const links = useAgendaLinks();
  const { touchAffected } = useInputModality();
  const [at, setAt] = useState<{
    readonly row: AskRow;
    readonly x: number;
    readonly y: number;
    readonly by: OpenedBy;
  } | null>(null);
  const trigger = useRef<HTMLElement | null>(null);
  const [asking, setAsking] = useState<Asking | null>(null);
  const [said, setSaid] = useState<ReadonlyMap<string, string>>(new Map());
  /** The rows an act is on its way for: one at a time each. */
  const sending = useRef(new Set<string>());
  /** The rows of the last draw by id: a gesture names a row, never holds an old one. */
  const rows = useRef(new Map<string, AskRow>());
  const say = (id: string, words: string | undefined): void =>
    setSaid(
      before => new Map([...before].filter(([key]) => key !== id).concat(words === undefined ? [] : [[id, words]])),
    );
  const gestureFor = useTabMenuGesture((id, x, y, from, by) => {
    const row = rows.current.get(id);
    if (row === undefined) return;
    trigger.current = from;
    setAt({ row, x, y, by });
  });
  useSwallowLiftClick(at?.by === 'touch');

  const act = async (row: AskRow, run: () => Promise<AnswerOutcome | undefined>): Promise<void> => {
    if (sending.current.has(row.id)) return;
    sending.current.add(row.id);
    setAsking(null);
    say(row.id, undefined);
    // Kept on this device before it is heard here, so the row already stands there with the same sentence.
    const tell = (words: string): void => {
      if (!rowsTell || runtime.answers.refusalOf(daemon, row.id)?.message !== words) say(row.id, words);
    };
    try {
      if ((await run()) === 'maybe') tell(NOT_SURE);
    } catch (failure) {
      tell(wordsOf(failure));
    } finally {
      sending.current.delete(row.id);
    }
  };
  const later = (row: AskRow, until: Date | null): Promise<void> =>
    act(row, async () => {
      const when = until?.toISOString() ?? null;
      if (row.request !== undefined) {
        await laterRequest(runtime, row, when);
        return undefined;
      }
      // The row is gone at the press; the menu waits for the machine's word, so a refusal is said on the row that came back.
      if (row.type !== 'agenda') return await (await laterAct(runtime, daemon, row, undefined, when)).outcome;
      const round = await readAgendaRound(runtime.client, row.id);
      if (round === undefined) throw new Error('The item could not be read.');
      if (when !== null && !roundIsOpen(round)) throw new Error('That round is not open any more.');
      // Read after the round: a rewrite before this read shows here, a later one is refused by the round's etag. The title alone, because a
      // list row carries no version and its summary is cut from masked words.
      if (when !== null && (await readAsk(runtime.client, row.id)).title !== row.title) {
        await runtime.store.refresh(daemon, runtime.client);
        throw new Error('It was rewritten meanwhile. Look at it again first.');
      }
      const outcome = await (await laterAct(runtime, daemon, row, { round, again: false }, when)).outcome;
      // A round's own reply is not the outbox's: the lists are read again here.
      await runtime.store.refresh(daemon, runtime.client);
      return outcome;
    });
  const askToClose = (row: AskRow): Promise<void> =>
    act(row, async () => {
      const { title, version } = await readAsk(runtime.client, row.id);
      setAsking({ id: row.id, kind: 'close', title, version });
      return undefined;
    });
  const copy = (row: AskRow, text: string, done: string): Promise<void> =>
    act(row, async () => {
      if (navigator.clipboard === undefined) throw new Error('Could not copy.');
      await navigator.clipboard.writeText(text);
      say(row.id, done);
      return undefined;
    });

  const itemsFor = (row: AskRow): readonly ContextMenuItem[] => signed(menuItemsFor(row));
  const signed = (items: readonly ContextMenuItem[]): readonly ContextMenuItem[] =>
    items.map(item => (item.icon === undefined ? { ...item, icon: blank } : item));
  const menuItemsFor = (row: AskRow): readonly ContextMenuItem[] => {
    const acts = rowActs(row);
    const answer = answerOf?.(row);
    const topic = topicOf?.(row);
    const link = (): string => new URL(links.ask(daemon, boardOf(row), row.id), window.location.origin).href;
    return [
      { key: 'open', label: 'Open', onSelect: () => onOpen(row) },
      ...(topic === undefined ? [] : [{ key: 'topic', label: 'Open topic', icon: sign(Tag), onSelect: topic }]),
      ...(answer === undefined
        ? []
        : [
            {
              key: 'answer',
              label: answer.label,
              onSelect: () => void act(row, () => runtime.answers.give(daemon, row, answer.body(''))),
            },
          ]),
      ...(acts.back ? [{ key: 'back', label: 'Bring back now', onSelect: () => void later(row, null) }] : []),
      ...(acts.later
        ? [
            ...LATER_CHOICES.map((choice, index) => ({
              key: choice.key,
              label: `Later: ${choice.label}`,
              icon: sign(Clock),
              separatorBefore: index === 0,
              onSelect: () => void later(row, choice.at(new Date())),
            })),
            {
              key: 'own',
              label: 'Later: my own time…',
              icon: sign(Clock),
              onSelect: () => {
                say(row.id, undefined);
                setAsking({ id: row.id, kind: 'time' });
              },
            },
          ]
        : []),
      {
        key: 'reference',
        label: 'Copy reference',
        detail: row.ref,
        separatorBefore: true,
        onSelect: () => void copy(row, row.ref, `Copied ${row.ref}.`),
      },
      { key: 'link', label: 'Copy link', icon: sign(Link), onSelect: () => void copy(row, link(), 'Link copied.') },
      ...(acts.putAway
        ? [
            {
              key: 'put-away',
              label: 'Put away',
              separatorBefore: true,
              onSelect: () =>
                void act(row, async () => {
                  await putAwayRequest(runtime, row);
                  return undefined;
                }),
            },
          ]
        : []),
      ...(acts.notNeeded
        ? [
            {
              key: 'not-needed',
              label: 'Not needed…',
              icon: sign(Ban),
              separatorBefore: true,
              onSelect: () => void askToClose(row),
            },
          ]
        : []),
    ];
  };

  const below = (row: AskRow): ReactNode => {
    const words = said.get(row.id);
    const open = asking?.id === row.id ? asking : null;
    if (open === null && words === undefined) return null;
    return (
      <div className="fy-ask-row__below" data-row-below="">
        {words === undefined ? null : (
          <p className="fy-asks__status" data-row-said="" role="status">
            {words}
          </p>
        )}
        {open?.kind === 'time' ? (
          <OwnTime onCancel={() => setAsking(null)} onPick={time => void later(row, time)} />
        ) : null}
        {open?.kind === 'close' ? (
          // biome-ignore lint/a11y/useSemanticElements: a fieldset draws a frame of its own; this is one question with two buttons
          <div aria-label="Close it?" className="fy-ask-row__sure" data-row-sure="" role="group">
            <p className="fy-asks__status">Close “{open.title}” without an answer?</p>
            <Button
              data-row-close=""
              onClick={() =>
                void act(row, () => runtime.answers.give(daemon, row, notNeededBody({ ...row, version: open.version })))
              }
              size="sm"
              type="button"
            >
              Close it
            </Button>
            <Button onClick={() => setAsking(null)} size="sm" type="button" variant="quiet">
              Keep it
            </Button>
          </div>
        ) : null}
      </div>
    );
  };

  return {
    doorOf: row => {
      if (held) return undefined;
      rows.current.set(row.id, row);
      const isOpen = at?.row.id === row.id;
      return {
        gesture: gestureFor(row.id),
        more: (
          <Button
            aria-expanded={isOpen}
            aria-haspopup="menu"
            aria-label={`More for ${row.title}`}
            className="fy-ask-row__more"
            data-row-more=""
            onClick={event => {
              const box = event.currentTarget.getBoundingClientRect();
              trigger.current = event.currentTarget;
              setAt(isOpen ? null : { row, x: box.left, y: box.bottom + 4, by: 'pointer' });
            }}
            title="More"
            type="button"
            variant="quiet"
          >
            <Ellipsis aria-hidden="true" size={20} />
          </Button>
        ),
        below: below(row),
      };
    },
    menu: (
      <ContextMenu
        anchor={at ?? { x: 0, y: 0 }}
        ariaLabel="What to do with this item"
        items={at === null ? [] : itemsFor(at.row)}
        onClose={() => setAt(null)}
        open={at !== null && !held}
        touch={touchAffected}
        triggerRef={trigger}
      />
    ),
  };
}
