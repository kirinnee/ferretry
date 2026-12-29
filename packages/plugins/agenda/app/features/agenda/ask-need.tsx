/**
 * "WHAT I NEED FROM YOU", the one part of an open ask the owner acts in: the ask in the raiser's words, then the OPTIONS BELOW it,
 * every one the same size and in the order of the text, each one button that says what it means; the ferret's pick only wears a small
 * "My pick" badge, never a fill. Skip, Later, Copy link and Not needed are not here: they are the clock and "…" on top of the page
 * (`ask-top.tsx`). Both kinds of ask draw this one part: a plain ask's answers and an agenda round's choices.
 */

import { Fragment, type ReactNode, useId } from 'react';
import { repeats } from '../../lib/ask-view.ts';
import { Button, SegmentSign, segmentById } from '../../shell.ts';
import { useAnswersWatched } from './answers-below.tsx';

/** One answer the owner can press. */
export interface AskChoice {
  readonly key: string;
  readonly label: string;
  /** What picking it means, under its label. */
  readonly detail?: string | undefined;
  readonly recommended?: boolean;
  /** This one alone cannot be pressed now (a plan's yes while its text is not on the screen). */
  readonly held?: boolean;
  /** `danger`: this press cannot be taken back; `calm`: the harmless answer beside it. */
  readonly tone?: 'danger' | 'calm' | undefined;
  /** In a list: shares its line with the short answer next to it. */
  readonly half?: boolean;
  readonly onPress: () => void;
}

/** The longest label that still stands in a row of two or three. */
const SHORT = 16;

/** "it is free today." and "The spec is right." both read after "because": a leading capital that starts a plain word goes down, the closing stop goes. */
const because = (why: string): string => {
  const text = why.trim().replace(/[.]$/u, '');
  return /^[A-Z][a-z]/u.test(text) ? `${text.charAt(0).toLowerCase()}${text.slice(1)}` : text;
};

/** The answers as buttons: THE ONE ROW of them, in the item or at the foot of the pages it is about (`words` left out: the item says what each one means). */
export function AskChoices({
  choices,
  pressed,
  disabled,
  listed = choices.length > 3 || choices.some(choice => choice.label.length > SHORT),
  confirm,
  words,
  onBelow,
}: Pick<AskNeedProps, 'choices' | 'pressed' | 'disabled' | 'confirm' | 'onBelow'> & {
  /** One under the other, each the whole width. */
  readonly listed?: boolean;
  /** What stands under the label inside the button. */
  readonly words?: (choice: AskChoice) => ReactNode;
}) {
  const confirmField = useId();
  const watched = useAnswersWatched(choices.length > 1 ? choices.map(choice => choice.key).join('\n') : '', onBelow);
  return (
    <div className="fy-ask-page__answers" data-listed={listed ? '' : undefined} ref={watched}>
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
                data-warn-confirm=""
                disabled={disabled || choice.held === true}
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
            data-half={listed && choice.half === true ? '' : undefined}
            data-got-it={choices.length === 1 && choice.label === 'Got it' ? '' : undefined}
            data-recommended={choice.recommended === true ? '' : undefined}
            data-warn-confirm={confirm?.key === choice.key ? '' : undefined}
            disabled={
              disabled || choice.held === true || (confirm?.key === choice.key && confirm.typed.trim() !== confirm.text)
            }
            onClick={choice.onPress}
            type="button"
            variant={
              choice.tone === 'danger'
                ? 'destructive'
                : choices.length === 1 && choice.label === 'Got it'
                  ? 'primary'
                  : 'secondary'
            }
          >
            <span className="fy-ask-choice__words">
              <span className="fy-ask-choice__top">
                <span className="fy-ask-choice__label">{choice.label}</span>
                {choice.recommended === true ? <span className="fy-ask-choice__mark">My pick</span> : null}
              </span>
              {words?.(choice)}
            </span>
          </Button>
        </Fragment>
      ))}
    </div>
  );
}

