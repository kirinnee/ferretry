import { useEffect, useMemo, useState } from 'react';
import { browserLastReadStorage, changeSince, LastReadStore } from './last-read.ts';
import { WorkProse } from './work-prose.tsx';

/**
 * The two versions of a rewritten document, each drawn by the Work renderer. Side by side from the tablet width; on a
 * phone they stack with the new text first, because it is what the reader came to see. Done in CSS, so the box never
 * waits on a measurement and nothing shifts. (`durian-markdown/diff` is not in the pinned engine; when it ships, this
 * one function is the whole change.)
 */
export function RenderedChange({ before, after }: { readonly before: string; readonly after: string }) {
  return (
    <div className="flex flex-col md:grid md:grid-cols-2" data-rendered-change="">
      <section aria-label="Now" className="order-first min-w-0 px-3 py-2 md:order-2" data-rendered-side="new">
        <h4 className="m-0 pb-1 text-meta font-normal text-faint">Now</h4>
        <WorkProse text={after} />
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
 * A WORK DOCUMENT, WITH WHAT CHANGED SINCE THIS DEVICE'S READER LAST READ IT. `docKey` names the document (`agenda:A12`,
 * `task:F12:spec`); `text` is its current body. The first time a document is shown it is remembered as read, and says
 * nothing. After a rewrite, one line above it says so and offers the two versions; "Got it" marks the new one read. The
 * line is decided from storage while drawing, never in an effect, so a phone gets no jump after the first paint.
 */
export function WorkDocument({
  docKey,
  text,
  className,
  store,
}: {
  readonly docKey: string;
  readonly text: string;
  readonly className?: string;
  /** Where the device remembers what it read. Absent: the browser's own storage. */
  readonly store?: LastReadStore;
}) {
  const own = useMemo(() => store ?? new LastReadStore(browserLastReadStorage(), Date.now), [store]);
  // The version read before this one, taken once per document; "Got it" and a first view move it forward.
  const [baseline, setBaseline] = useState<{ readonly key: string; readonly text: string | undefined }>(() => ({
    key: docKey,
    text: own.get(docKey),
  }));
  const current = baseline.key === docKey ? baseline.text : own.get(docKey);
  const change = changeSince(current, text);
  const [open, setOpen] = useState(false);

  // A document never read is remembered as read (nothing to say yet); a changed one waits for "Got it".
  useEffect(() => {
    if (current === undefined) own.mark(docKey, text);
  }, [own, docKey, text, current]);

  const gotIt = (): void => {
    own.mark(docKey, text);
    setBaseline({ key: docKey, text });
    setOpen(false);
  };

  return (
    <div className="min-w-0" data-work-document={docKey}>
      {change.kind === 'changed' ? (
        <div
          className="mb-2 flex flex-wrap items-center gap-2 rounded-md border border-border-soft px-3 py-1 text-meta"
          data-work-changed=""
          role="status"
        >
          <span>Changed since you last read it.</span>
          <button className="kt-btn" data-variant="ghost" onClick={() => setOpen(value => !value)} type="button">
            {open ? 'Hide changes' : 'Show changes'}
          </button>
          <button className="kt-btn" data-variant="ghost" onClick={gotIt} type="button">
            Got it
          </button>
        </div>
      ) : null}
      {change.kind === 'changed' && open ? (
        <RenderedChange after={text} before={change.before} />
      ) : (
        <WorkProse {...(className === undefined ? {} : { className })} text={text} />
      )}
    </div>
  );
}
