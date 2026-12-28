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
} from 'react';
import { ContextRing } from './context-ring.tsx';
import { type ContextUsage, contextReadout } from './context-readout.ts';

/**
 * THE RINGS UNDER THE MESSAGE BOX: 5h, 1w, and context while there is a live number for it. One row, one small sheet.
 *
 * Nothing here reads usage: a plugin that already has the numbers (Usage's quota panel) hands them over as
 * `RingSpec`s and this draws them. The composer hands the context numbers through `ComposerRingsProvider`;
 * a panel that draws the three rings CLAIMS the place, so the composer's own context ring (`ContextRingFallback`)
 * stands only while nobody has: the context ring is never lost when Usage is off, and never drawn twice.
 */

export interface RingSpec {
  readonly key: string;
  /** The word on a big screen: `5h`, `1w`, `context`. */
  readonly word: string;
  /** The word on a phone: `5h`, `1w`, `ctx`. */
  readonly short: string;
  /** The share used, 0..100; `undefined` is unknown: an empty ring, never 0. */
  readonly percent?: number | undefined;
  /** When it is free again, in words; `undefined` says nothing is known. */
  readonly free?: string | undefined;
  /** The harness is compacting: the ring turns instead of reporting a size that is about to be wrong. */
  readonly compacting?: boolean | undefined;
  /** The words for the screen reader, when they are not "<word> <number>". */
  readonly label?: string | undefined;
}

/** Amber from 70 %, red from 90 %, by the number a person reads. */
export const ringTone = (percent: number | undefined): 'ok' | 'warn' | 'err' => {
  if (percent === undefined) return 'ok';
  const shown = Math.round(percent);
  return shown >= 90 ? 'err' : shown >= 70 ? 'warn' : 'ok';
};

export const ringNumber = (percent: number | undefined): string =>
  percent === undefined || !Number.isFinite(percent)
    ? 'unknown'
    : `${Math.max(0, Math.min(100, Math.round(percent)))}%`;

const SIZE = 16;
const STROKE = 2.4;
const RADIUS = (SIZE - STROKE) / 2;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;

const COMPACTING_FILL = 25;

export function RingMark({
  percent,
  compacting = false,
}: {
  readonly percent?: number | undefined;
  readonly compacting?: boolean;
}) {
  const fill = compacting
    ? COMPACTING_FILL
    : percent === undefined || !Number.isFinite(percent)
      ? 0
      : Math.min(100, Math.max(0, percent));
  return (
    <svg
      aria-hidden="true"
      className="fy-ring__mark"
      data-compacting={compacting ? '' : undefined}
      focusable="false"
      height={SIZE}
      viewBox={`0 0 ${SIZE} ${SIZE}`}
      width={SIZE}
    >
      <circle className="fy-ring__track" cx={SIZE / 2} cy={SIZE / 2} fill="none" r={RADIUS} strokeWidth={STROKE} />
      <circle
        className="fy-ring__fill"
        cx={SIZE / 2}
        cy={SIZE / 2}
        fill="none"
        r={RADIUS}
        strokeDasharray={`${(CIRCUMFERENCE * fill) / 100} ${CIRCUMFERENCE}`}
        strokeWidth={STROKE}
        transform={`rotate(-90 ${SIZE / 2} ${SIZE / 2})`}
      />
    </svg>
  );
}

export interface RingsGroupProps {
  readonly rings: readonly RingSpec[];
  /** The one quiet line: the login's name and the age of the reading. */
  readonly note?: string | undefined;
  /** A way to the context page from the sheet. */
  readonly onOpenContext?: (() => void) | undefined;
  /** A login that needs the person: said in the row in words, as today. */
  readonly alert?: string | undefined;
  /** A quiet word beside the rings: "no usage data", or the money a credit-billed login has. */
  readonly quiet?: string | undefined;
}

