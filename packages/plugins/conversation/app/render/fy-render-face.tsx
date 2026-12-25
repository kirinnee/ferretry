/**
 * THE PREVIEW OF A FACE IN THE CHAT (piece 7): what stands where a ferret's `<!-- fy face 1 -->` file is, and the one line of OURS
 * under it.
 *
 *   - A stage that plays the face in the REAL frame (`FaceFrame` of `@ferretry/app`: the face's code runs in a Worker inside a
 *     sealed frame) with MADE-UP ferrets (`madeUpWorld`), at phone or laptop size. A press on a ferret says "Here the real chat
 *     opens." and the hole the face leaves for it shows as a labelled box. There is no real ferret in it.
 *   - Under it, OUTSIDE the frame: **Use this look**, then **Undo**. The use itself is the app's (`actions.use`; until the app gives
 *     it the button stays off). ONLY A PRESS ON THIS BUTTON USES A FACE: not a reload, not an old chat, not another device, and not a
 *     button the face paints, because the face is in a frame that holds no way to call `actions`, and a press inside it never
 *     reaches this document.
 *   - A file that is not a face, or a preview that stopped: one line of plain text a person can select and copy (a "Tell the
 *     ferret" button that puts it in the message box is left for the next piece).
 *
 * It holds no credential and no connection: its props are the file's text, a paint and two callbacks.
 */
import { FaceFrame, type FacePaint, facePaint, MADE_UP_LAPTOP, MADE_UP_PHONE, madeUpWorld, useActiveFace } from '@ferretry/app';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { type FaceEnd, type FacePart, type FacePlace, type FaceProblem, readFaceFile } from '../../contract/index.ts';
import './fy-render-face.css';
import type { FyRenderHtmlPaint } from './fy-render-html-frame.tsx';

/** What the preview may ask of the app: both are the app's, none is the face's. */
export interface FyRenderFaceActions {
  /**
   * The person pressed **Use this look**: make this file the front of the app on this device. Absent until the app gives it: the
   * button is then shown but cannot be pressed, so it never claims a look is in use that is not.
   */
  readonly use?: (file: string) => void;
  /** The person pressed **Undo**: back to the look before. */
  readonly undo?: () => void;
}

interface FyRenderFaceProps {
  /** The face file, as the block carries it. */
  readonly source: string;
  readonly alt: string;
  readonly paint: FyRenderHtmlPaint;
  readonly actions?: FyRenderFaceActions;
}

type PreviewView = 'phone' | 'laptop';

/** What a window looks like at each size: the face is told this, and the stage is this big before it is scaled to the column. */
/** After the preview changes its size or its words, "Use this look" waits this long: a finger already on its way must not hit a button that moved. */
const SETTLE_MS = 750;

/** The border of the stage, both sides: it is part of the column, not of the window inside it. */
const STAGE_BORDER = 2;

/**
 * The scale of a stage in a column. It is read from the COLUMN (the outer box), never from the stage whose own width follows the
 * scale: that fed itself, 2 px of border smaller each round. A change of a hair is no change, so the observer cannot go round.
 */
export const fitScale = (column: number, wide: number, current: number): number => {
  const next = column > STAGE_BORDER ? Math.min(1, (column - STAGE_BORDER) / wide) : 1;
  return Math.abs(next - current) > 0.005 ? next : current;
};

const STAGE = {
  phone: { width: 390, height: 640 },
  laptop: { width: 1000, height: 560 },
} as const satisfies Record<PreviewView, { width: number; height: number }>;

/** The made-up crowd, and how often its states move. */
const PREVIEW_FERRETS = 12;
const TICK_MS = 1_000;

/** The words the stand-in says for a press; the real app opens the real thing. */
const OPEN_NOTE = 'Here the real chat opens.';

const END_WORDS: Readonly<Record<FaceEnd, string>> = {
  failed: 'The face did not start.',
  silent: 'The face stopped answering.',
  flood: 'The face sent too many messages.',
  slow: 'The face made the page slow.',
  left: 'The face left its frame.',
  closed: 'The preview could not start.',
};

const ended = (why: FaceEnd, problem?: FaceProblem): string =>
  problem === undefined
    ? END_WORDS[why]
    : `${END_WORDS[why]} ${problem.words}${problem.line === undefined ? '' : ` (line ${problem.line})`}`;

const REDUCE = '(prefers-reduced-motion: reduce)';
const prefersStill = (): boolean =>
  typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia(REDUCE).matches;

/** Whether the device asks for less motion, read at mount and again whenever the person changes it. */
const useStill = (): boolean => {
  const [still, setStill] = useState(prefersStill);
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const query = window.matchMedia(REDUCE);
    if (typeof query.addEventListener !== 'function') return;
    const change = (): void => setStill(query.matches);
    query.addEventListener('change', change);
    return () => query.removeEventListener('change', change);
  }, []);
  return still;
};

