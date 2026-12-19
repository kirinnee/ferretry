/**
 * The last thing every change shows before it is sent (today's `ChangeApplyPanel`): the button that makes the
 * change, a plain sentence when this device will be asked for its passkey, the grant guidance when it will not be
 * allowed at all, and what went wrong as one sentence.
 *
 * The passkey itself is asked for by the carrier when the daemon wants it; nothing here holds or sees a credential.
 * What the caller may do comes from {@link useChangeAuthority}.
 */
import { type FormEvent, type ReactNode } from 'react';
import { ActionRow } from './action-row.tsx';
import { Button } from './primitives.tsx';
import { InlineCode } from './inline-code.tsx';
import { type ChangeAuthority, changeRefusalExplanation } from './change-authority.ts';

export interface ChangeApplyPanelProps {
  readonly machineName: string;
  readonly authority: ChangeAuthority | null;
  readonly busy: boolean;
  readonly refusal: string | null;
  /** "Create runtime", "Sign out". */
  readonly submitLabel: string;
  /** Shown while busy; defaults to "Saving…". */
  readonly busyLabel?: string;
  readonly variant?: 'primary' | 'danger';
  /** The step's own answer is not ready yet (an invalid name). */
  readonly disabled?: boolean;
  readonly onSubmit: () => void;
  /** Buttons that sit beside the submit button ("Keep signed in"). */
  readonly children?: ReactNode;
  /** Extra classes for the submit button: a label long enough to need two lines on a phone wraps. */
  readonly submitClassName?: string;
  /**
   * Draw the submit and its sibling (`children`, "Cancel") as the shared answer row: both full width and stacked on a phone,
   * the sibling at the left end and the submit at the right on a desktop (C59 audit). Off, they sit in a wrapping row.
   */
  readonly answerRow?: boolean;
  /**
   * Draw no submit button: the page's footer carries the act (onboarding O3, `StepHost.act`). The sentences (step-up, refusal) stay.
   * The form still answers the Enter key.
   */
  readonly hideSubmit?: boolean;
}

/** The machine's name where a sentence starts with it: only the stand-in "this machine" is a phrase, a real name is left as it is. */
const startOfSentence = (machineName: string): string =>
  machineName === 'this machine' ? 'This machine' : machineName;

export function ChangeApplyPanel({
  machineName,
  authority,
  busy,
  refusal,
  submitLabel,
  busyLabel = 'Saving…',
  variant = 'primary',
  disabled = false,
  onSubmit,
  children,
  submitClassName,
  answerRow = false,
  hideSubmit = false,
}: ChangeApplyPanelProps) {
  const ready = authority !== null && authority.kind !== 'refused' && !disabled && !busy;

  const submit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    if (ready) onSubmit();
  };

  return (
    <form className="flex flex-col gap-3" onSubmit={submit} data-change-apply={authority?.kind ?? 'reading'}>
      {authority?.kind === 'refused' ? (
        <p role="status" className="m-0 text-cell leading-base text-warn" data-change-grant-refused="">
          <InlineCode text={changeRefusalExplanation(authority.refusal)} />
        </p>
      ) : null}
      {authority?.kind === 'step-up' ? (
        <p className="m-0 text-meta leading-base text-muted" data-change-step-up="">
          {startOfSentence(machineName)} will ask you to confirm with your passkey when you save.
        </p>
      ) : null}
      {refusal === null ? null : (
        <p role="alert" className="m-0 text-cell leading-base text-err" data-change-refusal="">
          {refusal}
        </p>
      )}
      {hideSubmit ? (
        children === undefined ? null : (
          <div className="flex flex-wrap gap-2">{children}</div>
        )
      ) : answerRow ? (
        <ActionRow
          secondary={children}
          primary={
            <Button type="submit" variant={variant} disabled={!ready} data-change-submit="">
              {busy ? busyLabel : submitLabel}
            </Button>
          }
        />
      ) : (
        <div className="flex flex-wrap gap-2">
          <Button type="submit" variant={variant} disabled={!ready} className={submitClassName} data-change-submit="">
            {busy ? busyLabel : submitLabel}
          </Button>
          {children}
        </div>
      )}
    </form>
  );
}
