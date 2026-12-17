import { createContext, type ReactNode, useContext, useLayoutEffect, useRef, useState } from 'react';

/**
 * The attribute a prose view carries while it is still being made (Conversation's engine chunk loading, the Durian worker
 * reading): the text on screen is then a stand-in that the finished document replaces at another height. Conversation's
 * `PENDING_READING_ATTRIBUTE` is this same name (a parity test holds them together).
 */
export const PENDING_PROSE_ATTRIBUTE = 'data-fy-hm-pending';

/**
 * Whether what is inside a stage is SEEN by its reader now: false until the stage has decided (before its first paint) and
 * while it holds the body back, true once the body is visible. Outside any stage everything is shown. A document remembers
 * what it showed its reader only while this is true, so text that was laid out but never visible is never "read".
 */
const StageShown = createContext(true);
export const useStageShown = (): boolean => useContext(StageShown);

/** The longest the stage holds a page back, so a worker that never answers cannot keep it blank. */
export const STAGE_PATIENCE_MS = 1_000;

/**
 * A WORK SURFACE'S BODY, HELD BACK UNTIL ITS TEXT IS FINAL. The stand-in text and the finished document are different
 * heights, so painting the stand-in and then swapping would move everything below it (a task on a phone moved its "Depends
 * on" section 69 px). The chat avoids that for an older page by hiding its rows until none is still being read
 * (`transcript-staging.ts`); this does the same for a Work body: it is laid out at once and read at once, but not SEEN
 * until no prose inside it is pending, or {@link STAGE_PATIENCE_MS} has passed. Nothing is remounted, and what shows is its
 * final shape in one step, so nothing visible moves.
 *
 * It is decided before the first paint (a layout effect), so a body with nothing pending never flashes hidden, and it only
 * ever happens once: a later rewrite keeps the last drawn document while the next is read, as the chat does.
 */
export function WorkStage({
  children,
  className,
  patienceMs = STAGE_PATIENCE_MS,
}: {
  readonly children: ReactNode;
  readonly className?: string;
  /** The longest the body is held back. */
  readonly patienceMs?: number;
}) {
  const root = useRef<HTMLDivElement | null>(null);
  // 'deciding' is the first render only: the layout effect answers before paint, so it is never on screen.
  const [phase, setPhase] = useState<'deciding' | 'held' | 'shown'>('deciding');
  const held = phase === 'held';
  useLayoutEffect(() => {
    const element = root.current;
    if (element === null || element.querySelector(`[${PENDING_PROSE_ATTRIBUTE}]`) === null) {
      setPhase('shown');
      return undefined;
    }
    setPhase('held');
    const release = (): void => {
      observer.disconnect();
      clearTimeout(timer);
      setPhase('shown');
    };
    const observer = new MutationObserver(() => {
      if (element.querySelector(`[${PENDING_PROSE_ATTRIBUTE}]`) === null) release();
    });
    observer.observe(element, {
      attributes: true,
      attributeFilter: [PENDING_PROSE_ATTRIBUTE],
      childList: true,
      subtree: true,
    });
    const timer = setTimeout(release, patienceMs);
    return () => {
      observer.disconnect();
      clearTimeout(timer);
    };
  }, [patienceMs]);
  return (
    <div
      {...(held ? { 'aria-busy': true, 'data-work-staged': '' } : {})}
      {...(className === undefined ? {} : { className })}
      ref={root}
      style={held ? { visibility: 'hidden' } : undefined}
    >
      <StageShown.Provider value={phase === 'shown'}>{children}</StageShown.Provider>
    </div>
  );
}
