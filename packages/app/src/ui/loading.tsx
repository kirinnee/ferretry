/**
 * THE ONE LOADING SYSTEM. Every "this is not here yet" the reader watches is one of three things, and this file owns all of them.
 * THE RULE (owner, 2026-12-22: "center the loader so it makes sense that each component is properly loading"):
 *  - the FIRST read of a part — a panel, section, tab or dialog with nothing to show yet — draws a loader in the MIDDLE of that part,
 *    both ways, with its few words ({@link Loading} `kind="panel"`);
 *  - a REFRESH behind content that stands there is the bar (`kind="bar"`): nothing jumps, nothing is drawn in place;
 *  - ONE wait, ONE loader: the outer one wins BY STRUCTURE — a page that waits draws its page loader INSTEAD of its parts, so ten
 *    parts are never ten loaders — and parts that wait together inside one panel share a {@link LoadingGroup}: one loader for the
 *    panel until its first part can be shown, then each remaining part its own small one — never five wheels in one column.
 *    Nothing here is counted for the whole app: a loader in one part never silences another part, hidden or not.
 * A read that FAILS or answers "nothing" ends its loader: the caller draws the sentence or the empty page in its place.
 *
 *  - PANEL — {@link Loading} `kind="panel"`: fills and centres in the box that is waiting. It needs no fixed height (it holds a
 *    small minimum, taken away with the loader) and never makes the box scroll.
 *  - INTRUSIVE — {@link Loading} `kind="page"`: a full-area animation for a change the person is waiting on (a page, a
 *    machine switch, the first load). It REPLACES the content, so draw it once per page, never once per panel.
 *  - NON-INTRUSIVE — a thin bar across the very top of the window for work that does NOT replace anything (a refresh,
 *    a poll, a panel's own read). A view says it is busy with {@link useBackgroundLoad}; the shell draws ONE bar
 *    ({@link LoadingBarHost}) however many views are busy, so ten panels reading at once are one bar, not ten lines.
 *
 * Both wait the one 300 ms threshold (`loading-gate.ts`, drawn by `loading.css`) before they show: a read that answers
 * inside it paints nothing, which is what stops a fast load from flashing. Reduced motion (the OS setting or Settings › Appearance › Motion) keeps both
 * visible and stills the movement. A loader leaves WITH its read: nothing of it is ever left drawn over the content that
 * replaced it (a page that has drawn shows no blocking loader). The mark and the bar read colour from the theme's tokens, light and dark alike.
 */
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { LOADING_DELAY_MS, LOADING_FADE_MS, LOADING_MIN_MS, loadingGateStyle } from './loading-gate.ts';
import { Spinner } from './spinner.tsx';

export { LOADING_DELAY_MS, LOADING_FADE_MS, LOADING_MIN_MS };

export interface LoadingGate {
  readonly delay?: number;
  readonly min?: number;
  readonly fade?: number;
}

/**
 * HOLDS A LOADER STEADY. Returns whether the loader should be MOUNTED for a wait that is `active`; the stylesheet keeps a
 * freshly mounted loader invisible for the same delay, so the two together give:
 *  - a wait that ends inside `delay` mounts nothing that was ever seen (no flash);
 *  - a wait that outlasts it is held until `delay + fade + min` after it began (so it is fully shown for `min`), however soon the answer arrives (no blink);
 *  - a wait that starts again while the loader is still held is the SAME loader, not a new one (no stutter, no stack).
 * The caller keeps showing what it was waiting for until this answers false.
 */
export function useHeldLoading(active: boolean, gate: LoadingGate = {}): boolean {
  const delay = gate.delay ?? LOADING_DELAY_MS;
  const min = gate.min ?? LOADING_MIN_MS;
  const fade = gate.fade ?? LOADING_FADE_MS;
  const began = useRef<number | undefined>(undefined);
  const [held, setHeld] = useState(active);
  useEffect(() => {
    if (active) {
      // The clock starts once the loader is IN the document, not when React first rendered it: a slow commit between the two would
      // otherwise be taken out of the minimum the person gets to see (a hold that ends a few ms short of its minimum).
      began.current ??= Date.now();
      setHeld(true);
      return undefined;
    }
    const start = began.current;
    if (start === undefined) {
      setHeld(false);
      return undefined;
    }
    const elapsed = Date.now() - start;
    const release = (): void => {
      began.current = undefined;
      setHeld(false);
    };
    // Never visible: let go now. Visible: stay until the minimum has run out.
    const remaining = elapsed < delay ? 0 : delay + fade + min - elapsed;
    if (remaining <= 0) {
      release();
      return undefined;
    }
    const timer = setTimeout(release, remaining);
    return () => clearTimeout(timer);
  }, [active, delay, min, fade]);
  return active || held;
}

const delayStyle = loadingGateStyle();

