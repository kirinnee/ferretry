/**
 * THE PREVIEW OF A FACE IN THE CHAT (piece 7): what stands where a ferret's `<!-- fy face 1 -->` file is, and the one line of OURS
 * under it.
 *
 *   - A stage that plays the face with MADE-UP ferrets (`@ferretry/app` `madeUpWorld`), at phone or laptop size. Until the real
 *     frame (the drawer and the Worker) is there it is today's sealed interactive frame with a stand-in for the face's language
 *     (`fy-render-face-page.ts`). A press on a ferret says "Here the real chat opens." There is no real ferret in it.
 *   - Under it, OUTSIDE the frame: **Use this look**, then **Undo**. The use itself is the app's (`actions.use`, piece 1b's
 *     `useFace(file)`; until it is there the line is a stand-in that only remembers the press). ONLY A PRESS ON THIS BUTTON USES A
 *     FACE: not a reload, not an old chat, not another device, and not a button the face paints, because the face is in a frame
 *     that holds no way to call `actions`, and a press inside it never reaches this document.
 *   - A file that is not a face, or a preview that stopped: one line, and **Tell the ferret**, which puts the words in the message
 *     box (`actions.tell`) and never sends them.
 *
 * It holds no credential and no connection: its props are the file's text, a paint and three callbacks.
 */
import { MADE_UP_LAPTOP, MADE_UP_PHONE, madeUpWorld } from '@ferretry/app';
import { useCallback, useMemo, useState } from 'react';
import { readFaceFile } from '../../contract/index.ts';
import './fy-render-face.css';
import type { FyRenderBlock } from './fy-render.ts';
import { FACE_PREVIEW_STAGE, type FacePreviewView, facePreviewPage } from './fy-render-face-page.ts';
import { FyRenderHtmlFrame, type FyRenderHtmlPaint } from './fy-render-html-frame.tsx';
import type { FyRenderSandboxFailure } from './fy-render-sandbox.tsx';

/** What the preview may ask of the app. All three are the app's, none is the face's. */
export interface FyRenderFaceActions {
  /**
   * The person pressed **Use this look**: make this file the front of the app on this device. Absent until the app side (piece
   * 1b's `useFace`) is wired: the button is then shown but cannot be pressed, so it never claims a look is in use that is not.
   */
  readonly use?: (file: string) => void;
  /** The person pressed **Undo**: back to the look before. */
  readonly undo?: () => void;
  /** Put these words in the message box. Never sends them. */
  readonly tell?: (words: string) => void;
}

interface FyRenderFaceProps {
  /** The face file, as the block carries it. */
  readonly source: string;
  readonly alt: string;
  readonly paint: FyRenderHtmlPaint;
  readonly actions?: FyRenderFaceActions;
}

/** The made-up crowd: this many ferrets, at these seconds, one made-up world per step. */
const PREVIEW_FERRETS = 12;
const PREVIEW_STEPS = 6;
const STEP_SECONDS = 4;

const prefersStill = (): boolean =>
  typeof window !== 'undefined' &&
  typeof window.matchMedia === 'function' &&
  window.matchMedia('(prefers-reduced-motion: reduce)').matches;

const startView = (): FacePreviewView =>
  typeof window !== 'undefined' && window.innerWidth < 640 ? 'phone' : 'laptop';

const noop = (): void => undefined;

/** What the preview says when its frame gives up. Plain words; the kind is the frame's own. */
const stopped = (failure: FyRenderSandboxFailure): string =>
  failure.kind === 'lifetime' ? 'The preview ran too long and was stopped.' : 'The preview could not start.';

export function FyRenderFace({ source, alt, paint, actions }: FyRenderFaceProps) {
  const parsed = useMemo(() => readFaceFile(source), [source]);
  const [view, setView] = useState<FacePreviewView>(startView);
  const [used, setUsed] = useState(false);
  const [ready, setReady] = useState(false);
  const [stoppedWords, setStoppedWords] = useState<string | null>(null);
  const still = useMemo(prefersStill, []);

  const block = useMemo((): FyRenderBlock | null => {
    if (!parsed.ok) return null;
    const base = view === 'phone' ? MADE_UP_PHONE : MADE_UP_LAPTOP;
    const size = FACE_PREVIEW_STAGE[view];
    const worlds = Array.from({ length: PREVIEW_STEPS }, (_, step) =>
      madeUpWorld(PREVIEW_FERRETS, step * STEP_SECONDS, { ...base, ...size, dark: paint.scheme === 'dark', still }),
    );
    const page = facePreviewPage(parsed, worlds, view);
    return { type: 'html', alt, payload: page, source: page };
  }, [parsed, view, alt, paint.scheme, still]);

  const onFailed = useCallback((failure: FyRenderSandboxFailure) => setStoppedWords(stopped(failure)), []);
  const onRendered = useCallback(() => setReady(true), []);

  const problem = !parsed.ok ? parsed.sentence : stoppedWords;
  const tell = actions?.tell;

  return (
    <div className="fy-face" data-fy-face="true">
      {block === null || stoppedWords !== null ? null : (
        <>
          <div className="fy-face__views">
            {(['phone', 'laptop'] as const).map(each => (
              <button
                aria-label={each === 'phone' ? 'Preview as a phone' : 'Preview as a laptop'}
                aria-pressed={view === each}
                className="fy-face__view"
                key={each}
                onClick={() => {
                  setReady(false);
                  setView(each);
                }}
                type="button"
              >
                {each === 'phone' ? 'Phone' : 'Laptop'}
              </button>
            ))}
          </div>
          <div className="fy-face__stage" data-fy-face-view={view}>
            <FyRenderHtmlFrame
              block={block}
              fullscreen={false}
              key={`face:${view}:${source.length}`}
              onEscape={noop}
              onFailed={onFailed}
              onRendered={onRendered}
              paint={paint}
              ready={ready}
              title={`Preview of a face, with made-up ferrets: ${alt}`}
            />
          </div>
        </>
      )}
      <div className="fy-face__line" data-fy-face-line="true">
        {problem === null ? null : (
          <p className="fy-face__problem" role="alert">
            {problem}
          </p>
        )}
        {problem !== null && tell !== undefined ? (
          <button
            className="fy-face__button"
            onClick={() => tell(`The face does not work: ${problem} Please fix it.`)}
            type="button"
          >
            Tell the ferret
          </button>
        ) : null}
        {used ? (
          <>
            <span className="fy-face__used" role="status">
              This look is in use.
            </span>
            <button
              className="fy-face__button"
              onClick={() => {
                actions?.undo?.();
                setUsed(false);
              }}
              type="button"
            >
              Undo
            </button>
          </>
        ) : (
          <button
            className="fy-face__button fy-face__button--primary"
            disabled={!parsed.ok || stoppedWords !== null || actions?.use === undefined}
            onClick={() => {
              actions?.use?.(source);
              setUsed(true);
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
