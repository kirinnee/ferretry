/**
 * STEP PAGE FRAME: the one layout of a stepper page (the onboarding pages, the pairing pages, the create-project stepper, any
 * future "new X" flow), so every stepper looks and behaves the same.
 *
 *   <StepPageFrame title="Which side?" line="You can change it later." progress={…} pose="sit"
 *     back={{ onClick: back }} next={{ label: 'Next', onClick: next }}>
 *     <ChoiceCards … />
 *   </StepPageFrame>
 *
 * A FRAME WITH NO `pose` IS PLAIN (`fy-spf--plain`): it keeps its natural height. No 620px block, no ferret-high heading row, the line close
 * under the title, and the sticky footer takes the surface it stands on (`--spf-fill`, the page by default). The fixed heights exist for the
 * ferret and for one button place in the first run; a dialog stepper (create-project) has neither and keeps every pixel for its body.
 *
 * ONE COLUMN, FOUR FIXED PLACES. Every page is the same column (`--col`, 560px; less on a phone), and in it, top to bottom:
 * the bar (‹ Back and how far: always there, even with no progress), the heading on its ledge, the body, the actions.
 * The ferret (`pose`) sits on the ledge at the end of the heading's row, so it never adds a row and never moves the question.
 * A demo (`demo`, or `<StepDemo>` from anywhere in the body) is a small picture under the heading, <= 140px tall; a page with none
 * draws none.
 * THE ACTIONS are the block's last child: the primary (Next, or the page's own act), an optional `quiet` action of the page's own
 * ("Not now") and the one quiet *Skip for now* (`later`) with a line under it saying what skipping means (`later.means`). A page
 * that has a `quiet` action of its own draws no `later` (its own answer is the way past). On a page that fits, the block is at
 * least 620px tall, so the primary stands at ONE height on every page; on a lower window, or a longer page, the actions
 * stick to the bottom edge with a hairline (`data-stuck`). A phone stacks them, the primary full width and 48px tall on top.
 * While a phone's keyboard is up and a field has focus the frame sizes itself to what is visible (`data-kb`, `--vvh`) and rests
 * the actions on the keyboard (use-step-frame-marks.ts). `next.busy` locks Next and shows the spinner.
 * Layout and motion live in `step-page-frame.css`; this file chooses no colour.
 */

import { type ReactNode, useRef, useState } from 'react';
import { useHeldLoading } from '../ui/loading.tsx';
import { Ferret } from '../ui/index.ts';
import type { PoseName } from '../ui/ferret/poses.ts';
import { Button } from '../ui/primitives.tsx';
import { Spinner } from '../ui/spinner.tsx';
import { StepDemoSlotContext } from './step-demo.tsx';
import { StepProgress, type StepProgressProps } from './step-progress.tsx';
import { usePressSettle } from './use-press-settle.ts';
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
  /** Drawn as an ordinary button: it is there, but staying on the page is the better choice. */
  readonly plain?: boolean;
  /** Optional: a caller that routes elsewhere (a link, a form submit) may omit it. */
  readonly onClick?: () => void;
}

export interface StepPageLater {
  /** Defaults to "Skip for now". */
  readonly label?: string;
  readonly disabled?: boolean;
  readonly title?: string;
  /** What skipping means, in one short line under the buttons ("You can do this later in Settings."). */
  readonly means?: string;
  readonly onClick?: () => void;
  /** Extra `data-*` marks for the caller's own tests and styles. */
  readonly marks?: Readonly<Record<`data-${string}`, string>>;
}

