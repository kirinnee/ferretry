/**
 * STEP PAGE FRAME: the one layout of a stepper page (the onboarding pages, the create-project stepper, any future
 * "new X" flow), so every stepper looks and behaves the same.
 *
 *   <StepPageFrame title="Which side?" line="You can change it later." progress={…}
 *     demo={<SettingPreview … />} back={{ onClick: back }} next={{ label: 'Next', onClick: next }}>
 *     <ChoiceCards … />
 *   </StepPageFrame>
 *
 * CENTRED BOTH WAYS (onboarding design s02). The title, one line, the body and the actions are ONE block, `max-width` 600px
 * (a list) or 440px (`narrow`: one question), centred across the frame. The step bar is the same column, so its segments
 * start and end over the block. Down the frame the block sits at the optical centre: a 2 : 3 spacer above and below (each at
 * least 24px), so a page taller than the screen scrolls from the top. A demo sits in the right gutter from 1280px of the frame
 * (sticky, never moving the column); below that it is above the body, <= 140px tall. A page fills the demo with `demo` or,
 * from anywhere in its body, with `<StepDemo>` (`step-demo.tsx`); a page with neither draws no demo.
 * BACK AND LATER LIVE IN THE STEP BAR (onboarding O3): with a `progress` the ‹ Back icon and one quiet *Finish later* are the bar's,
 * and the footer holds only the primary (Next, or the page's own act) with at most one `quiet` action beside it. A frame with no
 * `progress` keeps Back and Later in the footer.
 * The actions (the primary, an optional quiet one, and one `note` line at their start) are the block's LAST child, 32px under the
 * content: on a page that fits they sit there, on a long one they stick to the bottom edge with a hairline (`data-stuck`).
 * A phone stacks them, Next full width on top. While a phone's keyboard is up and a field has focus the frame sizes itself to
 * what is visible (`data-kb`, `--vvh`), top-aligns and rests the actions on the keyboard (use-step-frame-marks.ts).
 * `next.busy` locks Next and shows the spinner.
 * Layout and motion live in `step-page-frame.css`; this file chooses no colour.
 */

import { type ReactNode, useRef, useState } from 'react';
import { useHeldLoading } from '../ui/loading.tsx';
import { Button } from '../ui/primitives.tsx';
import { Spinner } from '../ui/spinner.tsx';
import { StepDemoSlotContext } from './step-demo.tsx';
import { StepProgress, type StepProgressProps } from './step-progress.tsx';
import { useStepFrameMarks } from './use-step-frame-marks.ts';
import './step-page-frame.css';

export interface StepPageBack {
  /** Defaults to "Back". */
  readonly label?: string;
  /** Locked while the page is working (Next is locked then too). */
  readonly disabled?: boolean;
  /** Optional: a caller that routes elsewhere (a link, a form submit) may omit it. */
  readonly onClick?: () => void;
}

export interface StepPageNext {
  readonly label: string;
  readonly disabled?: boolean;
  /** Working: Next is locked and shows the busy mark. */
  readonly busy?: boolean;
  /** Drawn not at all: the page's own button is the way on (Back and Later stay). */
  readonly hidden?: boolean;
  /** Optional: a caller that routes elsewhere (a link, a form submit) may omit it. */
  readonly onClick?: () => void;
}

export interface StepPageLater {
  /** Defaults to "Later". */
  readonly label?: string;
  readonly disabled?: boolean;
  readonly title?: string;
  readonly onClick?: () => void;
  /** Extra `data-*` marks for the caller's own tests and styles. */
  readonly marks?: Readonly<Record<`data-${string}`, string>>;
}

export interface StepPageFrameProps {
  readonly title: string;
  readonly line?: string;
  /** A decorative mini-scene beside (or above, on a phone) the body. */
  readonly demo?: ReactNode;
  readonly children: ReactNode;
  readonly back?: StepPageBack;
  readonly next: StepPageNext;
  /** "Come back to this later": a real secondary button in the footer row, never a link in the page. */
  readonly later?: StepPageLater;
  /** One short line in the footer, above the buttons, so it stays on screen with them (a failed save, say). The caller draws and colours it. */
  readonly note?: ReactNode;
  /** The one quiet action beside the primary ("Not now"): a page's own, never Back or *Finish later*. */
  readonly quiet?: { readonly label: string; readonly disabled?: boolean; readonly onClick?: () => void };
  readonly progress?: StepProgressProps;
  /** A single-question page: the narrow column (440px) instead of the list column (600px). */
  readonly narrow?: boolean;
}

