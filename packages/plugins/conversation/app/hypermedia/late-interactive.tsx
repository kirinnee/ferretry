import { scrollerOf } from '@ferretry/app/ui';
import { MousePointerClick } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useKeepDrawn } from '../features/tap-to-load/keep-drawn.ts';
import { heightKey, recallHeight, rememberHeight } from '../running/height-memory.ts';
import { type FrameEnd, InteractiveFrame } from '../running/interactive-frame.tsx';
import { type PagePaint, pagePaint } from '../running/page-paint.ts';
import { documentMode, documentThemeName, THEME_ATTRIBUTES } from '../running/page-theme.ts';
import './interactive.css';

/**
 * Started when it is about a screen away, and ended when it is three screens away: scrolled a little past and back, a page keeps what its reader did.
 * Measured around the box that scrolls: around the window both are lost in the chat, whose soft edge cuts off all that lies outside (`near-screen.tsx`).
 */
const NEAR = '800px 0px';
const HELD = '2400px 0px';

/** The line where a part no longer runs, by why. */
const ENDS: Readonly<Record<FrameEnd, string>> = {
  lifetime: 'This part stopped after ten minutes.',
  unresponsive: 'This part stopped because it no longer answered.',
  startup: 'This part did not start.',
  navigation: 'This part was stopped because it tried to open another page.',
  failed: 'This part stopped because of an error in it.',
};

/** Whether the part is near enough to run. Where nothing can look, it is. */
function useRuns(place: React.RefObject<HTMLElement | null>): boolean {
  const [runs, setRuns] = useState(false);
  useEffect(() => {
    const element = place.current;
    if (element === null || typeof IntersectionObserver === 'undefined') {
      setRuns(true);
      return undefined;
    }
    const crosses = (entries: readonly IntersectionObserverEntry[]): boolean =>
      entries.some(each => each.isIntersecting);
    const root = scrollerOf(element);
    const near = new IntersectionObserver(entries => crosses(entries) && setRuns(true), { root, rootMargin: NEAR });
    const held = new IntersectionObserver(entries => crosses(entries) || setRuns(false), { root, rootMargin: HELD });
    near.observe(element);
    held.observe(element);
    return () => {
      near.disconnect();
      held.disconnect();
    };
  }, [place]);
  return runs;
}

/**
 * AN INTERACTIVE PART, RUNNING (`contract/interactive.ts`). The author's code runs in the one frame that is made for it (`running/interactive-frame.tsx`),
 * near the screen only. It says of itself that it is interactive, takes the height its page has, and a stop says why, with a way to run it again.
 */
export default function LateInteractive({
  page,
  title,
  fallback,
}: {
  readonly page: string;
  readonly title: string;
  readonly fallback: string;
}) {
  const place = useRef<HTMLElement | null>(null);
  const runs = useRuns(place);
  const key = heightKey(page);
  const [height, setHeight] = useState(() => recallHeight(key));
  const [ready, setReady] = useState(false);
  const [ended, setEnded] = useState<FrameEnd>();
  const [turn, setTurn] = useState(0);
  const [paint, setPaint] = useState<PagePaint>();
  useKeepDrawn(runs);
  useLayoutEffect(() => {
    const element = place.current;
    if (element === null) return undefined;
    let worn: string | undefined;
    const read = (): void => {
      if (worn === documentThemeName()) return;
      worn = documentThemeName();
      setPaint(pagePaint(element, documentMode()));
    };
    read();
    if (typeof MutationObserver === 'undefined') return undefined;
    const watcher = new MutationObserver(read);
    watcher.observe(document.documentElement, { attributes: true, attributeFilter: [...THEME_ATTRIBUTES] });
    return () => watcher.disconnect();
  }, []);
  // A page that comes back, or runs again, is a new frame: its first drawing is waited for again.
  // biome-ignore lint/correctness/useExhaustiveDependencies: each of these makes a new frame
  useEffect(() => setReady(false), [page, runs, turn]);
  const running = runs && ended === undefined && paint !== undefined;
  return (
    <figure className="fy-interactive" data-fy-interactive={ended ?? (running ? 'runs' : 'waits')} ref={place}>
      <figcaption className="fy-interactive-name">
        <MousePointerClick aria-hidden="true" size={12} />
        {title === '' ? 'Interactive' : `${title} · interactive`}
      </figcaption>
      {ended === undefined ? null : (
        <p className="fy-interactive-end">
          {fallback === '' ? '' : `${fallback} `}
          {ENDS[ended]}{' '}
          <button
            className="btn btn-s"
            onClick={() => {
              setEnded(undefined);
              setTurn(each => each + 1);
            }}
            type="button"
          >
            Run again
          </button>
        </p>
      )}
      {running ? (
        <InteractiveFrame
          height={height}
          key={turn}
          onEnd={setEnded}
          onHeight={each => {
            setHeight(each);
            rememberHeight(key, each);
          }}
          onReady={() => setReady(true)}
          page={page}
          paint={paint}
          ready={ready}
          title={title === '' ? 'An interactive part' : title}
        />
      ) : ended === undefined ? (
        <div aria-hidden="true" style={{ height: height ?? 160 }} />
      ) : null}
    </figure>
  );
}