export interface LoadingProps {
  /**
   * `page`: the full-area animation, which REPLACES what is being waited for (draw it once per page).
   * `panel`: the FIRST read of a part (a panel, section, tab, dialog): fills that part and centres in it, both ways. Among the parts of one {@link LoadingGroup} only the lead part draws until a part has been shown.
   * `bar`: a non-intrusive wait — draws nothing in place and puts the shell's one top bar up while it is mounted.
   */
  readonly kind: 'page' | 'panel' | 'bar';
  /** What is being waited for, in the reader's words ("Checking what this daemon offers…"). */
  readonly label?: string;
  readonly className?: string;
  /**
   * `page` and `panel`: a small loader with no minimum height, for a small container (a popover, a section, a row) that must not jump
   * tall while it waits. A page-sized wait leaves this off.
   */
  readonly compact?: boolean;
  /** `page` only: how long the loader stays invisible before it fades in, in ms (default: the one 300 ms threshold). A wait the person is HELD on (a setup step) asks for less. */
  readonly delayMs?: number;
  /** `data-*` attributes a test or another feature reads off the loader (the marker the inline line used to carry). */
  readonly marks?: Readonly<Record<`data-${string}`, string>>;
}

export function Loading({ kind, label, className, compact = false, delayMs, marks }: LoadingProps) {
  if (kind === 'bar') return <BackgroundLoading label={label} marks={marks} />;
  if (kind === 'panel')
    return <PanelLoading className={className} compact={compact} delayMs={delayMs} label={label} marks={marks} />;
  return <PageLoading className={className} compact={compact} delayMs={delayMs} label={label} marks={marks} />;
}

/** The frame a column of loaders belongs to: a shell panel, a slot, a tab panel or the page's main area. */
const FRAME = '.fy-panel, [data-slot], [role="tabpanel"], main';

/**
 * Whether a page loader is already drawn ABOVE this loader in its own column: some ancestor, up to and including its frame (at most
 * eight levels), holds one. A page loader in another column (another frame) does not count, so a side panel is never silenced by a
 * page it is not part of.
 */
const pageAbove = (element: HTMLElement): boolean => {
  let node = element.parentElement;
  for (let depth = 0; node !== null && depth < 8; depth += 1) {
    if (node.querySelector('[data-loading="page"]') !== null) return true;
    if (node.matches(FRAME)) return false;
    node = node.parentElement;
  }
  return false;
};

/**
 * The first read of one part: drawn where it stands. Inside a {@link LoadingGroup} it is drawn only as the lead part or once a part
 * has been shown (then small, so five parts are never five wheels); a part that waits its turn, or whose page already shows a page
 * loader above it in the same column, keeps only its words for a screen reader (one wait, one wheel). It counts for nothing outside
 * its own column: it neither raises nor lowers the shell's bar, and a page loader elsewhere never silences it.
 */
function PanelLoading({
  label,
  className,
  compact,
  delayMs,
  marks,
}: Omit<LoadingProps, 'kind'> & { readonly compact: boolean }) {
  const group = useContext(GroupContext);
  const id = useId();
  const turn = useGroupTurn(group, id);
  const here = useRef<HTMLElement | null>(null);
  const mark = useCallback((node: HTMLElement | null): void => {
    here.current = node;
  }, []);
  // A page loader coming or going anywhere re-renders this loader (the count is the signal); the effect below then looks at ITS column.
  useSyncExternalStore(
    subscribe,
    () => pages,
    () => 0,
  );
  const [covered, setCovered] = useState(false);
  // After every render, never a dependency list: what it reads is the document around the loader, which no prop or state names.
  useLayoutEffect(() => {
    setCovered(here.current === null ? false : pageAbove(here.current));
  });
  if (turn === 'wait' || covered)
    return (
      <span className="sr-only" data-loading="queued" ref={mark} {...marks}>
        {label ?? 'Loading…'}
      </span>
    );
  const small = compact || turn === 'small';
  const extra = (small ? ' fy-loading--compact' : '') + (className === undefined ? '' : ` ${className}`);
  return (
    <div
      aria-live="polite"
      className={`fy-loading fy-loading--panel${extra}`}
      data-loading="panel"
      ref={mark}
      role="status"
      style={delayMs === undefined ? delayStyle : loadingGateStyle(delayMs)}
      {...marks}
    >
      <span aria-hidden="true" className="fy-loading__orb">
        <span className="fy-loading__ring" />
        <span className="fy-loading__ring fy-loading__ring--late" />
        <Spinner className="fy-loading__spin" size={small ? 24 : 38} />
      </span>
      <span className="fy-loading__label">{label ?? 'Loading…'}</span>
    </div>
  );
}

// ---- parts that wait together inside one panel --------------------------------------------------------------------

interface Group {
  /** The parts waiting now, in the order they began. */
  readonly waiting: string[];
  /** Whether some part of the group has been shown (its read ended): the others may then draw their own small loader. */
  shown: boolean;
  readonly listeners: Set<() => void>;
}
const GroupContext = createContext<Group | null>(null);

