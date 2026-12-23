/**
 * "WHAT I NEED FROM YOU", the one part of an open ask the owner acts in: the ask in the raiser's words, then the OPTIONS BELOW it,
 * each one button that says what it means, the recommended one marked with its reason; then, quiet, Skip (it stays open), one small "Later"
 * menu with the times. Both kinds of ask draw this one part: a plain ask's answers and an agenda round's choices.
 */

import { ChevronDown, MessageCircleQuestion } from 'lucide-react';
import { type ReactNode, useRef, useState } from 'react';
import { Button, ContextMenu } from '../../shell.ts';

/** One answer the owner can press. */
export interface AskChoice {
  readonly key: string;
  readonly label: string;
  /** What picking it means, under its label. */
  readonly detail?: string | undefined;
  readonly recommended?: boolean;
  /** The main answer of an ask that recommends nothing (Done, Got it): drawn filled. */
  readonly primary?: boolean;
  /** Sort quickly: the way a finger (or arrow key) gives this answer, drawn on its button so the direction is never a guess. */
  readonly arrow?: '←' | '↑' | '→' | undefined;
  readonly onPress: () => void;
}

interface AskLater {
  readonly key: string;
  readonly label: string;
  readonly onPress: () => void;
}

const HOUR = 3_600_000;
/** The times "Later" offers. */
export const SNOOZES: readonly { readonly label: string; readonly ms: number }[] = [
  { label: 'In 1 hour', ms: HOUR },
  { label: 'In 4 hours', ms: 4 * HOUR },
  { label: 'Tomorrow', ms: 24 * HOUR },
];

/** The button that was pressed is gone, so the focus goes to the harmless answer. */
const focusOnce = (button: HTMLButtonElement | null): void => button?.focus({ preventScroll: true });

function LaterMenu({ items, disabled }: { readonly items: readonly AskLater[]; readonly disabled: boolean }) {
  const trigger = useRef<HTMLButtonElement | null>(null);
  const [at, setAt] = useState<{ readonly x: number; readonly y: number } | null>(null);
  return (
    <>
      <Button
        aria-expanded={at !== null}
        aria-haspopup="menu"
        data-ask-later=""
        disabled={disabled}
        onClick={() => {
          const box = trigger.current?.getBoundingClientRect();
          setAt(at === null ? { x: box?.left ?? 0, y: (box?.bottom ?? 0) + 4 } : null);
        }}
        ref={trigger}
        size="sm"
        type="button"
        variant="quiet"
      >
        Later
        <ChevronDown aria-hidden="true" size={14} />
      </Button>
      <ContextMenu
        anchor={at ?? { x: 0, y: 0 }}
        ariaLabel="Show it again later"
        items={items.map(item => ({ key: item.key, label: item.label, onSelect: item.onPress }))}
        onClose={() => setAt(null)}
        open={at !== null}
        triggerRef={trigger}
      />
    </>
  );
}

export interface AskNeedProps {
  /** The ask itself, drawn as prose by the page. */
  readonly children?: ReactNode;
  readonly choices: readonly AskChoice[];
  /** The key whose answer is in flight; `null` when none is. */
  readonly pressed: string | null;
  readonly disabled: boolean;
  /** Why the recommended one is recommended. */
  readonly why?: string | undefined;
  /** What that line is: the reason for a marked option, or the pick itself where there is no option to mark. */
  readonly whyLabel?: string;
  /** The controls of the plugin that owns the answer, in place of the choices. */
  readonly owned?: ReactNode;
  /** Puts a quote of the ask into the composer, as every other part does. */
  readonly onAsk?: (() => void) | undefined;
  /** Goes on and leaves it open: nothing is sent. */
  readonly onSkip?: (() => void) | undefined;
  /** Closes it unanswered, once the owner has said so a second time. */
  readonly onNotNeeded?: (() => void) | undefined;
  /** The version on screen: "Close it without an answer?" is only ever asked about these words. */
  readonly version?: number | undefined;
  readonly later?: readonly AskLater[];
  /** One line under the options: what to type first, that it was sent, or the machine's refusal. */
  readonly note?: ReactNode;
}

