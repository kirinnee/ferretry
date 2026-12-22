/**
 * STEP PROGRESS (the bar at the top of every stepper page): the ‹ Back icon at the start, one segment per stage with the
 * current one lit, and "n of m" at the end, in ONE row.
 *
 *   <StepProgress segments={[{ id: 'machine', label: 'Machine' }, { id: 'claude', label: 'Claude Code' }]}
 *     current="claude" step={3} of={7} back={{ onClick: back }} />
 *
 * The bar is always drawn by the frame, so the heading under it starts at the same height on every page: a page with no progress
 * (pairing) draws just the Back place. The segments are decorative; the whole sentence (`stepProgressText`) is the progressbar's
 * `aria-valuetext`, and the eye reads only "n of m". Segments before the current one are filled, so the bar reads left to right.
 * With `pages` the segments ARE the pages (one each), so the words "Step n of m · <label> — next: <label>" and the bar are one reading.
 * A page with no Back (the first page, create-project's first step) starts the bar at the column's left edge: no empty Back place.
 * Back lives here and nowhere else; the skip lives in the frame's actions. Colour comes from theme tokens.
 */
import { ChevronLeft } from 'lucide-react';
import { Button } from '../ui/primitives.tsx';
import type { StepPageBack } from './step-page-frame.tsx';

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

export function StepProgress({
  segments = [],
  current = '',
  step = 1,
  of = 1,
  pages,
  nextLabel,
  back,
}: Partial<StepProgressProps>) {
  const at = segments.findIndex(segment => segment.id === current);
  const text = stepProgressText(segments, current, step, of, pages, nextLabel);
  return (
    <div className="fy-sp-progress" data-step-progress="" data-back={back === undefined ? 'no' : 'yes'}>
      {back === undefined ? null : (
        <span className="fy-sp-progress__side">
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
        </span>
      )}
      {segments.length === 0 ? null : (
        <>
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
          {/* The bar already says the whole sentence to a screen reader; the eye needs only how far. */}
          <p className="fy-sp-progress__count" aria-hidden="true" data-step-progress-text={text}>
            {step} of {of}
          </p>
        </>
      )}
    </div>
  );
}
