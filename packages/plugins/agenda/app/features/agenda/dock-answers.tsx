/**
 * ONE TO THREE ANSWERS RIGHT ON THE MESSAGE BOX (the owner, 2026-12-26: "quick reply" is "the composer", and "MORE space for content"). The item
 * then only says what each answer means; the buttons stand at one place, whatever the item's length, so nobody scrolls to answer.
 *
 * ONE ROW exactly as wide as the box, equal parts, every answer filled alike (the badge alone says which one is recommended), 44 px high,
 * a label up to two lines, else all stand under each other.
 *
 * Never here: what ALLOWS something (a permission, a Request's yes, a yes with a word to type), more than three, and anything that needs
 * more than one press. Those stay in the item, beside the words they are about.
 */
import { useLayoutEffect, useRef } from 'react';
import { Button } from '../../shell.ts';
import type { AskChoice } from './ask-need.tsx';

/** How many answers still stand side by side over the box. */
export const MOST_IN_DOCK = 3;

export interface DockAnswersProps {
  readonly choices: readonly AskChoice[];
  readonly pressed: string | null;
  readonly disabled: boolean;
  /** No longer read: the row always stands on the box (a label that needs more than two lines puts ALL answers under each other). */
  readonly fits?: boolean;
  /** No longer read, see `fits`. */
  readonly onFits?: (fits: boolean) => void;
}

/** A label may take this many lines in its button before ALL the answers stand under each other, each the whole width. */
const MOST_LINES = 2;

export function DockAnswers({ choices, pressed, disabled }: DockAnswersProps) {
  const row = useRef<HTMLFieldSetElement | null>(null);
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
    <fieldset aria-label="Answers" className="fy-dock-answers" data-dock-place="answers" ref={row}>
      {choices.map(choice => (
        <Button
          busy={pressed === choice.key}
          className="fy-dock-answer"
          data-answer={choice.key}
          data-recommended={choice.recommended === true ? '' : undefined}
          disabled={disabled}
          key={choice.key}
          onClick={choice.onPress}
          type="button"
          variant="primary"
        >
          <span className="fy-dock-answer__label">{choice.label}</span>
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
