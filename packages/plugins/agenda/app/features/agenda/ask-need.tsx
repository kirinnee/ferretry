/**
 * "WHAT I NEED FROM YOU", the one part of an open ask the owner acts in: the ask in the raiser's words, then the OPTIONS BELOW it,
 * every one the same size and in the order of the text, each one button that says what it means; the ferret's pick only wears a small
 * "My pick" badge, never a fill. Skip, Later, Copy link and Not needed are not here: they are the clock and "…" on top of the page
 * (`ask-top.tsx`); only the question Not needed asks is, in place of the options' tail. Both kinds of ask draw this one part: a plain
 * ask's answers and an agenda round's choices.
 */

import { MessageCircleQuestion } from 'lucide-react';
import { Fragment, type ReactNode, useId } from 'react';
import { Button } from '../../shell.ts';

/** One answer the owner can press. */
export interface AskChoice {
  readonly key: string;
  readonly label: string;
  /** What picking it means, under its label. */
  readonly detail?: string | undefined;
  readonly recommended?: boolean;
  readonly onPress: () => void;
}

/** The longest label that still stands in a row of two or three. */
const SHORT = 16;

/** The button that was pressed is gone, so the focus goes to the harmless answer. */
const focusOnce = (button: HTMLButtonElement | null): void => button?.focus({ preventScroll: true });

/** "it is free today." and "The spec is right." both read after "because": a leading capital that starts a plain word goes down, the closing stop goes. */
const because = (why: string): string => {
  const text = why.trim().replace(/[.]$/u, '');
  return /^[A-Z][a-z]/u.test(text) ? `${text.charAt(0).toLowerCase()}${text.slice(1)}` : text;
};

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
  /** "Close it without an answer?", asked once, in the page, after Not needed. */
  readonly closing?: { readonly close: () => void; readonly keep: () => void } | undefined;
  /** The "What I need from you" heading and its Ask: false where the item page draws that heading itself (it is said once). */
  readonly titled?: boolean;
  /** A risky yes: the option `key` counts only with `text` typed in full, in a field right above its button. */
  readonly confirm?:
    | {
        readonly key: string;
        readonly text: string;
        readonly typed: string;
        readonly onTyped: (typed: string) => void;
      }
    | undefined;
  /** One line under the options: what to type first, that it was sent, or the machine's refusal. */
  readonly note?: ReactNode;
  /** A notice asks nothing: no "What I need from you" heading, only what it offers (Got it). */
  readonly asksNothing?: boolean;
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
  closing,
  confirm,
  note,
  titled = true,
  asksNothing = false,
}: AskNeedProps) {
  /** Two or three short answers stand in one row, all the same width; the rest are a list, one under the other, all the same width. */
  const confirmField = useId();
  const listed =
    confirm !== undefined ||
    choices.length > 3 ||
    choices.some(choice => choice.detail !== undefined || choice.label.length > SHORT);
  /** "Why" belongs to the picked option: inside its button, quiet, in a list; directly under the row, naming the pick, when the answers stand side by side. */
  const picked =
    whyLabel === 'Why:' && why !== undefined ? choices.find(choice => choice.recommended === true) : undefined;
  return (
    <section
      aria-label={asksNothing ? 'Got it' : titled ? 'What I need from you' : 'Answers'}
      className="fy-ask-need"
      data-ask-answer=""
      data-asks-nothing={asksNothing ? '' : undefined}
    >
      {titled && !asksNothing ? (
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
      ) : null}
      {children}
      {owned}
      {choices.length === 0 ? null : (
        <div className="fy-ask-page__answers" data-listed={listed ? '' : undefined}>
          {choices.map(choice => (
            <Fragment key={choice.key}>
              {confirm?.key !== choice.key ? null : (
                <div className="fy-ask-confirm" data-ask-confirm="">
                  <label htmlFor={confirmField}>
                    To pick “{choice.label}”, type: <strong className="fy-ask-confirm__word">{confirm.text}</strong>
                  </label>
                  {/* A phone's keyboard must not change the word: no capital, no correction. Enter sends nothing. */}
                  <input
                    autoCapitalize="none"
                    autoComplete="off"
                    autoCorrect="off"
                    data-ask-confirm-word=""
                    disabled={disabled}
                    id={confirmField}
                    maxLength={200}
                    onChange={event => confirm.onTyped(event.target.value)}
                    spellCheck={false}
                    type="text"
                    value={confirm.typed}
                  />
                </div>
              )}
              <Button
                busy={pressed === choice.key}
                className="fy-ask-choice"
                data-answer={choice.key}
                data-recommended={choice.recommended === true ? '' : undefined}
                disabled={disabled || (confirm?.key === choice.key && confirm.typed.trim() !== confirm.text)}
                onClick={choice.onPress}
                type="button"
                variant="secondary"
              >
                <span className="fy-ask-choice__words">
                  <span className="fy-ask-choice__top">
                    <span className="fy-ask-choice__label">{choice.label}</span>
                    {choice.recommended === true ? <span className="fy-ask-choice__mark">My pick</span> : null}
                  </span>
                  {choice.detail === undefined ? null : <span className="fy-ask-choice__detail">{choice.detail}</span>}
                  {listed && choice === picked ? (
                    <span className="fy-ask-choice__why" data-ask-recommend="">
                      {why}
                    </span>
                  ) : null}
                </span>
              </Button>
            </Fragment>
          ))}
        </div>
      )}
      {why === undefined || (listed && picked !== undefined) ? null : picked === undefined ? (
        <p className="fy-ask-need__why" data-ask-recommend="">
          <strong>{whyLabel}</strong> {why}
        </p>
      ) : (
        <p className="fy-ask-need__why" data-ask-recommend="">
          <strong>{picked.label}</strong>, because {because(why)}
        </p>
      )}
      {note}
      {closing === undefined ? null : (
        <div className="fy-ask-page__tools" data-ask-closing="">
          <p className="fy-ask-page__line" role="status">
            Close it without an answer?
          </p>
          <Button data-ask-close-it="" onClick={closing.close} size="sm" type="button">
            Close it
          </Button>
          <Button data-ask-keep="" onClick={closing.keep} ref={focusOnce} size="sm" type="button" variant="quiet">
            Keep it open
          </Button>
        </div>
      )}
    </section>
  );
}

/**
 * The options of a question as plain words, for a device that reads and chats and answers nothing: each label with what picking it means, which
 * one is the pick, and why. No button, nothing to press.
 */
export function LimitedOptions({
  choices,
  why,
}: {
  readonly choices: readonly Pick<AskChoice, 'key' | 'label' | 'detail' | 'recommended'>[];
  readonly why: string | undefined;
}) {
  if (choices.length === 0) return null;
  return (
    <div className="fy-ask-page__options" data-ask-options-read="">
      <ul className="fy-ask-page__optionList">
        {choices.map(choice => (
          <li data-option={choice.key} key={choice.key}>
            <strong>{choice.label}</strong>
            {choice.recommended === true ? ' (my pick)' : ''}
            {choice.detail === undefined ? null : <span className="fy-ask-page__optionDetail"> {choice.detail}</span>}
          </li>
        ))}
      </ul>
      {why === undefined || why === '' ? null : <p className="fy-ask-page__line">Why: {why}</p>}
    </div>
  );
}
