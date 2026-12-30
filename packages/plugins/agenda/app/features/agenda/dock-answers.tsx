/**
 * ONE TO THREE ANSWERS RIGHT ON THE MESSAGE BOX (the owner, 2026-12-26: "quick reply" is "the composer", and "MORE space for content"). The item
 * then only says what each answer means; the buttons stand at one place, whatever the item's length, so nobody scrolls to answer.
 *
 * ONE ROW exactly as wide as the box, equal parts, every answer filled alike (the badge alone says which one is recommended), 44 px high,
 * a label up to two lines, else all stand under each other. One exception: a yes that cannot be taken back is drawn as a danger, its no calm.
 *
 * {@link DockAct} is the one exception to the next line: a spec or a design on the item, whose button waits until it was read here.
 * What ALLOWS something stands here only where the page holds it until its whole text was read to the end; its yes that can last has four answers, which stand two
 * and two. Never here: a yes with a word to type and anything that needs more than one press. Those stay in the item, beside the words they are about.
 */
import { type ReactNode, useLayoutEffect, useRef } from 'react';
import { Button, noteRequestPress, useStoodStill } from '../../shell.ts';
import type { AskChoice } from './ask-need.tsx';

export interface DockAnswersProps {
  readonly choices: readonly AskChoice[];
  readonly pressed: string | null;
  readonly disabled: boolean;
  /** The question and its version, where an answer ALLOWS something: other words, or a row that moved, and its half second begins anew. */
  readonly still?: string | undefined;
  /** Such a press came too soon: nothing was sent, and the page says so. */
  readonly onSoon?: (() => void) | undefined;
}

/** A label may take this many lines in its button before ALL the answers stand under each other, each the whole width. */
const MOST_LINES = 2;

/** THE ACT OF THE ITEM IS ITS BOTTOM BUTTON (owner, 28 Dec 2026), with the line that says why it is off or what came of it. */
export function DockAct({
  act,
  busy,
}: {
  readonly act: { readonly choices: readonly AskChoice[]; readonly pressed: string | null; readonly line: ReactNode };
  readonly busy: boolean;
}) {
  return (
    <div data-dock-act="">
      {act.line}
      {act.choices.length === 0 ? null : <DockAnswers choices={act.choices} disabled={busy} pressed={act.pressed} />}
    </div>
  );
}

export function DockAnswers({ choices, pressed, disabled, still, onSoon }: DockAnswersProps) {
  const row = useRef<HTMLFieldSetElement | null>(null);
  const allowing = useRef((): Iterable<Element> => row.current?.querySelectorAll('[data-allows]') ?? []);
  const stood = useStoodStill(allowing, still);
  const press = (choice: AskChoice, button: Element): void => {
    // Held until its text was seen: the press leads to the text and answers nothing.
    if (choice.look !== undefined) {
      noteRequestPress();
      choice.look();
      return;
    }
    if (choice.allows === true) {
      if (!stood.may(button)) {
        onSoon?.();
        return;
      }
      stood.pressed();
    }
    choice.onPress();
  };
  const labels = choices.map(choice => choice.label).join('\n');
  // Measured before the first paint, and again when the page changes its width or the letters arrive: side by side first; if any label needs
  // more than two lines (or one word is wider than its button), every answer takes the whole width, one under the other.
  // biome-ignore lint/correctness/useExhaustiveDependencies: other labels are measured again.
  useLayoutEffect(() => {
    const element = row.current;
    if (element === null) return undefined;
    let here = true;
    const measure = (): void => {
      if (!here) return;
      element.removeAttribute('data-stack');
      const tooLong = [...element.querySelectorAll<HTMLElement>('.fy-dock-answer__label')].some(label => {
        const line = Number.parseFloat(getComputedStyle(label).lineHeight) || 20;
        return label.scrollHeight > line * MOST_LINES + 1 || label.scrollWidth > label.clientWidth;
      });
      if (tooLong) element.setAttribute('data-stack', '');
    };
    measure();
    const watch = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(measure);
    watch?.observe(element);
    void document.fonts?.ready.then(measure);
    return () => {
      here = false;
      watch?.disconnect();
    };
  }, [labels]);
  return (
    <fieldset
      aria-label="Answers"
      className="fy-dock-answers"
      data-dock-place="answers"
      data-pairs={choices.length > 3 ? '' : undefined}
      ref={row}
    >
      {choices.map(choice => (
        <Button
          busy={pressed === choice.key}
          className="fy-dock-answer"
          data-allows={choice.allows === true ? '' : undefined}
          data-answer={choice.key}
          data-recommended={choice.recommended === true ? '' : undefined}
          data-tone={choice.tone}
          disabled={disabled || (choice.held === true && choice.look === undefined)}
          key={choice.key}
          onClick={event => press(choice, event.currentTarget)}
          type="button"
          variant={choice.tone === 'danger' ? 'destructive' : choice.tone === 'calm' ? 'secondary' : 'primary'}
        >
          <span className="fy-dock-answer__label">{choice.look === undefined ? choice.label : 'See the request'}</span>
          {/* Every answer is filled alike; the recommended one carries "My pick" on its upper edge (never when it is the only answer). */}
          {choice.recommended === true && choices.length > 1 ? (
            <span aria-hidden="true" className="fy-dock-answer__badge">
              My pick
            </span>
          ) : null}
          {choice.recommended === true && choices.length > 1 ? <span className="sr-only">, my pick</span> : null}
        </Button>
      ))}
    </fieldset>
  );
}
