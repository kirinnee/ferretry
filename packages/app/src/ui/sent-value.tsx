/**
 * WHAT A PERSON PASTED WAS TAKEN: the locked row that stands where the field was, from the moment a one-time code or address is
 * sent until the answer is in.
 *
 * The field itself is emptied as the value leaves it (`one-code.tsx`), and an empty field reads as "my paste was lost". So the
 * row is drawn filled and ticked, with the sentence that says who is being waited for. The dots are always the same number: they
 * say that something is there, never how long it was. Nothing of the value reaches this part.
 */
import { Check, LockKeyhole } from 'lucide-react';
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { cn } from './lib/class-names.ts';
import { Spinner } from './spinner.tsx';

/** How long an answer may take before the row says what it still waits for and what can be done. */
export const SENT_VALUE_LATE_MS = 20_000;

const DOTS = '•'.repeat(12);

export interface SentValueProps {
  /** What was sent, in the field's own words. Absent: the page around it says so already. */
  readonly label?: ReactNode;
  /** Said at once: that it was taken, and who has it now. */
  readonly words: string;
  /** Said once the answer is late: what is still waited for, and the way out. */
  readonly late: string;
  readonly className?: string;
}

export function SentValue({ label, words, late, className }: SentValueProps) {
  const [isLate, setLate] = useState(false);
  const row = useRef<HTMLDivElement>(null);
  // The steps above it go as the value is sent, so on a phone the page would stand below this row: it is brought into sight, once.
  useLayoutEffect(() => {
    // Its answer is dropped on purpose: a browser may answer with a promise, and an effect must give back nothing.
    void row.current?.scrollIntoView?.({ block: 'nearest' });
  }, []);
  useEffect(() => {
    const timer = setTimeout(() => setLate(true), SENT_VALUE_LATE_MS);
    return () => clearTimeout(timer);
  }, []);
  return (
    <div ref={row} className={cn('scroll-my-6', className)} data-sent-value={isLate ? 'late' : 'sent'}>
      {label === undefined ? null : <p className="m-0 mb-2 text-ui font-semibold text-fg">{label}</p>}
      <div className="kt-input flex min-w-0 items-center gap-2" aria-hidden="true" data-sent-value-row="">
        <LockKeyhole size={16} className="shrink-0 text-muted" />
        <span className="min-w-0 flex-1 overflow-hidden whitespace-nowrap font-mono text-meta text-muted">{DOTS}</span>
        <Check size={18} className="shrink-0 text-ok" />
      </div>
      <p
        className="m-0 mt-2 flex items-start gap-2 text-ui leading-base text-fg"
        role="status"
        data-sent-value-words=""
      >
        <span className="flex h-[1lh] shrink-0 items-center">
          <Spinner size={16} />
        </span>
        <span className="min-w-0">{isLate ? late : words}</span>
      </p>
    </div>
  );
}