/** A look is the face's own code and may move or flash: the one line of ours about it, above "Use this look" and on the "Show it" box. */
export const MAY_FLASH = 'This look may move or flash.';

/**
 * THE ONE SWITCH. A device that asks for less motion (prefers-reduced-motion) NEVER starts a preview by itself: it shows
 * {@link MAY_FLASH} and a press on "Show it". Set this to true and EVERY device waits for that press; nothing else changes.
 */
export const PREVIEW_STARTS_BY_PRESS_FOR_EVERYONE = false;

const startView = (): PreviewView => (typeof window !== 'undefined' && window.innerWidth < 640 ? 'phone' : 'laptop');

const HOLE_LABEL: Readonly<Record<FacePart['name'], string>> = {
  chat: 'The real chat goes here',
  feed: 'The real feed goes here',
};

const PLACE_NOTE: Readonly<Record<FacePlace, string>> = {
  home: 'Here the real home page opens.',
  agenda: 'Here the real agenda opens.',
  board: 'Here the real board opens.',
};

/**
 * The world a preview plays: MADE-UP ferrets only ('madeUpWorld'), the size of a window of that kind.
 *
 * @internal Exported so a test can hold that no real name is ever in it.
 */
export const previewWorld = (view: PreviewView, seconds: number, dark: boolean, still: boolean, open?: number) =>
  madeUpWorld(PREVIEW_FERRETS, seconds, {
    ...(view === 'phone' ? MADE_UP_PHONE : MADE_UP_LAPTOP),
    ...STAGE[view],
    dark,
    still,
    ...(open === undefined ? {} : { open }),
  });