export interface AskNeedProps {
  /** The ask itself, drawn as prose by the page. */
  readonly children?: ReactNode;
  readonly choices: readonly AskChoice[];
  /** The buttons stand on the message box (`DockAnswers`): here the answers are only words, what each one means. */
  readonly asWords?: boolean;
  /** The key whose answer is in flight; `null` when none is. */
  readonly pressed: string | null;
  readonly disabled: boolean;
  /** Why the recommended one is recommended. */
  readonly why?: string | undefined;
  /** What that line is: the reason for a marked option, or the pick itself where there is no option to mark. */
  readonly whyLabel?: string;
  /** The controls of the plugin that owns the answer, in place of the choices. */
  readonly owned?: ReactNode;
  /** What follows the answer ("Then: ..."): small and quiet, right under the answers. */
  readonly after?: string | undefined;
  /** What a yes does, in one line right above the buttons: only where it deletes, costs money or goes public (`saysHeavy`). */
  readonly yes?: string | undefined;
  /** The "What I need from you" heading (for a screen reader): false where the item page draws that heading itself (it is said once). */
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
  /** The words a Got it carries (its need, when it says more than the title): drawn once, under "For you to know", over the button. */
  readonly knowWords?: ReactNode;
  /**
   * Whether there are words of an ask to put in the card (the ferret's own, or a program's facts). Without them there is NO card: the answers stand by
   * themselves under the parts above. Default: there are.
   */
  readonly hasAsk?: boolean;
  /**
   * Which part of the need this draws: the CARD (the ask in a few words, never a field or a button), the ANSWERS (options, buttons and a form, in the whole width,
   * under the last top card), or `both` in one frame (a notice, a Got it, and every older caller).
   */
  readonly part?: 'card' | 'answers' | 'both';
  /** The id the answers carry, which "3 questions below" jumps to. */
  readonly answersId?: string;
  /** Where the questions stand: "3 questions below", a press jumps there. */
  readonly below?: string | undefined;
  /** A program asks: what follows the answer stands INSIDE this card, before any form and button (the page puts it in the children after the facts), not under the card. */
  readonly afterInside?: boolean;
  /** An item with a page: what follows the answer is one small line under the answers, no card. */
  readonly afterSmall?: boolean;
  /** "Because" stands before the reason of a pick only where a FERRET gave it as a reason; a program's sentence is no reason and stands as written. */
  readonly becausePrefix?: boolean;
  /** Told how many of several answers end below the edge of the page (`AnswersBelow` then says so). */
  readonly onBelow?: ((below: number | undefined) => void) | undefined;
}

/**
 * What follows the answer. An item with a page says it in one small line under its answers (`small`): they are what is read, and it is looked at when the
 * choice is made. Without a page it is the card "What happens after your answer", right under the question.
 */
export const AfterLine = ({ words, small = false }: { readonly words: string; readonly small?: boolean }) => {
  const segment = segmentById('after');
  const said = words.replace(/^Then: /u, '');
  if (small)
    return (
      <p className="fy-ask-after" data-agenda-after="" data-ask-part="after">
        <span className="fy-ask-after__name">After your answer:</span> {said}
      </p>
    );
  return (
    <section aria-label={segment.name} className="fy-ask-part" data-ask-part="after" data-seg="after">
      <div className="fy-ask-part__box">
        <div className="fy-ask-part__text">
          <div className="fy-ask-part__head">
            <h2 className="fy-ask-part__label">
              <span aria-hidden="true" className="fy-ask-part__sign" data-seg-sign="after">
                <SegmentSign segment={segment} />
              </span>
              {segment.name}
            </h2>
          </div>
          <div className="fy-ask-part__prose">
            <p className="fy-ask-page__line" data-agenda-after="">
              {said}
            </p>
          </div>
        </div>
      </div>
    </section>
  );
};

/** The reason of a pick as it is read: "Because ..." before a FERRET's own reason (not twice if it begins so), a program's sentence exactly as written. */
export const reasonWords = (why: string, ferretsOwn: boolean): string =>
  !ferretsOwn || /^because\b/iu.test(why.trim()) ? why : `Because ${because(why)}.`;

