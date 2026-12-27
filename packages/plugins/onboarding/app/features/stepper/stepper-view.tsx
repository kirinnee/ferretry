/**
 * THE STEPPER, DRAWN FROM PLAIN VALUES (so every state renders without a daemon), in the one of two forms the steps ask for:
 *
 *   THE CARD    while Setup itself is open (or not known yet): the steps hold the page ALONE as one card in the middle, at most 480 px
 *               wide. "Get this computer ready", the steps under each other (44 px each), one short sentence under the one to do now,
 *               ONE filled button the card's whole width and "Skip for now" under it as a quiet button.
 *   THE LINE    once Setup is done and a passkey, a name or a project is left (or all is done and said once): ONE line over the columns
 *               of Home, "Last step: add a passkey", the step's button (a plain outline button: New ferret is the page's filled one)
 *               and an x that does what "Skip for now" does. Home is whole around it.
 *
 * Each step is a list item that says its state in words as well as in marks, for a reader who cannot see colour.
 */
import { Button, LivingBackground, useLayoutMode } from '@ferretry/app/ui';
import { Check, X } from 'lucide-react';
import { type ReactNode, useId } from 'react';
import { allDone, holdsPage, lineWords, STEP_SENTENCES, type StepperState, type StepperStep } from './stepper-model.ts';

/** What the current step offers: a label and what pressing it does (the owner of the place, not this view, decides where). */
export interface StepperAction {
  readonly label: string;
  readonly run: () => void;
  /** A second way to finish the same step (the Project step: "Continue a conversation"): a quiet button beside the primary one on the line, never a second highlight. */
  readonly alternative?: { readonly label: string; readonly run: () => void } | undefined;
  /** What the choice means (the projectless words): the tooltip of the line. */
  readonly note?: string | undefined;
}

export interface StepperViewProps {
  readonly steps: readonly StepperStep[];
  /** The action for the current step; absent means the step has no place to go from here. */
  readonly action?: StepperAction | undefined;
  readonly onDismiss: () => void;
  /** "Skip for now": puts the steps away so the rest of the machine's page shows; absent draws no such button. */
  readonly onSkip?: (() => void) | undefined;
}

const STATE_WORD: Readonly<Record<StepperState, string>> = {
  done: 'done',
  current: 'up next',
  next: 'later',
  unknown: 'not known',
};

function Mark({ state, index }: { readonly state: StepperState; readonly index: number }): ReactNode {
  return (
    <span
      aria-hidden="true"
      className={
        state === 'current'
          ? 'inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full border border-accent bg-accent text-cell font-semibold text-bg'
          : state === 'done'
            ? 'inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full border border-border-strong bg-surface text-fg'
            : 'inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full border border-dashed border-border-strong text-cell text-muted'
      }
    >
      {state === 'done' ? <Check size={14} strokeWidth={3} /> : index + 1}
    </span>
  );
}

/** What a phone's line says on a button: the words of the big screen, shorter. */
const SHORT_LABEL: Readonly<Record<string, string>> = { 'Create a project': 'Create', 'Name this machine': 'Name' };

