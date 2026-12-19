/**
 * THE WAVEFORM IN THE COMPOSER while voice mode is on: it moves with the level of the sound this device is picking up, so the
 * person SEES that their voice is being recorded. A muted microphone sends zeros, so it goes flat; nothing moves it but the
 * microphone (no idle animation). Reduced motion swaps the moving bars for one level bar (`paintInputLevel`'s own rule).
 *
 * It is a picture, hidden from screen readers (the Mute microphone toggle beside it carries the words). The level is read from
 * the voice-mode store on this component's own 20 fps clock, so the page never re-renders for it.
 */
import { useEffect, useRef } from 'react';
import type { VoiceModeStore } from '../lib/voice-mode/voice-mode-store.ts';
import { paintInputLevel } from './input-waveform.tsx';

const FRAME_MS = 50;
const HISTORY_CAP = 64;

export function TalkWaveform({ ferretId, store }: { readonly ferretId: string; readonly store: VoiceModeStore }) {
  const canvas = useRef<HTMLCanvasElement | null>(null);
  useEffect(() => {
    const element = canvas.current;
    const context = element?.getContext('2d') ?? null;
    if (element === null || context === null) return undefined;
    const query = typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : null;
    const history: number[] = [];
    const paint = (): void => {
      // A muted microphone is flat whatever the last reading was.
      const level = store.get(ferretId).muted ? 0 : store.level(ferretId);
      history.push(level);
      if (history.length > HISTORY_CAP) history.shift();
      try {
        paintInputLevel(element, context, {
          history,
          level,
          reducedMotion: query?.matches === true,
          color: getComputedStyle(element).color || 'currentColor',
          pixelRatio: globalThis.devicePixelRatio ?? 1,
        });
      } catch {
        // A detached canvas: the next frame (or the cleanup) is the end of it.
      }
    };
    paint();
    const timer = setInterval(paint, FRAME_MS);
    return () => clearInterval(timer);
  }, [ferretId, store]);
  // `aria-hidden` sits on the wrapper, not the canvas: biome treats a <canvas> as focusable (the same as `input-waveform.tsx`).
  return (
    <span aria-hidden="true" className="fy-voice-wave">
      <canvas data-voice-wave="" ref={canvas} />
    </span>
  );
}