/** The small print of an answer, unless it only says the label again. */
const detailOfChoice = (choice: AskChoice): string | undefined =>
  choice.detail === undefined || repeats(choice.detail, [choice.label]) ? undefined : choice.detail;

/** The choices say more than their buttons (they stand in words, the buttons being on the message box): they are a card of their own, "Your choices". */
export const choicesStandAlone = (choices: readonly AskChoice[], asWords: boolean): boolean =>
  asWords && choices.some(choice => detailOfChoice(choice) !== undefined);

/** The need's card: its name and sign over (or beside, from 640 px) its words and its answers. Without a card (a notice, a part that is titled elsewhere) there is no frame at all. */
function NeedFrame({ card, children }: { readonly card: boolean; readonly children: ReactNode }) {
  if (!card) return <>{children}</>;
  const need = segmentById('need');
  return (
    <div className="fy-ask-part__box">
      <div className="fy-ask-part__text">
        <div className="fy-ask-part__head">
          <h2 className="fy-ask-part__label">
            <span aria-hidden="true" className="fy-ask-part__sign" data-seg-sign="need">
              <SegmentSign segment={need} />
            </span>
            {need.name}
          </h2>
        </div>
        <div className="fy-ask-need__body">{children}</div>
      </div>
    </div>
  );
}

