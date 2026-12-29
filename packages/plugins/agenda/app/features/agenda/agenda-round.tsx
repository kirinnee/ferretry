/**
 * THE ROUND OF AN AGENDA ASK ON ITS PAGE (E3' fix 2): the agenda's own words (premise, where we are, context, the tasks it links)
 * and the choices its current action offers. Generic: it reads any agenda round whoever raised it. The page draws both in the same
 * parts as a plain ask (`ask-section.tsx`, `ask-need.tsx`), so an agenda looks like every other thing the owner is asked. A form
 * round is answered in the page by {@link AgendaRoundForm} (`ask-form.tsx`), not by buttons.
 */

import { displayCallsign } from '@ferretry/core-ferrets/contract';
import { type ReactNode, useCallback, useEffect, useState } from 'react';
import { type AgendaRound, type AgendaRoundReply, readAgendaRound } from '../../lib/agenda-round.ts';
import type { AgendaRuntime } from '../../lib/agenda-runtime.ts';
import { aheadOf } from '../../lib/read-ahead.ts';
import { type ItemTop, saysOf } from '../../lib/item-cards.ts';
import { itemPageOf } from '../../lib/item-page.ts';
import type { PageWords } from '../../lib/ask-view.ts';
import type { FormField, FormReply } from '../../lib/form-values.ts';
import { AskForm } from './ask-form.tsx';
import type { AskChoice } from './ask-need.tsx';
import { AskSection } from './ask-section.tsx';
import { NowPart } from './item/now-part.tsx';
import { NowText } from './item/now-text.tsx';

export type RoundRead =
  | { readonly kind: 'reading' }
  | {
      readonly kind: 'ready';
      readonly round: AgendaRound;
      /** The last good read is kept while a later read failed: the page says so and offers `retry`. */
      readonly lost?: true;
      readonly retry?: () => void;
    }
  | { readonly kind: 'failed'; readonly retry?: () => void };

/** Reads the agenda's round; `again` changes to read it afresh (after an answer, or when the row says it moved). */
export function useAgendaRound(runtime: AgendaRuntime, id: string, enabled: boolean, again: string): RoundRead {
  const [read, setRead] = useState<RoundRead>(() => {
    const { round } = aheadOf(runtime.client, id);
    return round === undefined ? { kind: 'reading' } : { kind: 'ready', round };
  });
  const [tries, setTries] = useState(0);
  const retry = useCallback(() => setTries(count => count + 1), []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `again` and `tries` are the re-read signals
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    // One lost read never takes the item off the page: the last good round of THIS ask stays, with a line and a way to try again.
    const failed = (): void =>
      setRead(held =>
        held.kind === 'ready' && held.round.id === id
          ? { kind: 'ready', round: held.round, lost: true, retry }
          : { kind: 'failed', retry },
      );
    readAgendaRound(runtime.client, id).then(
      round => live && (round === undefined ? failed() : setRead({ kind: 'ready', round })),
      () => live && failed(),
    );
    return () => {
      live = false;
    };
  }, [runtime, id, enabled, again, tries, retry]);
  return read;
}

/** Whether the owner can answer the round now. */
export const roundIsOpen = (round: AgendaRound): boolean => round.state === 'open' && round.answering !== true;

/** The round's choices as the buttons of "What I need from you"; none for a form (or a round with no action of the owner's). */
export const roundChoices = (round: AgendaRound, reply: (reply: AgendaRoundReply) => void): readonly AskChoice[] => {
  const { action } = round;
  if (action.type === 'choice')
    return action.options.map(option => ({
      key: option.id,
      label: option.label,
      detail: option.detail,
      recommended: option.id === action.recommended,
      onPress: () => reply({ type: 'choice', choice: option.id }),
    }));
  if (action.type === 'got-it') return [{ key: 'got-it', label: 'Got it', onPress: () => reply({ type: 'got-it' }) }];
  if (action.type === 'later') return [{ key: 'later', label: 'Later', onPress: () => reply({ type: 'later' }) }];
  return [];
};

