/**
 * STEP PROGRESS: one segment per stage of a stepper, the current one lit, and "<stage> · n of m" under the bar.
 *
 *   <StepProgress segments={[{ id: 'machine', label: 'Machine' }, { id: 'claude', label: 'Claude Code' }]}
 *     current="claude" step={3} of={7} />
 *
 * The bar is decorative; the one text line is what a screen reader hears (`role="progressbar"` carries `n of m`).
 * Segments before the current one are filled, so the bar reads left to right. Colour comes from theme tokens.
 * With `pages` the segments ARE the pages (one each), so the words "Step n of m · <label> — next: <label>" and the bar are one
 * reading, and the bar also carries the stepper's two exits (onboarding O3): the ‹ Back icon at the start and one quiet
 * *Finish later* at the end. They are the only place either lives, never the action row. The segments span exactly the column.
 */
import { ChevronLeft } from 'lucide-react';
import { Button } from '../ui/primitives.tsx';
import type { StepPageBack, StepPageLater } from './step-page-frame.tsx';

export interface StepSegment {
  readonly id: string;
  readonly label: string;
}

export interface StepProgressProps {
  readonly segments: readonly StepSegment[];
  /** The id of the segment the person is in. */
  readonly current: string;
  /** The page's place among the pages still ahead: `n` of `of` (skipped pages never count). */
  readonly step: number;
  readonly of: number;
  /** Set when each segment is one page (the setup flow): the words then say "page n of m", n being the lit segment's place. */
  readonly pages?: true;
  /** With `pages`: the label of the page after this one (nothing on the last page), said as "— next: <label>". */
  readonly nextLabel?: string;
  /** The ‹ icon at the start of the bar (44 x 44, "Back"); absent on the first page. */
  readonly back?: StepPageBack;
  /** The one quiet *Finish later* at the end of the bar. */
  readonly later?: StepPageLater;
}

/**
 * The words by the bar: "Claude Code · 3 of 7", or "Step 3 of 7 · Claude Code — next: Codex" when every segment is a page
 * (`pages`, the setup flow): the word says what is counted and where the person goes next.
 */
export function stepProgressText(
  segments: readonly StepSegment[],
  current: string,
  step: number,
  of: number,
  pages?: true,
  nextLabel?: string,
): string {
  const label = segments.find(segment => segment.id === current)?.label ?? '';
  if (pages === true) {
    const here = `Step ${step} of ${of}${label === '' ? '' : ` · ${label}`}`;
    return nextLabel === undefined || nextLabel === '' ? here : `${here} — next: ${nextLabel}`;
  }
  const count = `${step} of ${of}`;
  return label === '' ? count : `${label} · ${count}`;
}

export function StepProgress({ segments, current, step, of, pages, nextLabel, back, later }: StepProgressProps) {
  const at = segments.findIndex(segment => segment.id === current);
  const text = stepProgressText(segments, current, step, of, pages, nextLabel);
  return (
    <div className="fy-sp-progress" data-step-progress="">
      {back === undefined && later === undefined && pages !== true ? null : (
        <div className="fy-sp-progress__head">
          <span className="fy-sp-progress__side">
            {back === undefined ? null : (
              <Button
                variant="quiet"
                className="fy-sp-progress__back"
                aria-label={back.label ?? 'Back'}
                title={back.label ?? 'Back'}
                disabled={back.disabled === true}
                onClick={back.onClick}
                data-step-back=""
              >
                <ChevronLeft size={22} aria-hidden="true" />
              </Button>
            )}
          </span>
          <p className="fy-sp-progress__text" data-step-progress-text="">
            {text}
          </p>
          <span className="fy-sp-progress__side" data-end="">
            {later === undefined ? null : (
              <Button
                variant="quiet"
                className="fy-sp-progress__later"
                disabled={later.disabled === true}
                onClick={later.onClick}
                {...(later.title === undefined ? {} : { title: later.title })}
                {...later.marks}
                data-step-later=""
              >
                {later.label ?? 'Finish later'}
              </Button>
            )}
          </span>
        </div>
      )}
      <div
        className="fy-sp-progress__bar"
        role="progressbar"
        aria-label="Progress"
        aria-valuemin={1}
        aria-valuemax={Math.max(1, of)}
        aria-valuenow={Math.min(Math.max(1, step), Math.max(1, of))}
        aria-valuetext={text}
      >
        {segments.map((segment, index) => (
          <span
            key={segment.id}
            className="fy-sp-progress__segment"
            data-state={index < at ? 'done' : index === at ? 'current' : 'ahead'}
            data-segment={segment.id}
          >
            <span className="fy-sp-progress__label">{segment.label}</span>
          </span>
        ))}
      </div>
      {back === undefined && later === undefined && pages !== true ? (
        <p className="fy-sp-progress__text">{text}</p>
      ) : null}
    </div>
  );
}
