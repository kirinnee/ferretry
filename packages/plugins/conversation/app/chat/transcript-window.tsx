import {
  Fragment,
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
} from 'react';
import { TranscriptPiece } from './transcript-piece.tsx';
import { TranscriptPieces, type TranscriptSettledPiece } from './transcript-pieces.ts';
import { screenIdOf, type AgentRunMark, type TranscriptItem } from './transcript-entries.ts';
import { CompactionStrip } from './compaction-card.tsx';
import { STAGED_MARKER_CLASS } from './transcript-staging.ts';

type SharedProps = Omit<ComponentProps<typeof TranscriptPiece>, 'item' | 'run' | 'isLast' | 'lastAssistant'>;
interface WindowProps extends SharedProps {
  readonly onLayout: () => void;
  readonly items: readonly TranscriptItem[];
  readonly runs: readonly (AgentRunMark | undefined)[];
  readonly lastAssistantIndex: number;
  readonly stagedBefore: string | null;
  readonly stripAt: number | null;
  readonly compaction: ComponentProps<typeof CompactionStrip>['compaction'] | undefined;
}
interface ChunkProps extends SharedProps {
  readonly piece: TranscriptSettledPiece;
  /** Before the staging marker: the row is held back, `display: none` (`chat.css`, `transcript-staging.ts`). */
  readonly staged: boolean;
  readonly last: boolean;
  readonly lastAssistant: number;
  readonly stripAt: number;
  readonly compaction: WindowProps['compaction'];
  readonly measure: (id: string, height: number) => void;
}

const Chunk = memo(function Chunk({
  piece,
  staged,
  last,
  lastAssistant,
  stripAt,
  compaction,
  measure,
  ...shared
}: ChunkProps) {
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = box.current;
    if (element === null || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      const height = element.getBoundingClientRect().height;
      if (height > 0) measure(piece.id, height);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [piece.id, measure]);
  return (
    <div
      className="fy-transcript-piece"
      data-staged={staged ? '' : undefined}
      data-transcript-piece={piece.id}
      ref={box}
    >
      {piece.items.map((item, index) => (
        <Fragment key={screenIdOf(item.entry)}>
          {stripAt === index && compaction !== undefined ? <CompactionStrip compaction={compaction} /> : null}
          <TranscriptPiece
            {...shared}
            item={item}
            run={piece.runs[index]}
            isLast={last && index === piece.items.length - 1}
            lastAssistant={index === lastAssistant}
          />
        </Fragment>
      ))}
    </div>
  );
});

const estimate = (piece: TranscriptSettledPiece): number =>
  piece.items.reduce(
    (height, item) => height + (item.entry.kind === 'tool' || item.entry.kind === 'system' ? 40 : 100),
    0,
  );

/** How many of the newest pieces are drawn at an opening, before anybody has scrolled; they fill more than a screen. */
const NEWEST_PIECES = 2;

/**
 * Near pieces and the open tail stay mounted; distant settled pieces keep their measured height. However long a chat was kept in the page, an
 * opening draws its newest pieces alone: a page that stands open all day holds ever more rows, and drawing them all held back the first word.
 */
