/**
 * THE ROUND OF AN AGENDA ASK ON ITS PAGE (E3' fix 2): the agenda's own words (premise, where we are, context, the tasks it links)
 * and the choices its current action offers. Generic: it reads any agenda round whoever raised it. The page draws both in the same
 * parts as a plain ask (`ask-section.tsx`, `ask-need.tsx`), so an agenda looks like every other thing the owner is asked. A form
 * round is answered in the page by {@link AgendaRoundForm} (`ask-form.tsx`), not by buttons.
 */

import { ferretSaysOf, linksText } from '@ferretry/core-asks/contract/v2';
import { displayCallsign } from '@ferretry/core-ferrets/contract';
import { useCallback, useEffect, useState } from 'react';
import { type AgendaRound, type AgendaRoundReply, readAgendaRound } from '../../lib/agenda-round.ts';
import type { AgendaRuntime } from '../../lib/agenda-runtime.ts';
import { aheadOf } from '../../lib/read-ahead.ts';
import { itemPageOf, partShown } from '../../lib/item-page.ts';
import { isLong, type PageWords } from '../../lib/ask-view.ts';
import { RendererView } from '../../shell.ts';
import type { FormReply } from '../../lib/form-values.ts';
import { AskForm } from './ask-form.tsx';
import type { AskChoice } from './ask-need.tsx';
import { AskSection } from './ask-section.tsx';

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
}: {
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
  if (action.type !== 'form') return null;
  // One slot a ROUND (its place in the thread), never one an ask: a raiser that adds a next round of the same shape must find a blank form,
  // while a rewrite of the SAME round keeps its slot (and `restoreDraft` keeps the answers of the fields that did not change).
  const slot = `${daemon}/${round.id}/form/${round.agenda.rounds.length}`;
  return (
    <AskForm
      disabled={disabled}
      fields={action.fields}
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

/** The words of the round as the page compares them: a part the item leaves out is none, and the plain `context` of an item with a page only repeats the need and the tabs. */
export const roundWords = (round: AgendaRound, need: string | undefined): PageWords => {
  const { agenda } = round;
  const page = itemPageOf(round);
  return {
    about: partShown(page, 'about') ? agenda.premise : undefined,
    basis: page?.basis,
    around: page?.around,
    idea: page?.idea,
    need: page === undefined ? need : partShown(page, 'need') ? page.need : undefined,
    where: partShown(page, 'where') ? agenda.whereWeAre : undefined,
    background: page === undefined ? (saysOf(round)?.words ?? agenda.context) : undefined,
  };
};

/** The card of a task's result: what its ferret said stands open under the ferret's name. */
const saysOf = ({ agenda }: AgendaRound): ReturnType<typeof ferretSaysOf> =>
  agenda.links.tasks.length === 0 ? undefined : ferretSaysOf(agenda.context);

const papersOf = ({ agenda }: AgendaRound): string =>
  linksText(
    (agenda.links.artifacts ?? []).map(paper => ({
      label: paper.title,
      target: paper.ref,
      meaning: `the ${paper.kind}`,
    })),
  );

/** Whether {@link AgendaRoundRest} has nothing to draw. */
export const nothingToLookUp = (round: AgendaRound, words: PageWords): boolean =>
  words.where === undefined &&
  words.around === undefined &&
  words.background === undefined &&
  round.agenda.links.tasks.length === 0 &&
  papersOf(round) === '';

/** What an agenda holds to look up, under its answers: where we are, the background, its links and the tasks it is about. */
export function AgendaRoundRest({
  id,
  daemon,
  round,
  words,
  allows = false,
  segmented = itemPageOf(round) !== undefined && round.request === undefined,
}: {
  readonly id: string;
  /** The machine the page is drawn for: the owner of `reference:&` (Board) proves and opens a linked task on it. */
  readonly daemon: string;
  readonly round: AgendaRound;
  /** What is still to be said of it (`saidOnce`). */
  readonly words: PageWords;
  /** A press under these parts ALLOWS something: none of them is folded (the page decides, `ask-page.tsx`). */
  readonly allows?: boolean;
  /** The parts are the four coloured segments: only on a ferret's own item with a page (the page says; an item without one keeps its plain parts). */
  readonly segmented?: boolean;
}) {
  const { agenda } = round;
  const says = saysOf(round);
  const papers = papersOf(round);
  const around =
    words.around === undefined ? null : (
      <AskSection
        allows={allows}
        docKey={`agenda:${id}:around`}
        label="Context"
        part="around"
        segment={segmented}
        shut={isLong(words.around)}
        text={words.around}
      />
    );
  const background =
    words.background === undefined ? null : (
      <div data-agenda-context="">
        <AskSection
          allows={allows}
          docKey={`agenda:${id}:context`}
          label={
            says === undefined ? (segmented ? 'Context' : 'Background') : `What ${displayCallsign(says.name)} says`
          }
          ownName={says !== undefined}
          part="background"
          segment={segmented}
          shut={says === undefined && isLong(words.background)}
          text={words.background}
        />
      </div>
    );
  const where =
    words.where === undefined ? null : (
      <AskSection
        allows={allows}
        docKey={`agenda:${id}:where`}
        label="Where we are"
        part="where"
        segment={segmented}
        text={words.where}
      />
    );
  return (
    <div className="fy-ask-parts" data-agenda-action={round.action.type} data-agenda-round="">
      {/* The segments stand in the one order: Context, then Where we are. A plain item keeps where, then background (then what the page wrote around it, plain). */}
      {segmented ? (
        <>
          {around}
          {background}
          {where}
        </>
      ) : (
        <>
          {where}
          {background}
          {/* A part the page wrote is never hidden: drawn plain where the item is no ferret's own. */}
          {around}
        </>
      )}
      {/* The papers it is about, open and by name: a link is never on an item without being seen. */}
      {papers === '' ? null : <AskSection docKey={`agenda:${id}:links`} label="Links" part="links" text={papers} />}
      {agenda.links.tasks.length === 0 ? null : (
        <div data-agenda-tasks="">
          <span className="fy-ask-part__label">Tasks</span>
          {/* By their titles: a task's code means nothing to the reader of an item. */}
          {agenda.links.tasks.map((task, at) => (
            <span key={task}>
              {at === 0 ? null : ' · '}
              <RendererView
                daemon={daemon}
                fallback={`&${task}`}
                rendererKey="reference:&"
                value={{ id: task, as: 'title' }}
              />
            </span>
          ))}
        </div>
      )}
    </div>
  );
}