function StepperCard({ steps, action, onSkip }: Omit<StepperViewProps, 'onDismiss'>): ReactNode {
  const current = steps.find(step => step.state === 'current');
  // On a big screen the button is 36 px high (the design system's default is smaller); under a finger it is already 44.
  const big = useLayoutMode() !== 'drawer';
  return (
    <section
      aria-labelledby="first-run-stepper-heading"
      className="relative mx-auto mt-6 w-full max-w-[480px] min-w-0 rounded-panel border border-border-strong bg-surface-2 p-5"
      data-first-run-stepper="open"
      data-form="card"
    >
      {/* the breathing dots the owner asked for; the drifting glow read as a grey smudge behind the title */}
      <LivingBackground fill="parent" glow={false} />
      <h2
        id="first-run-stepper-heading"
        className="m-0 font-display text-title font-bold tracking-display text-fg sm:text-[24px]"
      >
        Get this computer ready
      </h2>
      <ol className="m-0 mt-3 flex list-none flex-col p-0">
        {steps.map((step, index) => (
          <li
            key={step.id}
            aria-current={step.state === 'current' ? 'step' : undefined}
            className="flex min-h-[44px] min-w-0 items-start gap-3 py-[10px]"
            data-step={step.id}
            data-state={step.state}
          >
            <Mark index={index} state={step.state} />
            <span className="min-w-0 flex-1">
              <span
                className={
                  step.state === 'current'
                    ? 'text-cell font-semibold text-fg'
                    : step.state === 'done'
                      ? 'text-cell text-fg'
                      : 'text-cell text-muted'
                }
              >
                {step.title}
                <span className="sr-only"> — {STATE_WORD[step.state]}</span>
              </span>
              {step.state === 'current' && STEP_SENTENCES[step.id] !== undefined ? (
                <span className="mt-0.5 block text-meta text-muted" data-first-run-stepper-sentence={step.id}>
                  {STEP_SENTENCES[step.id]}
                </span>
              ) : null}
            </span>
          </li>
        ))}
      </ol>
      {current === undefined || action === undefined ? null : (
        <div className="mt-3 flex min-w-0 flex-col gap-2" data-first-run-stepper-choice="">
          <Button
            className="w-full"
            style={big ? { height: 36 } : undefined}
            variant="primary"
            onClick={action.run}
            data-first-run-stepper-action={current.id}
          >
            {action.label}
          </Button>
        </div>
      )}
      {onSkip === undefined ? null : (
        <Button className="mt-2 w-full" variant="quiet" onClick={onSkip} data-first-run-stepper-skip="">
          Skip for now
        </Button>
      )}
    </section>
  );
}

function StepperLine({ steps, action, onDismiss, onSkip }: StepperViewProps): ReactNode {
  const finished = allDone(steps);
  // A phone says the short form: the reason after the comma is for a screen with room.
  const long = useLayoutMode() !== 'drawer';
  const noteId = useId();
  const current = steps.find(step => step.state === 'current');
  const away = finished ? onDismiss : onSkip;
  return (
    <section
      aria-label={finished ? 'Setup is finished' : 'Setup is not finished'}
      className="flex min-h-[44px] min-w-0 flex-nowrap items-center gap-x-2 rounded-panel border border-border-strong bg-surface-2 py-0 pl-3 pr-1 sm:min-h-9"
      data-first-run-stepper={finished ? 'done' : 'open'}
      data-form="line"
    >
      {/* The projectless words are the tooltip of the line and the accessible description of the second way (a phone has no tooltip): a sentence of their own would be a second line. */}
      <p
        className="m-0 min-w-0 flex-1 truncate text-ui font-medium text-fg"
        title={finished ? undefined : action?.note}
      >
        {finished ? 'This computer is set up' : lineWords(steps, long)}
      </p>
      {finished || current === undefined || action === undefined ? null : (
        <>
          {action.alternative === undefined || !long ? null : (
            <Button
              className="shrink-0"
              size="sm"
              variant="quiet"
              onClick={action.alternative.run}
              aria-describedby={action.note === undefined ? undefined : noteId}
              data-first-run-stepper-alternative={current.id}
            >
              {action.alternative.label}
            </Button>
          )}
          <Button className="shrink-0" size="sm" onClick={action.run} data-first-run-stepper-action={current.id}>
            {long ? action.label : (SHORT_LABEL[action.label] ?? action.label)}
          </Button>
        </>
      )}
      {finished || action?.note === undefined ? null : (
        <span className="sr-only" id={noteId}>
          {action.note}
        </span>
      )}
      {away === undefined ? null : (
        <button
          aria-label={finished ? 'Dismiss' : 'Skip for now'}
          className="inline-flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-control text-muted hover:text-fg sm:min-h-9 sm:min-w-9"
          type="button"
          onClick={away}
          {...(finished ? { 'data-first-run-stepper-dismiss': '' } : { 'data-first-run-stepper-skip': '' })}
        >
          <X aria-hidden="true" size={16} />
        </button>
      )}
    </section>
  );
}

export function StepperView({ steps, action, onDismiss, onSkip }: StepperViewProps): ReactNode {
  if (!allDone(steps) && holdsPage(steps)) return <StepperCard action={action} onSkip={onSkip} steps={steps} />;
  return <StepperLine action={action} onDismiss={onDismiss} onSkip={onSkip} steps={steps} />;
}