/** The row of rings and the ONE sheet any of them opens upward. */
export function RingsGroup({ rings, note, onOpenContext, alert, quiet }: RingsGroupProps) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLSpanElement>(null);
  const openerRef = useRef<HTMLButtonElement | null>(null);
  const sheetId = useId();
  const sheetRef = useRef<HTMLDivElement>(null);

  // Keep the sheet inside the window: a phone puts the rings far from the left edge.
  useLayoutEffect(() => {
    const sheet = sheetRef.current;
    if (!open || sheet === null || typeof window === 'undefined') return;
    sheet.style.transform = '';
    const box = sheet.getBoundingClientRect();
    const over = box.right - (window.innerWidth - 8);
    if (over > 0) sheet.style.transform = `translateX(${-Math.min(over, Math.max(0, box.left - 8))}px)`;
  }, [open]);

  const close = useCallback((giveFocusBack: boolean) => {
    setOpen(false);
    if (giveFocusBack) openerRef.current?.focus();
  }, []);

  useEffect(() => {
    if (!open || typeof document === 'undefined') return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.stopPropagation();
      close(true);
    };
    const onPress = (event: Event) => {
      if (rootRef.current?.contains(event.target as Node)) return;
      close(false);
    };
    document.addEventListener('keydown', onKey, true);
    document.addEventListener('pointerdown', onPress, true);
    return () => {
      document.removeEventListener('keydown', onKey, true);
      document.removeEventListener('pointerdown', onPress, true);
    };
  }, [open, close]);

  return (
    <span className="fy-rings" data-rings="" ref={rootRef}>
      {rings.map(ring => (
        <button
          aria-controls={open ? sheetId : undefined}
          aria-expanded={open}
          aria-label={
            ring.compacting === true
              ? 'Compacting context…'
              : (ring.label ?? `${ring.word} ${ringNumber(ring.percent)}`)
          }
          data-compacting={ring.compacting === true ? '' : undefined}
          className="fy-ring"
          data-ring={ring.key}
          data-tone={ringTone(ring.percent)}
          data-unknown={ring.percent === undefined ? '' : undefined}
          key={ring.key}
          onClick={event => {
            openerRef.current = event.currentTarget;
            setOpen(value => !value);
          }}
          type="button"
        >
          <RingMark compacting={ring.compacting === true} percent={ring.percent} />
          <span aria-hidden="true" className="fy-ring__word fy-ring__word--long">
            {ring.word}
          </span>
          <span aria-hidden="true" className="fy-ring__word fy-ring__word--short">
            {ring.short}
          </span>
          {ring.percent === undefined ? null : (
            <span aria-hidden="true" className="fy-ring__number">
              {ringNumber(ring.percent)}
            </span>
          )}
        </button>
      ))}
      {alert === undefined ? null : (
        <span className="fy-ring__alert" role="status">
          {alert}
        </span>
      )}
      {quiet === undefined ? null : <span className="fy-ring__quiet">{quiet}</span>}
      {open ? (
        <div aria-label="Usage" className="fy-rings-sheet" id={sheetId} ref={sheetRef} role="dialog">
          <ul className="fy-rings-sheet__lines">
            {rings.map(ring => (
              <li className="fy-rings-sheet__line" data-ring={ring.key} key={ring.key}>
                <span className="fy-rings-sheet__name">{ring.word}</span>
                <span className="fy-rings-sheet__free">
                  {ring.free ?? (ring.percent === undefined ? '' : 'unknown')}
                </span>
                <span className="fy-rings-sheet__number" data-tone={ringTone(ring.percent)}>
                  {ringNumber(ring.percent)}
                </span>
              </li>
            ))}
          </ul>
          {note === undefined ? null : <p className="fy-rings-sheet__note">{note}</p>}
          {onOpenContext === undefined ? null : (
            <button
              className="fy-rings-sheet__more"
              onClick={() => {
                close(false);
                onOpenContext();
              }}
              type="button"
            >
              Open context
            </button>
          )}
        </div>
      ) : null}
    </span>
  );
}

/** What the composer knows about the context window, handed to whichever panel draws the rings. */
interface ComposerRingsValue {
  readonly context?: ContextUsage | undefined;
  readonly compacting?: boolean | undefined;
  readonly onOpenContext?: (() => void) | undefined;
  readonly claim: () => () => void;
}

const ComposerRingsContext = createContext<ComposerRingsValue | null>(null);
const ClaimedContext = createContext<boolean>(false);

export function ComposerRingsProvider({
  context,
  compacting,
  onOpenContext,
  children,
}: {
  readonly context?: ContextUsage | undefined;
  readonly compacting?: boolean | undefined;
  readonly onOpenContext?: (() => void) | undefined;
  readonly children: ReactNode;
}) {
  const [claims, setClaims] = useState(0);
  const claim = useCallback(() => {
    setClaims(count => count + 1);
    return () => setClaims(count => count - 1);
  }, []);
  const value = useMemo(
    () => ({ context, compacting, onOpenContext, claim }),
    [context, compacting, onOpenContext, claim],
  );
  return (
    <ComposerRingsContext.Provider value={value}>
      <ClaimedContext.Provider value={claims > 0}>{children}</ClaimedContext.Provider>
    </ComposerRingsContext.Provider>
  );
}

/** The composer's own context ring: drawn only while no panel has claimed the rings. */
export function ContextRingFallback() {
  const rings = useContext(ComposerRingsContext);
  const claimed = useContext(ClaimedContext);
  if (rings === null || rings.context === undefined || claimed) return null;
  return (
    <ContextRing
      context={rings.context}
      {...(rings.compacting === undefined ? {} : { compacting: rings.compacting })}
      {...(rings.onOpenContext === undefined ? {} : { onOpen: rings.onOpenContext })}
    />
  );
}

/** The context ring as a spec, and the way to its page; `claim` marks the place taken while the caller is mounted. */
export function useComposerRings(): {
  /** `undefined` outside a composer, and while the context has no live number (and is not compacting): no ring is drawn, never an empty one. */
  readonly context: RingSpec | undefined;
  readonly onOpenContext?: (() => void) | undefined;
  readonly compacting: boolean;
} {
  const rings = useContext(ComposerRingsContext);
  const claim = rings?.claim;
  // Before paint: the composer's own ring must never show for a moment and then go.
  useLayoutEffect(() => claim?.(), [claim]);
  const usage = rings?.context;
  const readout = usage === undefined ? undefined : contextReadout(usage);
  return {
    context:
      rings === null || (readout === undefined && rings.compacting !== true)
        ? undefined
        : {
            key: 'context',
            word: 'context',
            short: 'ctx',
            percent: readout?.fill,
            compacting: rings.compacting === true,
            free: readout === undefined ? undefined : rings.compacting === true ? 'compacting now' : readout.text,
          },
    onOpenContext: rings?.onOpenContext,
    compacting: rings?.compacting === true,
  };
}
