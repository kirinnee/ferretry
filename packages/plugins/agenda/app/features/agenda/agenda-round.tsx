/**
 * THE ROUND OF AN AGENDA ASK ON ITS PAGE (E3' fix 2): the agenda's own words (premise, where we are, the tasks it links), the
 * current action — each option as one button, the recommended one marked with the writer's reason — and what happens after the
 * reply. Generic: it draws any agenda round whoever raised it. A form round is not drawn here (its fields are answered with
 * `fy topic agenda answer`); the page says so rather than showing buttons that would send nothing.
 */

import { useEffect, useState } from 'react';
import { type AgendaRound, type AgendaRoundReply, readAgendaRound } from '../../lib/agenda-round.ts';
import type { AgendaRuntime } from '../../lib/agenda-runtime.ts';
import { Button, RendererView, WorkProse } from '../../shell.ts';

type Read =
  | { readonly kind: 'reading' }
  | { readonly kind: 'ready'; readonly round: AgendaRound }
  | { readonly kind: 'failed' };

/** Reads the agenda's round; `again` changes to read it afresh (after an answer, or when the row says it moved). */
export function useAgendaRound(runtime: AgendaRuntime, id: string, enabled: boolean, again: string): Read {
  const [read, setRead] = useState<Read>({ kind: 'reading' });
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

interface AgendaRoundViewProps {
  readonly id: string;
  /** The machine the page is drawn for: the owner of `reference:&` (Board) proves and opens a linked task on it. */
  readonly daemon: string;
  readonly read: Read;
  /** The answer cannot be sent right now (one is on its way, or was sent). */
  readonly disabled: boolean;
  /** The button whose answer is IN FLIGHT: `null` when none is (a refused press is not busy, it can be pressed again). */
  readonly pressed: string | null;
  readonly onChoose: (round: AgendaRound, reply: AgendaRoundReply) => void;
}

export function AgendaRoundView({ id, daemon, read, disabled, pressed, onChoose }: AgendaRoundViewProps) {
  if (read.kind === 'reading') return <p role="status">Reading…</p>;
  if (read.kind === 'failed') return <p className="fy-ask-page__error">Couldn’t read this agenda’s round.</p>;
  const { round } = read;
  const { agenda, action } = round;
  const after = agenda.rounds.at(-1)?.after;
  const open = round.state === 'open' && round.answering !== true;
  return (
    <section aria-label="Agenda" className="fy-ask-page__section" data-agenda-round="" data-agenda-action={action.type}>
      <WorkProse docKey={`agenda:${id}:premise`} text={agenda.premise} />
      <p className="fy-ask-page__label">Where we are</p>
      <WorkProse docKey={`agenda:${id}:where`} text={agenda.whereWeAre} />
      {agenda.context === '' ? null : (
        <div data-agenda-context="">
          <p className="fy-ask-page__label">What it is for</p>
          <WorkProse docKey={`agenda:${id}:context`} text={agenda.context} />
        </div>
      )}
      {agenda.links.tasks.length === 0 ? null : (
        <div data-agenda-tasks="">
          <span className="fy-ask-page__label">About </span>
          {agenda.links.tasks.map(task => (
            <span key={task}>
              <RendererView daemon={daemon} fallback={`&${task}`} rendererKey="reference:&" value={{ id: task }} />{' '}
            </span>
          ))}
        </div>
      )}
      {action.type === 'choice' ? (
        <>
          <p className="fy-ask-page__label">Your choice</p>
          <div className="fy-ask-page__answers" data-agenda-choices="">
            {action.options.map(option => (
              <Button
                busy={pressed === option.id}
                data-primary={option.id === action.recommended ? '' : undefined}
                data-recommended={option.id === action.recommended ? '' : undefined}
                disabled={disabled || !open}
                key={option.id}
                onClick={() => onChoose(round, { type: 'choice', choice: option.id })}
                type="button"
              >
                {option.label}
                {option.id === action.recommended ? ' (recommended)' : ''}
              </Button>
            ))}
          </div>
          <ul className="fy-ask-page__details" data-agenda-details="">
            {action.options
              .filter(option => option.detail !== undefined)
              .map(option => (
                <li key={option.id}>
                  <strong>{option.label}:</strong> {option.detail}
                </li>
              ))}
          </ul>
          <p data-agenda-why="">Why we recommend it: {action.why}</p>
        </>
      ) : action.type === 'got-it' ? (
        <div className="fy-ask-page__answers">
          <Button
            busy={pressed === 'got-it'}
            data-primary=""
            disabled={disabled || !open}
            onClick={() => onChoose(round, { type: 'got-it' })}
            type="button"
          >
            Got it
          </Button>
        </div>
      ) : action.type === 'later' ? (
        <div className="fy-ask-page__answers">
          <Button
            busy={pressed === 'later'}
            data-primary=""
            disabled={disabled || !open}
            onClick={() => onChoose(round, { type: 'later' })}
            type="button"
          >
            Later
          </Button>
        </div>
      ) : action.type === 'form' ? (
        <p data-agenda-form="">This agenda takes a form: answer it with fy topic agenda answer {id}.</p>
      ) : null}
      {after === undefined ? null : <p data-agenda-after="">After you reply: {after}</p>}
    </section>
  );
}
