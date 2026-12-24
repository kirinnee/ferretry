/**
 * The browser entry for a face's evidence: the SHIPPED `FaceFrame` with a log around it, and nothing else of the app. The test drives it
 * through `window.faceScene`; every word the part says to the app lands in `log`.
 */
import { FaceFrame, facePaint } from '@ferretry/app';
import { useSyncExternalStore } from 'react';
import { createRoot } from 'react-dom/client';
import type { FaceWorld } from '../../../../contract/index.ts';

interface Shown {
  readonly key: number;
  readonly code: string;
  readonly css: string;
  readonly shown: boolean;
  readonly world: FaceWorld;
}

/** Made up: three ferrets, one of them waits for the person. */
const WORLD: FaceWorld = {
  dark: true,
  ferrets: [
    { asks: 0, harness: 'claude', id: 1, minutes: 3, name: 'Wren', state: 'working' },
    { asks: 1, harness: 'codex', id: 2, minutes: 1, name: 'Otter', state: 'needs-you' },
    { asks: 0, harness: 'claude', id: 3, minutes: 9, name: 'Ferret 3', state: 'idle' },
  ],
  height: 400,
  needsYou: 0,
  phone: false,
  still: false,
  width: 600,
};

const log: (readonly unknown[])[] = [];
const note =
  (what: string) =>
  (...more: readonly unknown[]): void => {
    log.push([what, ...more]);
  };
let now: Shown | null = null;
let count = 0;
const listeners = new Set<() => void>();
const change = (next: Shown | null): void => {
  now = next;
  for (const listener of listeners) listener();
};
/** How long the app itself stood still, looked at every 10 ms. */
const pauses: number[] = [];
let before = performance.now();
setInterval(() => {
  const at = performance.now();
  if (at - before > 100) pauses.push(Math.round(at - before));
  before = at;
}, 10);

Object.assign(window, {
  faceScene: {
    log,
    mount: (code: string, css = ''): void => {
      log.length = 0;
      pauses.length = 0;
      count += 1;
      change({ code, css, key: count, shown: true, world: WORLD });
    },
    pauses,
    set: (next: Partial<Pick<Shown, 'shown'> & FaceWorld>): void => {
      if (now === null) return;
      const { shown = now.shown, ...world } = next;
      change({ ...now, shown, world: { ...now.world, ...world } });
    },
    unmount: (): void => change(null),
  },
});

const paint = facePaint(document.documentElement, 'dark');
const Scene = () => {
  const face = useSyncExternalStore(
    listener => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => now,
  );
  return (
    <>
      <input aria-label="ours" />
      <div style={{ height: 400, width: 600 }}>
        {face !== null && (
          <FaceFrame
            file={{ code: face.code, codeLine: 1, css: face.css, cssLine: 1, title: 'Face' }}
            key={face.key}
            onClose={note('close')}
            onEnded={note('ended')}
            onEscape={note('escape')}
            onGo={note('go')}
            onOpen={note('open')}
            onParts={note('parts')}
            onProblem={note('problem')}
            onReady={note('ready')}
            paint={paint}
            shown={face.shown}
            title="Face"
            world={face.world}
          />
        )}
      </div>
    </>
  );
};

const root = document.getElementById('root');
if (root === null) throw new Error('the scene has no #root to mount into');
createRoot(root).render(<Scene />);