export function AskNeed({
  children,
  choices,
  pressed,
  disabled,
  why,
  whyLabel = 'Why:',
  owned,
  onAsk,
  onSkip,
  onNotNeeded,
  version = 0,
  later = [],
  note,
}: AskNeedProps) {
  /** "Not needed" was pressed on this version: the item is closed by the next press, and a rewrite takes the question away. */
  const [sureOf, setSureOf] = useState<number | null>(null);
  const sure = onNotNeeded !== undefined && !disabled && sureOf === version;
  /** Answers that say what they mean are a list, one under the other; bare ones (Yes, No) stay on one row. */
  const listed =
    choices.some(choice => choice.detail !== undefined || choice.arrow !== undefined) || choices.length > 3;
  return (
    <section aria-label="What I need from you" className="fy-ask-need" data-ask-answer="">
      <div className="fy-ask-part__head">
        <h2 className="fy-ask-part__label fy-ask-need__label">What I need from you</h2>
        {onAsk === undefined ? null : (
          <Button
            aria-label="Ask about: What I need from you"
            className="fy-ask-part__ask"
            data-ask-about="need"
            icon={<MessageCircleQuestion aria-hidden="true" size={15} />}
            onClick={onAsk}
            size="sm"
            type="button"
            variant="quiet"
          >
            Ask
          </Button>
        )}
      </div>
      {children}
      {owned}
      {choices.length === 0 ? null : (
        <div className="fy-ask-page__answers" data-listed={listed ? '' : undefined}>
          {choices.map(choice => {
            const filled = choice.recommended === true || choice.primary === true;
            return (
              <Button
                busy={pressed === choice.key}
                className="fy-ask-choice"
                data-answer={choice.key}
                data-primary={filled ? '' : undefined}
                data-recommended={choice.recommended === true ? '' : undefined}
                disabled={disabled}
                key={choice.key}
                onClick={choice.onPress}
                type="button"
                variant={filled && !listed ? 'primary' : 'secondary'}
              >
                <span className="fy-ask-choice__words">
                  <span className="fy-ask-choice__top">
                    <span className="fy-ask-choice__label">{choice.label}</span>
                    {choice.recommended === true ? <span className="fy-ask-choice__mark">Recommended</span> : null}
                    {choice.arrow === undefined ? null : (
                      <span aria-hidden="true" className="fy-ask-choice__arrow" data-arrow={choice.arrow}>
                        {choice.arrow}
                      </span>
                    )}
                  </span>
                  {choice.detail === undefined ? null : <span className="fy-ask-choice__detail">{choice.detail}</span>}
                </span>
              </Button>
            );
          })}
        </div>
      )}
      {why === undefined ? null : (
        <p className="fy-ask-need__why" data-ask-recommend="">
          <strong>{whyLabel}</strong> {why}
        </p>
      )}
      {note}
      {sure ? (
        <div className="fy-ask-page__tools" data-ask-closing="">
          <p className="fy-ask-page__line" role="status">
            Close it without an answer?
          </p>
          <Button
            data-ask-close-it=""
            onClick={() => {
              setSureOf(null);
              onNotNeeded();
            }}
            size="sm"
            type="button"
          >
            Close it
          </Button>
          <Button
            data-ask-keep=""
            onClick={() => setSureOf(null)}
            ref={focusOnce}
            size="sm"
            type="button"
            variant="quiet"
          >
            Keep it open
          </Button>
        </div>
      ) : onSkip === undefined && onNotNeeded === undefined && later.length === 0 ? null : (
        <div className="fy-ask-page__tools">
          {onSkip === undefined ? null : (
            <Button
              data-ask-skip=""
              onClick={onSkip}
              size="sm"
              title="Go on. It stays open."
              type="button"
              variant="quiet"
            >
              Skip
            </Button>
          )}
          {later.length === 0 ? null : <LaterMenu disabled={disabled} items={later} />}
          {onNotNeeded === undefined ? null : (
            <Button
              data-ask-not-needed=""
              disabled={disabled}
              onClick={() => setSureOf(version)}
              size="sm"
              title="Close it without an answer."
              type="button"
              variant="quiet"
            >
              Not needed
            </Button>
          )}
        </div>
      )}
    </section>
  );
}