export function AskNeed({
  children,
  choices,
  asWords = false,
  pressed,
  disabled,
  why: reason,
  whyLabel = 'Why:',
  owned,
  after,
  yes,
  confirm,
  note,
  titled = true,
  asksNothing = false,
  knowWords,
  hasAsk = true,
  part = 'both',
  answersId,
  below,
  afterInside = false,
  afterSmall = false,
  becausePrefix = true,
  onBelow,
}: AskNeedProps) {
  /** The small print of an answer, unless it only says the label again. */
  const detailOf = (choice: AskChoice): string | undefined =>
    choice.detail === undefined || repeats(choice.detail, [choice.label]) ? undefined : choice.detail;
  const said = asWords && choices.some(choice => detailOf(choice) !== undefined);
  /** Two or three short answers stand in one row, all the same width; the rest are a list, one under the other, all the same width. */
  const listed =
    said ||
    confirm !== undefined ||
    choices.length > 3 ||
    choices.some(choice => detailOf(choice) !== undefined || choice.label.length > SHORT);
  /** "Why" belongs to the picked option: inside its button, quiet, in a list; directly under the row, naming the pick, when the answers stand side by side. */
  const recommended = choices.find(choice => choice.recommended === true);
  /** The reason of the pick, unless its own button says those words already. */
  const why =
    reason === undefined || (recommended !== undefined && repeats(reason, [recommended.label, recommended.detail]))
      ? undefined
      : reason;
  const picked = whyLabel === 'Why:' && why !== undefined ? recommended : undefined;
  const card = titled && !asksNothing && hasAsk;
  const choicesCard = card && said;
  const choicesList = said ? (
    <ul className="fy-ask-said" data-ask-said="">
      {choices.map(choice => (
        <li key={choice.key}>
          <span className="fy-ask-choice__top">
            <span className="fy-ask-choice__label">{choice.label}</span>
            {choice.recommended === true ? <span className="fy-ask-choice__mark">My pick</span> : null}
          </span>
          {detailOf(choice) === undefined ? null : <span className="fy-ask-choice__detail">{detailOf(choice)}</span>}
          {choice === picked ? (
            <span className="fy-ask-choice__why" data-ask-recommend="">
              {reasonWords(why as string, becausePrefix)}
            </span>
          ) : null}
        </li>
      ))}
    </ul>
  ) : null;
  /** What the owner acts in: the options and buttons, the reason, a note, the closing question (and a form, which the page passes as children). */
  const answersBody = (
    <>
      {owned}
      {choicesCard ? null : choicesList}
      {yes === undefined || choices.length === 0 ? null : (
        <p className="fy-ask-need__yes" data-ask-yes="">
          {yes}
        </p>
      )}
      {choices.length === 0 || asWords ? null : (
        <AskChoices
          choices={choices}
          confirm={confirm}
          disabled={disabled}
          listed={listed}
          onBelow={onBelow}
          pressed={pressed}
          words={choice => (
            <>
              {detailOf(choice) === undefined ? null : (
                <span className="fy-ask-choice__detail">{detailOf(choice)}</span>
              )}
              {listed && choice === picked ? (
                <span className="fy-ask-choice__why" data-ask-recommend="">
                  {reasonWords(why as string, becausePrefix)}
                </span>
              ) : null}
            </>
          )}
        />
      )}
      {why === undefined || (listed && picked !== undefined) ? null : picked === undefined ? (
        <p className="fy-ask-need__why" data-ask-recommend="">
          <strong>{whyLabel}</strong> {why}
        </p>
      ) : (
        <p className="fy-ask-need__why" data-ask-recommend="">
          <strong>{picked.label}</strong>
          {/* A program's sentence stands as written; a ferret's reason that begins with Because is not said twice. */}
          {becausePrefix && !/^because\b/iu.test(why.trim()) ? `, because ${because(why)}` : ` ${why}`}
        </p>
      )}
      {note}
    </>
  );
  // A line over nothing is not drawn: "For you to know" stands only where there are words under it.
  const know =
    asksNothing && choices.length > 0 && knowWords !== undefined ? (
      <>
        <p className="fy-ask-need__know" data-ask-know="">
          For you to know
        </p>
        <div className="fy-ask-need__know-words" data-ask-know-words="">
          {knowWords}
        </div>
      </>
    ) : null;
  const sectionProps = {
    'aria-label': asksNothing ? 'Got it' : titled ? 'What I need from you' : 'Answers',
    'data-ask-answer': '',
    'data-asks-nothing': asksNothing ? '' : undefined,
  } as const;
  const choicesSection = choicesCard ? (
    <section aria-label="Your choices" className="fy-ask-part" data-ask-part="choices" data-seg="choices">
      <div className="fy-ask-part__box">
        <div className="fy-ask-part__text">
          <div className="fy-ask-part__head">
            <h2 className="fy-ask-part__label">
              <span aria-hidden="true" className="fy-ask-part__sign" data-seg-sign="choices">
                <SegmentSign segment={segmentById('choices')} />
              </span>
              Your choices
            </h2>
          </div>
          <div className="fy-ask-part__prose">{choicesList}</div>
        </div>
      </div>
    </section>
  ) : null;
  const afterLine =
    after === undefined || (afterInside && !choicesCard) ? null : <AfterLine small={afterSmall} words={after} />;
  /** The top card: the ask in a few words, and where the questions stand ("3 questions below", a press jumps there). Never a field or a button. */
  if (part === 'card')
    return (
      <>
        {card ? (
          <section
            {...sectionProps}
            aria-label="What I need from you"
            className="fy-ask-need"
            data-ask-need-card=""
            data-seg="need"
            data-ask-answer={undefined}
          >
            <NeedFrame card>
              {children}
              {below === undefined || answersId === undefined ? null : (
                <button
                  className="fy-ask-need__below"
                  data-ask-below=""
                  onClick={() => document.getElementById(answersId)?.scrollIntoView({ block: 'start' })}
                  type="button"
                >
                  {below} ↓
                </button>
              )}
            </NeedFrame>
          </section>
        ) : null}
        {choicesSection}
        {afterSmall ? null : afterLine}
      </>
    );
  /** The answers, under the last top card, in the whole width. */
  if (part === 'answers')
    return (
      <section
        {...sectionProps}
        aria-label={asksNothing ? 'Got it' : 'Answers'}
        className="fy-ask-need fy-ask-answers"
        data-ask-answers=""
        id={answersId}
      >
        {know}
        {children}
        {answersBody}
        {afterSmall ? afterLine : null}
      </section>
    );
  return (
    <>
      <section {...sectionProps} className="fy-ask-need" {...(card ? { 'data-seg': 'need' } : {})}>
        <NeedFrame card={card}>
          {know}
          {children}
          {answersBody}
        </NeedFrame>
      </section>
      {choicesSection}
      {afterLine}
    </>
  );
}
