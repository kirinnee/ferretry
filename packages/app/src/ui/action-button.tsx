/**
 * THE ONE BUTTON FOR AN ACTION THAT WAITS (B5-24: "show loading spinners on things so people know things are happening").
 *
 * Give it the action (`onAction`, which may return a promise) and it does the rest:
 *   - from the first moment the control is disabled and `aria-busy`, so it cannot be pressed twice;
 *   - after 150 ms (`BUSY_SPINNER_AFTER_MS`) the spinner takes the icon's place, the label stays (the `Button` busy slot),
 *     so an instant action draws nothing and nothing jumps;
 *   - when the action ends the control is free again; a failure becomes one short line beside it (`role="alert"`);
 *   - `doneLabel` ("Copied") shows a check and that word for a moment after a success: use it for copy.
 *
 * A control that is not a button (a switch, a link) uses `useBusyAction` and draws its own mark.
 */
import { Check } from 'lucide-react';
import type { ReactNode } from 'react';
import { type BusyActionOptions, useBusyAction } from './hooks/use-busy-action.ts';
import { Button, type ButtonProps } from './primitives.tsx';

export interface ActionButtonProps extends Omit<ButtonProps, 'busy' | 'onClick'> {
  /** What the press does. A returned promise is awaited; a rejection becomes the short error line. */
  readonly onAction: () => unknown;
  /** A word to show with a check for a moment after a success (a copy: "Copied"). Needs a string label. */
  readonly doneLabel?: string;
  /** Turn a failure into the line shown beside the button. An empty line shows nothing (the caller says it elsewhere). The default uses the error's own words. */
  readonly describeError?: BusyActionOptions['describeError'];
  /** Override the 150 ms before the spinner shows. */
  readonly spinnerAfterMs?: number;
}

export function ActionButton({
  onAction,
  doneLabel,
  describeError,
  spinnerAfterMs,
  icon,
  busyLabel,
  children,
  disabled,
  type = 'button',
  ...rest
}: ActionButtonProps): ReactNode {
  const { run, pending, spinner, done, error } = useBusyAction(onAction, {
    flashDone: doneLabel !== undefined,
    ...(describeError === undefined ? {} : { describeError }),
    ...(spinnerAfterMs === undefined ? {} : { spinnerAfterMs }),
  });
  const showDone = done && doneLabel !== undefined;
  const label: ReactNode =
    showDone && typeof children === 'string' ? (
      // The word that is not showing stays as an unseen ghost, so "Copy" and "Copied" take the same width.
      <span className="kt-btn__label" data-ghost={children}>
        {doneLabel}
      </span>
    ) : (
      children
    );
  return (
    <>
      <Button
        {...rest}
        type={type}
        icon={showDone ? <Check size={16} aria-hidden="true" /> : icon}
        busy={spinner}
        {...(busyLabel === undefined || showDone ? {} : { busyLabel })}
        disabled={disabled === true}
        aria-busy={pending ? true : undefined}
        aria-disabled={pending ? true : undefined}
        onClick={() => void run()}
      >
        {label}
      </Button>
      {error === null || error === '' ? null : (
        <span role="alert" className="text-meta text-err">
          {error}
        </span>
      )}
    </>
  );
}