export function TranscriptWindow({
  items,
  runs,
  lastAssistantIndex,
  stagedBefore,
  stripAt,
  compaction,
  onLayout,
  ...shared
}: WindowProps) {
  const [model] = useState(() => new TranscriptPieces());
  const pieces = useMemo(() => model.project(items, runs), [model, items, runs]);
  const heights = useRef(new Map<string, number>());
  const held = useRef(new Set<string>());
  const anchor = useRef<HTMLSpanElement>(null);
  const latest = useRef(pieces);
  latest.current = pieces;
  const [range, setRange] = useState({ first: -1, last: -1 });
  const [layoutVersion, resize] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: each measured or mounted layout is a trigger, including changes with the same rows
  useLayoutEffect(onLayout, [onLayout, pieces, range, layoutVersion]);
  const sizes = pieces.map(piece => heights.current.get(piece.id) ?? estimate(piece));
  const currentSizes = useRef(sizes);
  currentSizes.current = sizes;
  const measure = useCallback((id: string, height: number) => {
    const old = heights.current.get(id);
    if (old !== undefined && Math.abs(old - height) < 0.5) return;
    heights.current.set(id, height);
    resize(value => value + 1);
  }, []);
  useEffect(() => {
    const viewport = anchor.current?.closest<HTMLElement>('.fy-transcript');
    if (viewport === undefined || viewport === null) return;
    let frame: number | undefined;
    const gestures = new Map<number, string>();
    const protect = () => {
      const selection = window.getSelection();
      const next = new Set<string>();
      for (const element of viewport.querySelectorAll<HTMLElement>('[data-transcript-piece]')) {
        const active = document.activeElement;
        const selected =
          selection !== null &&
          !selection.isCollapsed &&
          selection.rangeCount > 0 &&
          selection.getRangeAt(0).intersectsNode(element);
        if (
          [...gestures.values()].includes(element.dataset.transcriptPiece!) ||
          element.querySelector('iframe,details[open],[aria-expanded="true"],[data-state="open"]') !== null ||
          (active !== null && active !== document.body && element.contains(active)) ||
          selected
        )
          next.add(element.dataset.transcriptPiece!);
      }
      if (next.size !== held.current.size || [...next].some(id => !held.current.has(id))) {
        held.current = next;
        resize(value => value + 1);
      }
    };
    const update = () => {
      frame = undefined;
      protect();
      const top = Math.max(0, viewport.scrollTop - viewport.clientHeight * 2),
        bottom = viewport.scrollTop + viewport.clientHeight * 3;
      let y = 0,
        first = 0,
        last = latest.current.length - 1;
      for (let index = 0; index < currentSizes.current.length; index++) {
        const next = y + (currentSizes.current[index] ?? 0);
        if (next < top) first = index + 1;
        if (y > bottom) {
          last = index;
          break;
        }
        y = next;
      }
      setRange(old => (old.first === first && old.last === last ? old : { first, last }));
    };
    const scroll = () => {
      if (frame === undefined) frame = requestAnimationFrame(update);
    };
    const startGesture = (event: PointerEvent) => {
      const piece =
        event.target instanceof Element ? event.target.closest<HTMLElement>('[data-transcript-piece]') : null;
      if (piece?.dataset.transcriptPiece !== undefined) gestures.set(event.pointerId, piece.dataset.transcriptPiece);
      protect();
    };
    const endGesture = (event: PointerEvent) => {
      gestures.delete(event.pointerId);
      scroll();
    };
    const blur = () => {
      gestures.clear();
      scroll();
    };
    const reveal = (event: Event) => {
      if (!(event instanceof CustomEvent)) return;
      protect();
      const place = event.detail as { recordId?: unknown };
      const index = latest.current.findIndex(piece =>
        piece.items.some(({ entry }) => entry.records?.includes(place.recordId as string) === true),
      );
      if (index < 0) return;
      const next = { first: Math.max(0, index - 1), last: index + 1 };
      setRange(old => (old.first === next.first && old.last === next.last ? old : next));
    };
    viewport.addEventListener('scroll', scroll, { passive: true });
    viewport.addEventListener('conversation-reveal', reveal);
    viewport.addEventListener('pointerdown', startGesture, true);
    document.addEventListener('pointerup', endGesture, true);
    document.addEventListener('pointercancel', endGesture, true);
    document.addEventListener('lostpointercapture', endGesture, true);
    document.addEventListener('selectionchange', scroll);
    viewport.addEventListener('focusin', scroll);
    viewport.addEventListener('focusout', scroll);
    window.addEventListener('blur', blur);
    const mutations = new MutationObserver(() => {
      // A worker can replace a row's plain text between parent commits. Pin in this microtask,
      // before the next frame; waiting for range work or resize delivery leaves the old bottom.
      onLayout();
      scroll();
    });
    mutations.observe(viewport, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
      attributeFilter: ['open', 'aria-expanded', 'data-state'],
    });
    return () => {
      viewport.removeEventListener('scroll', scroll);
      viewport.removeEventListener('conversation-reveal', reveal);
      viewport.removeEventListener('pointerdown', startGesture, true);
      document.removeEventListener('pointerup', endGesture, true);
      document.removeEventListener('pointercancel', endGesture, true);
      document.removeEventListener('lostpointercapture', endGesture, true);
      document.removeEventListener('selectionchange', scroll);
      viewport.removeEventListener('focusin', scroll);
      viewport.removeEventListener('focusout', scroll);
      window.removeEventListener('blur', blur);
      mutations.disconnect();
      if (frame !== undefined) cancelAnimationFrame(frame);
    };
  }, [onLayout]);
  const output = [];
  let space = 0,
    spaceKey = '',
    rowIndex = 0;
  // THE STAGED ROWS CARRY AN ATTRIBUTE: everything before the marker is hidden by `[data-staged]` (`chat.css`), so the browser does not
  // have to ask every row of a long chat whether a marker follows it (a `:has(~ .marker)` rule, 55 ms of selector time in one scroll).
  const stagedIndex =
    stagedBefore === null ? -1 : pieces.findIndex(piece => piece.items.some(item => item.entry.id === stagedBefore));
  let beforeMarker = stagedIndex >= 0;
  const flush = () => {
    if (space > 0) {
      output.push(
        <div
          aria-hidden="true"
          className="fy-transcript-space"
          data-staged={beforeMarker ? '' : undefined}
          key={`space:${spaceKey}`}
          style={{ height: space }}
        />,
      );
      space = 0;
    }
  };
  for (const [index, piece] of pieces.entries()) {
    const staged = stagedBefore !== null && piece.items.some(item => item.entry.id === stagedBefore);
    if (staged) {
      flush();
      output.push(<div aria-hidden="true" className={STAGED_MARKER_CLASS} key="staged" />);
      beforeMarker = false;
    }
    const mounted =
      index >= pieces.length - NEWEST_PIECES ||
      (index >= range.first && index <= range.last) ||
      held.current.has(piece.id);
    if (mounted) {
      flush();
      output.push(
        <Chunk
          key={piece.id}
          {...shared}
          piece={piece}
          staged={beforeMarker}
          measure={measure}
          last={index === pieces.length - 1}
          lastAssistant={
            lastAssistantIndex >= rowIndex && lastAssistantIndex < rowIndex + piece.items.length
              ? lastAssistantIndex - rowIndex
              : -1
          }
          stripAt={
            stripAt !== null && stripAt >= rowIndex && stripAt < rowIndex + piece.items.length ? stripAt - rowIndex : -1
          }
          compaction={compaction}
        />,
      );
    } else {
      if (space === 0) spaceKey = piece.id;
      space += sizes[index] ?? 0;
    }
    rowIndex += piece.items.length;
  }
  flush();
  return (
    <>
      <span
        aria-hidden="true"
        className="fy-transcript-window-anchor"
        data-staged={stagedIndex >= 0 ? '' : undefined}
        ref={anchor}
      />
      {output}
    </>
  );
}
