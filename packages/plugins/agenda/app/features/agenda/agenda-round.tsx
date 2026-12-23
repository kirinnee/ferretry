/**
 * THE ROUND OF AN AGENDA ASK ON ITS PAGE (E3' fix 2): the agenda's own words (premise, context, where we are, the tasks it links)
 * and the choices its current action offers. Generic: it reads any agenda round whoever raised it. The page draws both in the same
 * parts as a plain ask (`ask-section.tsx`, `ask-need.tsx`), so an agenda looks like every other thing the owner is asked. A form
 * round is not drawn here (its fields are answered with `fy topic agenda answer`); the page says so rather than showing buttons that
 * would send nothing.
 */

import { useEffect, useState } from 'react';
import { type AgendaRound, type AgendaRoundReply, readAgendaRound } from '../../lib/agenda-round.ts';
import type { AgendaRuntime } from '../../lib/agenda-runtime.ts';
import { isLong } from '../../lib/ask-view.ts';
import { RendererView } from '../../shell.ts';
import type { AskChoice } from './ask-need.tsx';
import { AskSection } from './ask-section.tsx';
import { squash } from '../../lib/ask-view.ts';

export type RoundRead =
  | { readonly kind: 'reading' }
  | { readonly kind: 'ready'; readonly round: AgendaRound }
  | { readonly kind: 'failed' };

/** Reads the agenda's round; `again` changes to read it afresh (after an answer, or when the row says it moved). */
export function useAgendaRound(runtime: AgendaRuntime, id: string, enabled: boolean, again: string): RoundRead {
  const [read, setRead] = useState<RoundRead>({ kind: 'reading' });
  // biome-ignore lint/correctness/useExhaustiveDependencies: `again` is the re-read signal
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    readAgendaRound(runtime.client, id).then(
      round => live && setRead(round === undefined ? { kind: 'failed' } : { kind: 'ready', round }),
      () => live && setRead({ kind: 'failed' }),
    );
    return () => {
      live = false;
    };
  }, [runtime, id, enabled, again]);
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
  if (action.type === 'got-it')
    return [{ key: 'got-it', label: 'Got it', primary: true, onPress: () => reply({ type: 'got-it' }) }];
  if (action.type === 'later')
    return [{ key: 'later', label: 'Later', primary: true, onPress: () => reply({ type: 'later' }) }];
  return [];
};

/** What an agenda says before it asks: what it is about, the background, where we are and the tasks it is about. */
export function AgendaRoundWords({
  id,
  daemon,
  round,
  onAsk,
}: {
  readonly id: string;
  /** The machine the page is drawn for: the owner of `reference:&` (Board) proves and opens a linked task on it. */
  readonly daemon: string;
  readonly round: AgendaRound;
  readonly onAsk?: ((label: string, text: string) => void) | undefined;
}) {
  const { agenda } = round;
  return (
    <div className="fy-ask-parts" data-agenda-round="" data-agenda-action={round.action.type}>
      <AskSection
        docKey={`agenda:${id}:premise`}
        label="What this is about"
        onAsk={onAsk}
        part="about"
        text={agenda.premise}
      />
      {agenda.context.trim() === '' ? null : (
        <div data-agenda-context="">
          <AskSection
            docKey={`agenda:${id}:context`}
            label="Background"
            onAsk={onAsk}
            part="background"
            shut={isLong(agenda.context)}
            text={agenda.context}
          />
        </div>
      )}
      {/* The daemon copies the premise here for every machine request: said once, not twice. */}
      {squash(agenda.whereWeAre) === squash(agenda.premise) ? null : (
        <AskSection
          docKey={`agenda:${id}:where`}
          label="Where we are"
          onAsk={onAsk}
          part="where"
          text={agenda.whereWeAre}
        />
      )}
      {agenda.links.tasks.length === 0 ? null : (
        <div data-agenda-tasks="">
          <span className="fy-ask-part__label">Tasks</span>
          {agenda.links.tasks.map(task => (
            <span key={task}>
              <RendererView daemon={daemon} fallback={`&${task}`} rendererKey="reference:&" value={{ id: task }} />{' '}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}
