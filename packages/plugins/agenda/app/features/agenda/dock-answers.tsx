/**
 * ONE TO THREE ANSWERS RIGHT ON THE MESSAGE BOX (the owner, 2026-12-26: "quick reply" is "the composer", and "MORE space for content"). The item
 * then only says what each answer means; the buttons stand at one place, whatever the item's length, so nobody scrolls to answer.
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
  /** Whether every label fits its button in one line, measured; when one does not, the item draws the answers itself. */
  readonly fits: boolean;
  readonly onFits: (fits: boolean) => void;
}

export function DockAnswers({ choices, pressed, disabled, fits, onFits }: DockAnswersProps) {
  const row = useRef<HTMLFieldSetElement | null>(null);
  const labels = choices.map(choice => choice.label).join('\n');
  // Measured before the first paint, and again when the page changes its width or the letters arrive.
  // biome-ignore lint/correctness/useExhaustiveDependencies: other labels are measured again.
  useLayoutEffect(() => {
    const element = row.current;
    if (element === null) return undefined;
    let here = true;
    const measure = (): void => {
      if (!here) return;
      const cut = [...element.querySelectorAll<HTMLElement>('.fy-dock-answer__label')].some(
        label => label.scrollWidth > label.clientWidth,
      );
      onFits(!cut && element.scrollWidth <= element.clientWidth);
    };
    measure();
    const watch = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(measure);
    watch?.observe(element);
    void document.fonts?.ready.then(measure);
    return () => {
      here = false;
      watch?.disconnect();
    };
  }, [labels, onFits]);
  return (
    // Too long for one line: the row stays only as its own measure, without height and out of reach, so a wider page brings it back.
    <fieldset
      aria-label="Answers"
      className="fy-dock-answers"
      data-dock-place={fits ? 'answers' : undefined}
      data-measure={fits ? undefined : ''}
      inert={!fits}
      ref={row}
    >
      {choices.map(choice => (
        <Button
          busy={pressed === choice.key}
          className="fy-dock-answer"
          data-answer={fits ? choice.key : undefined}
          data-recommended={fits && choice.recommended === true ? '' : undefined}
          disabled={disabled}
          key={choice.key}
          onClick={choice.onPress}
          type="button"
          variant="secondary"
        >
          {choice.recommended === true ? <span aria-hidden="true" className="fy-dock-answer__pick" /> : null}
          <span className="fy-dock-answer__label">{choice.label}</span>
          {choice.recommended === true ? <span className="sr-only">, my pick</span> : null}
        </Button>
      ))}
    </fieldset>
  );
}
