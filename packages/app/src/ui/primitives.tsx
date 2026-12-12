/**
 * The shared shadcn-shaped primitives every other shell component is built from.
 *
 * Ported from kteam `ui/src/components/Primitives.tsx`, silhouettes intact. The
 * load-bearing rule is that EVERY silhouette comes from a structural class
 * (`kt-btn`, `kt-panel`, `kt-input`, …) that reads role tokens from the theme
 * sheet. `data-variant` / `data-tone` carry ROLE and STATE only: a theme may
 * reshape a button into a 32px Neo block or a 26px Mission notched control, and
 * this file never learns which. There must never be a theme conditional here.
 *
 * Because these four are used by most of the app, changing them propagates the
 * design language for free — which is exactly why they are not allowed opinions.
 */

import { Children, type ComponentPropsWithRef, type ReactNode, useId } from 'react';
import { cn } from './lib/class-names.ts';
import { Spinner } from './spinner.tsx';

type ButtonRole = 'primary' | 'secondary' | 'quiet' | 'destructive' | 'destructive-quiet';
/**
 * The names the system had before the Onboarding redo (decision 9: `outline` -> `secondary`, `ghost` -> `quiet`, `danger` ->
 * `destructive-quiet`: today's `danger` is an outline with error ink, so the alias keeps the app looking as it did; O9 picks
 * `destructive` or `destructive-quiet` per call site). They render under their OWN name and the stylesheets draw each exactly as its
 * new twin, so nothing that reads `data-variant` changes before O9. The last O9 PR deletes the three names here and the
 * `[data-variant='ghost' | 'danger']` selectors in the stylesheets.
 */
type ButtonAlias = 'outline' | 'ghost' | 'danger';
type ButtonVariant = ButtonRole | ButtonAlias;
type ButtonSize = 'sm' | 'md' | 'lg';

export interface ButtonProps extends ComponentPropsWithRef<'button'> {
  /** primary = the ONE action that answers the page; secondary = a real alternative; quiet = Back/Cancel/Skip; destructive = the confirm INSIDE a confirm dialog; destructive-quiet = the button that STARTS a destructive act. */
  readonly variant?: ButtonVariant;
  readonly size?: ButtonSize;
  /**
   * The button is working. The busy mark REPLACES the icon in its own fixed slot and the label is the one that says what
   * it is doing, so the button is exactly as wide and as tall busy as idle (C59 O5: "the loader makes the button too big").
   * A busy button cannot be pressed twice: it is `aria-disabled` and ignores clicks, but is NOT `disabled`, because disabling the
   * focused button drops keyboard focus to the page in some browsers and the person loses their place.
   */
  readonly busy?: boolean;
  /** The icon in front of the label: a 16px mark. While `busy` the spinner takes its place. */
  readonly icon?: ReactNode;
  /**
   * What the label says while `busy`. The label that is NOT showing is kept as an invisible, zero-height ghost (CSS `attr()`),
   * so the button is as wide as the longer of the two and neither shows up twice in the text. Needs a string `children`.
   */
  readonly busyLabel?: string;
  /**
   * WHY the button is disabled, said out loud (rule 2: "disabled says why"). Drawn as a visible line (`.kt-btn-reason`, in
   * `--warn`) and wired with `aria-describedby`, so the person and a screen reader both get it. It shows only while the button
   * is disabled and `disabled` is the caller's (a busy button is working, not unavailable), and use it only when the missing
   * input is on the same screen. Needs a place to sit: the Button returns a fragment, the line goes straight after it.
   */
  readonly reason?: string;
}