export function StepPageFrame({
  title,
  line,
  demo,
  children,
  back,
  next,
  later,
  note,
  quiet,
  progress,
  narrow,
}: StepPageFrameProps) {
  // With a step bar, Back and Later are the bar's; without one they stay in the footer.
  const inBar = progress !== undefined;
  const locked = next.disabled === true || next.busy === true;
  // The in-button mark keeps its minimum on screen once shown (the same hold as the page loader); it sits in the button, over nothing.
  const marked = useHeldLoading(next.busy === true);
  // The demo column always exists so a StepDemo can portal into it; `:empty` (css) hides it while nothing is drawn there.
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  const frame = useRef<HTMLElement | null>(null);
  const page = useRef<HTMLDivElement | null>(null);
  const footer = useRef<HTMLElement | null>(null);
  const stage = useRef<HTMLDivElement | null>(null);
  useStepFrameMarks(frame, page, footer, stage, title);
  return (
    <StepDemoSlotContext.Provider value={slot}>
      <section
        className="fy-spf"
        data-step-page=""
        data-narrow={narrow === true ? '' : undefined}
        aria-busy={next.busy === true || undefined}
        ref={frame}
      >
        {progress === undefined ? null : (
          <div className="fy-spf__bar">
            <StepProgress
              {...progress}
              {...(back === undefined ? {} : { back })}
              {...(later === undefined ? {} : { later })}
            />
          </div>
        )}
        {/* The stage is the centring box: a 2 : 3 spacer above and below the block (css), so the block sits at the optical centre. */}
        <div className="fy-spf__stage" ref={stage}>
          <div className="fy-spf__page" ref={page}>
            {/* The pin holds the heading and the demo: on a phone a pinned demo (`<StepDemo pinned>`) keeps both on screen. */}
            <div className="fy-spf__pin">
              <header className="fy-spf__head">
                <h1 className="fy-spf__title">{title}</h1>
                {line === undefined ? null : <p className="fy-spf__line">{line}</p>}
              </header>
              <aside className="fy-spf__demo" aria-hidden="true" data-step-demo="" ref={setSlot}>
                {demo}
              </aside>
            </div>
            <div className="fy-spf__main">
              <div className="fy-spf__body">{children}</div>
            </div>
            {/* The actions are the block's LAST child: 32px under the content, and stuck to the bottom edge only when the page overflows. */}
            <footer className="fy-spf__footer" data-step-footer="" ref={footer}>
              <div className="fy-spf__actions">
                {note === undefined ? null : <div className="fy-spf__note">{note}</div>}
                {back === undefined || inBar ? null : (
                  <Button
                    variant="ghost"
                    className="fy-spf__button"
                    disabled={back.disabled === true}
                    onClick={back.onClick}
                    data-step-back=""
                  >
                    {back.label ?? 'Back'}
                  </Button>
                )}
                {quiet === undefined ? null : (
                  <Button
                    variant="quiet"
                    className="fy-spf__button"
                    disabled={quiet.disabled === true}
                    onClick={quiet.onClick}
                    data-step-quiet=""
                  >
                    {quiet.label}
                  </Button>
                )}
                {later === undefined || inBar ? null : (
                  <Button
                    variant="outline"
                    className="fy-spf__button"
                    disabled={later.disabled === true}
                    onClick={later.onClick}
                    {...(later.title === undefined ? {} : { title: later.title })}
                    {...later.marks}
                    data-step-later=""
                  >
                    {later.label ?? 'Later'}
                  </Button>
                )}
                {next.hidden === true ? null : (
                  <Button
                    variant="primary"
                    className="fy-spf__button"
                    disabled={locked}
                    onClick={next.onClick}
                    data-step-next=""
                  >
                    {marked ? <Spinner size={14} wait /> : null}
                    {next.label}
                  </Button>
                )}
              </div>
            </footer>
          </div>
        </div>
      </section>
    </StepDemoSlotContext.Provider>
  );
}