/**
 * The parts of ONE panel that wait at once (Info beside a ferret has many sections). The first part to wait is the panel's loader;
 * the others stay quiet until a part has been shown, and each then draws its own small loader. Wrap the panel's parts once.
 */
export function LoadingGroup({ children }: { readonly children: ReactNode }) {
  const group = useMemo<Group>(() => ({ waiting: [], shown: false, listeners: new Set() }), []);
  return <GroupContext.Provider value={group}>{children}</GroupContext.Provider>;
}

type Turn = 'lead' | 'small' | 'wait';

function useGroupTurn(group: Group | null, id: string): Turn {
  const [, bump] = useState(0);
  // Registered when the part is in the document, not while it renders (a render is never a side effect).
  useEffect(() => {
    if (group === null) return undefined;
    group.waiting.push(id);
    const tell = (): void => bump(n => n + 1);
    group.listeners.add(tell);
    for (const other of [...group.listeners]) other();
    return () => {
      group.waiting.splice(group.waiting.indexOf(id), 1);
      group.shown = true;
      group.listeners.delete(tell);
      for (const other of [...group.listeners]) other();
    };
  }, [group, id]);
  if (group === null) return 'lead';
  if (group.shown) return 'small';
  const first = group.waiting[0];
  // Before this part has registered (its first render) it is the lead only when nobody else waits.
  return first === undefined || first === id ? 'lead' : 'wait';
}

function PageLoading({
  label,
  className,
  compact,
  delayMs,
  marks,
}: Omit<LoadingProps, 'kind'> & { readonly compact: boolean }) {
  useEffect(() => {
    pages += 1;
    for (const listener of [...listeners]) listener();
    return () => {
      pages -= 1;
      for (const listener of [...listeners]) listener();
    };
  }, []);
  const extra = (compact ? ' fy-loading--compact' : '') + (className === undefined ? '' : ` ${className}`);
  return (
    <div
      aria-live="polite"
      className={`fy-loading fy-loading--page${extra}`}
      data-loading="page"
      role="status"
      style={delayMs === undefined ? delayStyle : loadingGateStyle(delayMs)}
      {...marks}
    >
      <span aria-hidden="true" className="fy-loading__orb">
        <span className="fy-loading__ring" />
        <span className="fy-loading__ring fy-loading__ring--late" />
        <Spinner className="fy-loading__spin" size={compact ? 24 : 38} />
      </span>
      <span className="fy-loading__label">{label ?? 'Loading…'}</span>
    </div>
  );
}

/** The non-intrusive kind: the words only for a screen reader, and the shell's one bar for everyone else. */
function BackgroundLoading({
  label,
  marks,
}: {
  readonly label: string | undefined;
  readonly marks: LoadingProps['marks'];
}) {
  useBackgroundLoad(true);
  return (
    <span className="sr-only" data-loading="background" role="status" {...marks}>
      {label ?? 'Loading…'}
    </span>
  );
}

/** The bar itself — drawn only by {@link LoadingBarHost}, once. Fixed to the top of the window, so it moves nothing. */
function TopBar() {
  return (
    <div aria-label="Loading" className="fy-loading-bar" data-loading="bar" role="progressbar" style={delayStyle}>
      <span className="fy-loading-bar__run" />
    </div>
  );
}

// ---- the background count: one bar for however many views are busy ------------------------------------------------

let busy = 0;
let pages = 0;
const listeners = new Set<() => void>();

function change(by: 1 | -1): void {
  busy += by;
  for (const listener of [...listeners]) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

// One indicator at a time: while a page loader is up the screen already shows the wait, so the bar is for side-only reads.
const barWanted = (): boolean => busy > 0 && pages === 0;

/**
 * Says this view is doing background work while `active` is true (a refresh, a poll, a read behind content that is
 * already drawn). It draws nothing itself: the shell's one top bar shows while ANY view is active.
 */
export function useBackgroundLoad(active: boolean): void {
  useEffect(() => {
    if (!active) return undefined;
    change(1);
    return () => change(-1);
  }, [active]);
}

/** Whether the shell's one bar is wanted right now: a view is busy in the background and no page loader is up. */
export function useAnyBackgroundLoad(): boolean {
  return useSyncExternalStore(subscribe, barWanted, () => false);
}

/** The shell's one top bar: drawn while any view says it is busy, nothing otherwise. Mount it once. */
export function LoadingBarHost() {
  const held = useHeldLoading(useAnyBackgroundLoad());
  // The hold keeps a bar steady while its read goes quiet, but a page loader that has started IS the one indicator now: the bar goes at once.
  const pageUp = useSyncExternalStore(
    subscribe,
    () => pages > 0,
    () => false,
  );
  return held && !pageUp ? <TopBar /> : null;
}