export function Button({
  className,
  variant = 'outline',
  size = 'md',
  busy,
  icon,
  busyLabel,
  reason,
  children,
  disabled,
  onClick,
  'aria-describedby': describedBy,
  ...rest
}: ButtonProps) {
  const reasonId = useId();
  const shown = reason !== undefined && reason !== '' && disabled === true && busy !== true;
  const rich = busy !== undefined || icon !== undefined || busyLabel !== undefined;
  const working = busy === true;
  const ghost =
    busyLabel === undefined ? undefined : working ? (typeof children === 'string' ? children : undefined) : busyLabel;
  const button = (
    <button
      // `secondary` (and its old name `outline`) is the default and needs no data-variant: `.kt-btn`'s own resting style IS it.
      data-variant={variant === 'secondary' || variant === 'outline' ? undefined : variant}
      className={cn('kt-btn', size !== 'md' && `kt-btn--${size}`, className)}
      aria-busy={working ? true : undefined}
      aria-describedby={[describedBy, shown ? reasonId : undefined].filter(Boolean).join(' ') || undefined}
      disabled={disabled === true}
      aria-disabled={working ? true : undefined}
      onClick={
        working
          ? event => {
              // Busy: the press is swallowed (also an Enter or Space on a submit button, which would otherwise send the form).
              event.preventDefault();
            }
          : onClick
      }
      {...rest}
    >
      {rich ? (
        <>
          {icon === undefined && !working ? null : (
            <span className="kt-btn__lead" aria-hidden="true">
              {working ? (
                <Spinner
                  size={16}
                  className={variant === 'primary' || variant === 'destructive' ? 'fy-spinner--on-accent' : undefined}
                />
              ) : (
                icon
              )}
            </span>
          )}
          {busyLabel === undefined ? (
            children
          ) : (
            <span className="kt-btn__label" {...(ghost === undefined ? {} : { 'data-ghost': ghost })}>
              {working ? busyLabel : children}
            </span>
          )}
        </>
      ) : (
        children
      )}
    </button>
  );
  return shown ? (
    <>
      {button}
      <span id={reasonId} className="kt-btn-reason">
        {reason}
      </span>
    </>
  ) : (
    button
  );
}

export type BadgeTone = 'ok' | 'warn' | 'err' | 'pend' | 'accent';

export interface BadgeProps extends ComponentPropsWithRef<'span'> {
  readonly tone?: BadgeTone;
}

/**
 * The tone→colour map lives in `.kt-badge[data-tone=…]` so a theme can make
 * badges pills or hard-edged blocks without this component growing a geometry
 * opinion.
 */
export function Badge({ className, tone = 'pend', children, title, ...rest }: BadgeProps) {
  // A label is whatever the person typed, so it may be longer than the line: each text child sits in its own
  // `kt-badge__text` (the part that shortens with an ellipsis; an icon beside it never does), and when the whole
  // label is one string it is also the tooltip, so the full text stays reachable.
  const only = Children.count(children) === 1 ? children : undefined;
  return (
    <span
      data-tone={tone}
      className={cn('kt-badge', className)}
      title={title ?? (typeof only === 'string' ? only : undefined)}
      {...rest}
    >
      {Children.map(children, child =>
        typeof child === 'string' || typeof child === 'number' ? (
          <span className="kt-badge__text">{child}</span>
        ) : (
          child
        ),
      )}
    </span>
  );
}

/**
 * NOT `.kt-panel--clipped`: clipping is opt-in, because a clipped panel also
 * clips descendant popovers and focus rings.
 */
export function Card({ className, ...rest }: ComponentPropsWithRef<'div'>) {
  return <div className={cn('kt-panel', className)} {...rest} />;
}

/** Panel header row — the divider treatment is themed. */
export function PanelHeader({ className, ...rest }: ComponentPropsWithRef<'div'>) {
  return <div className={cn('kt-panel__header', className)} {...rest} />;
}

/** Panel body — owns the themed padding. Density is a design statement, not a preference. */
export function PanelBody({ className, ...rest }: ComponentPropsWithRef<'div'>) {
  return <div className={cn('kt-panel__body', className)} {...rest} />;
}

/**
 * `.kt-input` sizes its text from `--text-input`, which the theme sheet composes
 * as max(theme value, --input-font-floor). On a phone that can never resolve
 * below 16px, so iOS never focus-zooms and the viewport meta does not need
 * `maximum-scale` (which would break pinch-zoom, WCAG 1.4.4).
 *
 * No `focus:outline-none`: that pattern made the translucent ring the ONLY focus
 * indicator, measured at 1.5–2.9:1 across the theme families. `:focus-visible`
 * in the global sheet draws the real tokenised ring.
 */
export function Textarea({ className, ...rest }: ComponentPropsWithRef<'textarea'>) {
  return <textarea className={cn('kt-input', 'resize-y', className)} {...rest} />;
}

/** The shared quiet label for table headers, group headings and section titles. */
export function Label({ className, ...rest }: ComponentPropsWithRef<'span'>) {
  return <span className={cn('kt-label', className)} {...rest} />;
}

/** Button-group helper for header actions. */
export function ActionGroup({ className, ...rest }: ComponentPropsWithRef<'div'>) {
  return <div className={cn('flex flex-wrap items-center gap-sm', className)} {...rest} />;
}