export interface StepPageFrameProps {
  readonly title: string;
  readonly line?: string;
  /** A decorative mini-scene under the heading. */
  readonly demo?: ReactNode;
  readonly children: ReactNode;
  readonly back?: StepPageBack;
  readonly next: StepPageNext;
  /** "Skip for now": one quiet button under the primary, with `means` under it. Absent where the page has its own `quiet` answer. */
  readonly later?: StepPageLater;
  /** One short line in the footer, above the buttons, so it stays on screen with them (a failed save, say). The caller draws and colours it. */
  readonly note?: ReactNode;
  /**
   * The one quiet action beside the primary ("Not now"): a page's own, never Back or *Skip for now*. Only an answer that moves the person
   * ON may be `quiet`, because while it is there the frame draws no *Skip for now* (a quiet "Start over" would take the way past away).
   */
  readonly quiet?: { readonly label: string; readonly disabled?: boolean; readonly onClick?: () => void };
  readonly progress?: StepProgressProps;
  /**
   * The ferret on the page's ledge, beside the heading: `wave` hello, `sit` for an ordinary question, `think` while something is
   * read, `worried` when it failed, `cheer` when it worked. A page that is working thinks by itself. Absent: no ferret.
   */
  readonly pose?: PoseName;
  /** Which page this is: a new value starts the main button's settling time again (`use-press-settle.ts`); the same value, a page drawn again, does not. */
  readonly page?: string;
  /** The page's own content is not on screen yet (a loading cover is up): the main button's settling time has not started. */
  readonly covered?: boolean;
  /**
   * The main button's settling time (`use-press-settle.ts`) is ON for every page: a pointer press counts only once the page has been on screen
   * for 500 ms, because a second tap meant for the page just left would land on a button that installs, imports, connects or creates. `false`
   * turns it off for a page whose main button starts nothing (the pairing paste page: its Continue only opens the next page).
   */
  readonly settle?: boolean;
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
  pose,
  page: pageId,
  covered = false,
  settle: settleOn = true,
}: StepPageFrameProps) {
  const locked = next.disabled === true || next.busy === true;
  // The in-button mark keeps its minimum on screen once shown (the same hold as the page loader); it sits in the button, over nothing.
  const marked = useHeldLoading(next.busy === true);
  // The demo column always exists so a StepDemo can portal into it; `:empty` (css) hides it while nothing is drawn there.
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  const frame = useRef<HTMLElement | null>(null);
  const page = useRef<HTMLDivElement | null>(null);
  const footer = useRef<HTMLElement | null>(null);
  useStepFrameMarks(frame, page, footer);
  const heading = useRef<HTMLHeadingElement | null>(null);
  // The time starts again when work ends: a button that turns into another act in place (Add 1 server, then Test 1 server) is a new page to the finger.
  const settle = usePressSettle(pageId, covered || next.busy === true, settleOn, frame, heading);
  return (
    <StepDemoSlotContext.Provider value={slot}>
      <section
        className={pose === undefined ? 'fy-spf fy-spf--plain' : 'fy-spf'}
        data-step-page=""
        aria-busy={next.busy === true || undefined}
        ref={frame}
      >
        {/* The bar is always there, so the heading under it starts at the same height on every page: Back, how far, and nothing else. */}
        <div className="fy-spf__bar">
          <StepProgress {...(progress ?? {})} {...(back === undefined ? {} : { back })} />
        </div>
        {/* The stage holds the block at a fixed distance under the bar: the heading is never centred, so it never moves. */}
        <div className="fy-spf__stage">
          <div className="fy-spf__page" ref={page}>
            <header className="fy-spf__head">
              <h1 className="fy-spf__title" ref={heading} tabIndex={-1}>
                {title}
              </h1>
              {pose === undefined ? null : (
                <Ferret className="fy-spf__ferret" pose={next.busy === true ? 'think' : pose} />
              )}
            </header>
            {line === undefined || line === '' ? null : <p className="fy-spf__line">{line}</p>}
            <aside className="fy-spf__demo" aria-hidden="true" data-step-demo="" ref={setSlot}>
              {demo}
            </aside>
            <div className="fy-spf__main">
              <div className="fy-spf__body">{children}</div>
            </div>
            {/* The actions are the block's LAST child: at its foot, and stuck to the bottom edge only when the page overflows. */}
            <footer className="fy-spf__footer" data-step-footer="" ref={footer}>
              <div className="fy-spf__actions">
                {note === undefined ? null : <div className="fy-spf__note">{note}</div>}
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
                {later === undefined || quiet !== undefined ? null : (
                  <Button
                    variant="quiet"
                    className="fy-spf__button"
                    disabled={later.disabled === true}
                    onClick={later.onClick}
                    {...(later.title === undefined ? {} : { title: later.title })}
                    {...later.marks}
                    data-step-later=""
                  >
                    {later.label ?? 'Skip for now'}
                  </Button>
                )}
                {next.hidden === true ? null : (
                  <Button
                    variant={next.plain === true ? 'secondary' : 'primary'}
                    className="fy-spf__button"
                    disabled={locked}
                    onClick={settle.guard(next.onClick)}
                    data-step-next=""
                  >
                    {marked ? <Spinner size={14} wait /> : null}
                    {next.label}
                  </Button>
                )}
              </div>
              {later?.means === undefined || quiet !== undefined ? null : (
                <p className="fy-spf__means" data-step-later-means="">
                  {later.means}
                </p>
              )}
            </footer>
          </div>
        </div>
      </section>
    </StepDemoSlotContext.Provider>
  );
}
