import { useEffect } from 'react';
import type { FaceEnd, FaceFile, FacePart, FacePlace, FaceWorld } from '../../fy-render/bounds.ts';

/**
 * A STAND-IN FOR THE FRAME (until `face/frame/face-frame.tsx` is merged): the same props as anahy's `FaceFrame`, but it only
 * reports its first drawing and ONE chat hole for the open ferret (or for the first ferret of the world), so the app's own parts
 * can be built and tested against it. It runs no code of the face and draws a plain list of the ferrets' names.
 */

export interface FacePaint {
  readonly scheme: 'dark' | 'light';
  readonly tokens: Readonly<Record<string, string>>;
}

export interface FaceProblem {
  readonly words: string;
  readonly line?: number;
}

export interface FaceFrameProps {
  readonly file: FaceFile;
  readonly world: FaceWorld;
  readonly paint: FacePaint;
  readonly title: string;
  readonly shown: boolean;
  readonly onReady?: () => void;
  readonly onParts?: (parts: readonly FacePart[]) => void;
  readonly onOpen: (id: number) => void;
  readonly onClose: () => void;
  readonly onGo: (place: FacePlace) => void;
  readonly onEscape?: () => void;
  readonly onProblem?: (problem: FaceProblem) => void;
  readonly onEnded: (why: FaceEnd, problem?: FaceProblem) => void;
}

/** The colours of the app, read where the face stands: the scheme the document is in. */
export function facePaintStandIn(element: Element | null): FacePaint {
  const dark =
    element?.closest('[data-theme]')?.getAttribute('data-theme')?.includes('dark') === true ||
    (typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-color-scheme: dark)').matches);
  return { scheme: dark ? 'dark' : 'light', tokens: {} };
}

/** A hole in the middle right of the frame: wide enough to hold a real chat. */
const HOLE = { x: 280, y: 60, w: 480, h: 480 } as const;

export function FaceFrameStandIn({ world, shown, onReady, onParts, onOpen }: FaceFrameProps) {
  const ferret = world.open ?? world.ferrets[0]?.id;
  useEffect(() => {
    onReady?.();
  }, [onReady]);
  useEffect(() => {
    onParts?.(ferret === undefined ? [] : [{ name: 'chat', ferret, ...HOLE }]);
  }, [onParts, ferret]);
  return (
    <div
      className="fy-face-stand-in"
      data-shown={shown ? '' : undefined}
      style={{ visibility: shown ? 'visible' : 'hidden' }}
    >
      <ul>
        {world.ferrets.map(item => (
          <li key={item.id}>
            <button type="button" data-open={item.id} onClick={() => onOpen(item.id)}>
              {item.name}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