export function FyRenderFace({ source, alt, paint, actions }: FyRenderFaceProps) {
  const parsed = useMemo(() => readFaceFile(source), [source]);
  const [view, setView] = useState<PreviewView>(startView);
  // Whether this look is in use is the DEVICE's answer (the app's store of the look), never a memory of a press here: the corner's
  // Normal look, Undo in another message and a reload all change it, and this line must follow.
  const used = useActiveFace() === source;
  const [stoppedWords, setStoppedWords] = useState<string | null>(null);
  const [softProblem, setSoftProblem] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [open, setOpen] = useState<number | undefined>(undefined);
  const [parts, setParts] = useState<readonly FacePart[]>([]);
  const [seconds, setSeconds] = useState(0);
  const [scale, setScale] = useState(1);
  const [colours, setColours] = useState<FacePaint | null>(null);
  const still = useStill();
  const needsPress = still || PREVIEW_STARTS_BY_PRESS_FOR_EVERYONE;
  const [shownIt, setShownIt] = useState(false);
  const waiting = needsPress && !shownIt;
  // A device that turns reduced motion ON while a preview plays stops it and asks again.
  useEffect(() => {
    if (still) setShownIt(false);
  }, [still]);
  const stage = useRef<HTMLDivElement | null>(null);
  const column = useRef<HTMLDivElement | null>(null);
  const scaleNow = useRef(1);
  const settle = useRef<number | undefined>(undefined);
  const [settling, setSettling] = useState(true);

  // A new size, a new view or new words start the wait again: "Use this look" stays off until the preview has stood still.
  const touch = useCallback(() => {
    setSettling(true);
    window.clearTimeout(settle.current);
    settle.current = window.setTimeout(() => setSettling(false), SETTLE_MS);
  }, []);
  useEffect(() => {
    touch();
    return () => window.clearTimeout(settle.current);
  }, [touch]);

  // The made-up world moves a little each second, unless the person asked for stillness.
  useEffect(() => {
    if (still || waiting || stoppedWords !== null) return;
    const timer = window.setInterval(() => setSeconds(each => each + TICK_MS / 1_000), TICK_MS);
    return () => window.clearInterval(timer);
  }, [still, waiting, stoppedWords]);

  const world = useMemo(
    () => previewWorld(view, seconds, paint.scheme === 'dark', still, open),
    [view, seconds, paint.scheme, still, open],
  );

  // The app's colours, read where the stage stands, again whenever the scheme changes.
  useLayoutEffect(() => {
    if (stage.current !== null) setColours(facePaint(stage.current, paint.scheme));
  }, [paint.scheme, waiting]);

  // The stage is as big as a window of that kind, scaled down to the column it stands in.
  useLayoutEffect(() => {
    const element = column.current;
    if (element === null) return;
    const fit = (): void => {
      const next = fitScale(element.clientWidth, STAGE[view].width, scaleNow.current);
      if (next === scaleNow.current) return;
      scaleNow.current = next;
      setScale(next);
      touch();
    };
    fit();
    if (typeof ResizeObserver === 'undefined') return;
    const watcher = new ResizeObserver(fit);
    watcher.observe(element);
    return () => watcher.disconnect();
  }, [view, touch]);

  const onEnded = useCallback(
    (why: FaceEnd, problem?: FaceProblem) => {
      setStoppedWords(ended(why, problem));
      touch();
    },
    [touch],
  );
  const onProblem = useCallback(
    (problem: FaceProblem) => {
      setSoftProblem(`${problem.words}${problem.line === undefined ? '' : ` (line ${problem.line})`}`);
      touch();
    },
    [touch],
  );
  const onOpen = useCallback(
    (id: number) => {
      setOpen(id);
      setNote(OPEN_NOTE);
      touch();
    },
    [touch],
  );
  const onClose = useCallback(() => {
    setOpen(undefined);
    setNote(null);
    touch();
  }, [touch]);
  const onGo = useCallback(
    (place: FacePlace) => {
      setNote(PLACE_NOTE[place]);
      touch();
    },
    [touch],
  );

  const problem = !parsed.ok ? parsed.sentence : (stoppedWords ?? softProblem);
  const playing = parsed.ok && stoppedWords === null && !waiting;
  const size = STAGE[view];

  return (
    <div className="fy-face-preview" data-fy-face-preview="true" ref={column}>
      {waiting && parsed.ok && stoppedWords === null ? (
        <div
          className="fy-face-preview__wait"
          data-fy-face-preview-wait="true"
          style={{ minHeight: Math.min(size.height * scale, 160) }}
        >
          <p className="fy-face-preview__motion">{MAY_FLASH}</p>
          <button
            className="fy-face-preview__button"
            onClick={() => {
              setShownIt(true);
              touch();
            }}
            type="button"
          >
            Show it
          </button>
        </div>
      ) : parsed.ok && stoppedWords === null ? (
        <>
          <div className="fy-face-preview__views">
            {(['phone', 'laptop'] as const).map(each => (
              <button
                aria-label={each === 'phone' ? 'Preview as a phone' : 'Preview as a laptop'}
                aria-pressed={view === each}
                className="fy-face-preview__view"
                key={each}
                onClick={() => {
                  setParts([]);
                  setOpen(undefined);
                  setNote(null);
                  setView(each);
                  touch();
                }}
                type="button"
              >
                {each === 'phone' ? 'Phone' : 'Laptop'}
              </button>
            ))}
          </div>
          <div
            className="fy-face-preview__stage"
            data-fy-face-preview-view={view}
            style={{ height: size.height * scale, width: size.width * scale }}
          >
            <div
              className="fy-face-preview__window"
              ref={stage}
              style={{ height: size.height, transform: `scale(${scale})`, width: size.width }}
            >
              {colours === null ? null : (
                <FaceFrame
                  file={parsed}
                  key={`face:${view}:${source.length}`}
                  onClose={onClose}
                  onEnded={onEnded}
                  onGo={onGo}
                  onOpen={onOpen}
                  onParts={setParts}
                  onProblem={onProblem}
                  paint={colours}
                  shown
                  title={`Preview of a face, with made-up ferrets: ${alt}`}
                  world={world}
                />
              )}
              {parts.map(part => (
                <div
                  className="fy-face-preview__hole"
                  key={`${part.name}:${part.ferret}`}
                  style={{ height: part.h, left: part.x, top: part.y, width: part.w }}
                >
                  {HOLE_LABEL[part.name]}
                </div>
              ))}
            </div>
          </div>
        </>
      ) : stoppedWords !== null ? (
        <div className="fy-face-preview__stage" style={{ height: size.height * scale, width: size.width * scale }} />
      ) : null}
      <div className="fy-face-preview__says" data-fy-face-preview-says="true">
        {needsPress && !waiting ? (
          <p className="fy-face-preview__motion" data-fy-face-preview-motion="true">
            {MAY_FLASH}
          </p>
        ) : null}
        {note === null || !playing ? null : (
          <p className="fy-face-preview__note" role="status">
            {note}
          </p>
        )}
        {problem === null ? null : (
          <p className="fy-face-preview__problem" role="alert">
            {problem}
          </p>
        )}
      </div>
      <div className="fy-face-preview__line" data-fy-face-preview-line="true">
        {used ? (
          <>
            <span className="fy-face-preview__used" role="status">
              This look is in use.
            </span>
            <button
              className="fy-face-preview__button"
              onClick={() => {
                actions?.undo?.();
              }}
              type="button"
            >
              Undo
            </button>
          </>
        ) : (
          <button
            className="fy-face-preview__button fy-face-preview__button--primary"
            disabled={settling || waiting || !parsed.ok || stoppedWords !== null || actions?.use === undefined}
            onClick={() => {
              actions?.use?.(source);
            }}
            type="button"
          >
            Use this look
          </button>
        )}
      </div>
    </div>
  );
}
