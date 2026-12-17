import { useEffect, useMemo, useState } from 'react';
import { useViewPlace } from '../shell/view-place.tsx';
import { browserLastReadStorage, changeSince, LastReadStore } from './last-read.ts';
import type { ProseTerm } from './prose-view.tsx';
import { useStageShown } from './work-stage.tsx';
import { WorkProse } from './work-prose.tsx';

/**
 * The two versions of a rewritten document, each drawn by the Work renderer. Side by side from the tablet width; on a
 * phone they stack with the new text first, because it is what the reader came to see. Done in CSS, so the box never
 * waits on a measurement and nothing shifts. (`durian-markdown/diff` is not in the pinned engine; when it ships, this
 * one function is the whole change.) The glossary marks the text as it is now, never the old version: the old copy is what
 * was, not a place to ask what a term means.
 */
export function RenderedChange({
  before,
  after,
  terms,
  onShown,
}: {
  readonly before: string;
  readonly after: string;
  readonly terms?: readonly ProseTerm[];
  /** Told the text the "Now" side has on screen. */
  readonly onShown?: (text: string) => void;
}) {
  return (
    <div className="flex flex-col md:grid md:grid-cols-2" data-rendered-change="">
      <section aria-label="Now" className="order-first min-w-0 px-3 py-2 md:order-2" data-rendered-side="new">
        <h4 className="m-0 pb-1 text-meta font-normal text-faint">Now</h4>
        <WorkProse
          {...(terms === undefined ? {} : { terms })}
          {...(onShown === undefined ? {} : { onShown })}
          text={after}
        />
      </section>
      <section
        aria-label="When you last read it"
        className="min-w-0 border-t border-border-soft px-3 py-2 md:order-1 md:border-t-0 md:border-r"
        data-rendered-side="old"
      >
        <h4 className="m-0 pb-1 text-meta font-normal text-faint">When you last read it</h4>
        <WorkProse text={before} />
      </section>
    </div>
  );
}

/**
 * A WORK DOCUMENT, WITH WHAT CHANGED SINCE THIS DEVICE'S READER LAST READ IT. `docKey` names the document within its
 * machine (`agenda:A12:why`, `task:F12:brief`); the machine is the REAL one this view is drawn for (`useViewPlace`),
 * added here so no caller can forget it: two machines both hold an `F1`. A view with no machine remembers nothing and
 * claims nothing, because a key without a machine would be ambiguous. `text` is the document's own source: what is
 * compared and remembered is that and nothing a surface added for drawing.
 *
 * THE BASELINE ADVANCES ONLY ON AN EXPLICIT ACT, AND IS EXACTLY WHAT WAS ON SCREEN. The version a reader has is the text the prose
 * view REPORTS drawing (`onShown`), never the latest text handed in: a view that is still reading a rewrite keeps drawing the
 * version before it. A document never read is remembered as read when it is first SHOWN (inside a `WorkStage`, once the stage
 * has released) and then as the version that was shown; a live rewrite never moves the baseline, it only says "changed". The
 * reader moves it by "Got it" or by closing the two versions, and it becomes the version that was on screen at that moment (the
 * "Now" side's, when the comparison is open). The line is decided from storage while drawing, never in an effect, so a phone
 * gets no jump after the first paint.
 */
export function WorkDocument({
  docKey,
  text,
  className,
  store,
  terms,
}: {
  readonly docKey: string;
  readonly text: string;
  readonly className?: string;
  /** The task's glossary, for the text as it is now (never the old version a change view shows). */
  readonly terms?: readonly ProseTerm[];
  /** Where the device remembers what it read. Absent: the browser's own storage. */
  readonly store?: LastReadStore;
}) {
  const daemon = useViewPlace()?.daemon;
  const own = useMemo(() => store ?? new LastReadStore(browserLastReadStorage(), Date.now), [store]);
  if (daemon === undefined)
    return (
      <WorkProse
        {...(className === undefined ? {} : { className })}
        {...(terms === undefined ? {} : { terms })}
        text={text}
      />
    );
  return (
    <RememberedDocument
      className={className}
      key={`${daemon}\u0000${docKey}`}
      memoryKey={`${daemon}:${docKey}`}
      store={own}
      terms={terms}
      text={text}
    />
  );
}

function RememberedDocument({
  memoryKey,
  text,
  className,
  store,
  terms,
}: {
  readonly memoryKey: string;
  readonly text: string;
  readonly className: string | undefined;
  readonly store: LastReadStore;
  readonly terms: readonly ProseTerm[] | undefined;
}) {
  const staged = useStageShown();
  // The version the reader has: what they last read, or `undefined` until the first version is SHOWN to them.
  const [read, setRead] = useState<string | undefined>(() => store.get(memoryKey));
  // The text on screen, as the view says it: the body's, or the comparison's "Now" side (`undefined` before the first report).
  const [drawn, setDrawn] = useState<string | undefined>(undefined);
  const onScreen = drawn ?? text;
  // Nothing shown yet: the text on hand is the first version, whatever it was rewritten to meanwhile.
  const change = changeSince(read ?? onScreen, onScreen);
  const [open, setOpen] = useState(false);

  // The first version a reader is SHOWN is remembered as read, exactly as drawn; a rewrite waits until they have acted on it.
  useEffect(() => {
    if (!staged || read !== undefined || drawn === undefined) return;
    store.mark(memoryKey, drawn);
    setRead(drawn);
  }, [staged, read, drawn, store, memoryKey]);

  // The reader has seen what is on screen: that version, and no other, is what they have read.
  const acknowledge = (): void => {
    store.mark(memoryKey, onScreen);
    setRead(onScreen);
    setOpen(false);
  };

  return (
    <div className="min-w-0" data-work-document={memoryKey}>
      {change.kind === 'changed' ? (
        <div
          className="mb-2 flex flex-wrap items-center gap-2 rounded-md border border-border-soft px-3 py-1 text-meta"
          data-work-changed=""
          role="status"
        >
          <span>Changed since you last read it.</span>
          <button
            className="kt-btn"
            data-variant="ghost"
            onClick={() => (open ? acknowledge() : setOpen(true))}
            type="button"
          >
            {open ? 'Hide changes' : 'Show changes'}
          </button>
          <button className="kt-btn" data-variant="ghost" onClick={acknowledge} type="button">
            Got it
          </button>
        </div>
      ) : null}
      {change.kind === 'changed' && open ? (
        <RenderedChange
          after={text}
          before={change.before}
          onShown={setDrawn}
          {...(terms === undefined ? {} : { terms })}
        />
      ) : (
        <WorkProse
          {...(className === undefined ? {} : { className })}
          {...(terms === undefined ? {} : { terms })}
          onShown={setDrawn}
          text={text}
        />
      )}
    </div>
  );
}