/** The fields of a form round, answered where they are asked; nothing for any other round. Its picks are kept per daemon and ask. */
export function AgendaRoundForm({
  round,
  owner,
  daemon,
  disabled,
  sending,
  wordsStay,
  taken,
  onSend,
  byArrow,
  onReply,
  pick,
}: {
  /** More than three answers to pick one of (`lib/pick-form.ts`): drawn as a form of one question. */
  readonly pick?: FormField | undefined;
  readonly round: AgendaRound;
  /** What the page keeps its words beside (the device's store). */
  readonly owner: object;
  readonly daemon: string;
  readonly disabled: boolean;
  readonly sending: boolean;
  readonly wordsStay: boolean;
  /** The answer was accepted: the kept picks are let go. */
  readonly taken: boolean;
  readonly onSend: (reply: FormReply) => void;
  /** See `AskForm`. */
  readonly byArrow?: boolean | undefined;
  readonly onReply?: ((reply: FormReply | undefined) => void) | undefined;
}) {
  const { action } = round;
  const fields = pick === undefined ? (action.type === 'form' ? action.fields : undefined) : [pick];
  if (fields === undefined) return null;
  // One slot a ROUND (its place in the thread), never one an ask: a raiser that adds a next round of the same shape must find a blank form,
  // while a rewrite of the SAME round keeps its slot (and `restoreDraft` keeps the answers of the fields that did not change).
  const slot = `${daemon}/${round.id}/form/${round.agenda.rounds.length}`;
  return (
    <AskForm
      disabled={disabled}
      fields={fields}
      key={slot}
      keptKey={slot}
      onSend={onSend}
      byArrow={byArrow}
      onReply={onReply}
      owner={owner}
      sending={sending}
      taken={taken}
      wordsStay={wordsStay}
    />
  );
}

/** The words of the round that stand on no card (`itemTop`), as the page compares them. `boxed`: what it is about stands in the box of what is asked. */
export const roundWords = (round: AgendaRound, need: string | undefined, top: ItemTop, boxed: boolean): PageWords => {
  const page = itemPageOf(round);
  return {
    about: boxed ? round.agenda.premise : undefined,
    need: page === undefined ? need : page.need,
    where: top.told,
    background: page === undefined ? saysOf(round)?.words : undefined,
  };
};

/** THE FIRST TAB OF AN ITEM, "Now": the latest update, then the answers and what each of them does. What it is about stands on the cards over the tabs. */
export function AgendaRoundRest({
  id,
  round,
  words,
  allows = false,
  answers = null,
  whereWhole = false,
}: {
  /** What the ferret says is never folded: the yes to a document rests on it. */
  readonly whereWhole?: boolean;
  /** The question where no card holds it, and its answers (options, buttons, a form): the last thing of the tab. */
  readonly answers?: ReactNode;
  readonly id: string;
  readonly round: AgendaRound;
  /** What is still to be said of it (`saidOnce`). */
  readonly words: PageWords;
  /** A press under these parts ALLOWS something: none of them is folded (the page decides, `ask-page.tsx`). */
  readonly allows?: boolean;
}) {
  const says = saysOf(round);
  // A ferret's `now` begins with what is new; the parts of an item of before are what it rests on.
  const name = itemPageOf(round)?.written === true ? 'Latest update' : 'Background';
  return (
    <div className="fy-ask-parts" data-agenda-action={round.action.type} data-agenda-round="">
      {words.background === undefined || says === undefined ? null : (
        <div data-agenda-context="">
          <AskSection
            allows={allows}
            docKey={`agenda:${id}:context`}
            label={`What ${displayCallsign(says.name)} says`}
            ownName
            part="background"
            whole
            text={words.background}
          />
        </div>
      )}
      {words.where === undefined ? null : (
        <NowPart name={name} part="update">
          {/* A Got it has nothing under it to reach, and a press that allows something is given on all of it. */}
          <NowText
            docKey={`agenda:${id}:now`}
            text={words.where}
            whole={allows || whereWhole || round.action.type === 'got-it'}
          />
        </NowPart>
      )}
      {answers}
    </div>
  );
}
