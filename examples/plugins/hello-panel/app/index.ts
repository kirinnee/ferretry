/**
 * The client half: one browser file the app loads for this daemon. It runs walled off in a frame that can reach only this
 * daemon, and only under `/v1/hello-panel/`.
 *
 * WHAT THE FRAME RUNS is a default export of the shape `{ manifest, build }`, the same shape a built-in half has
 * (`implementApp`). It has NO imports: the build is sealed and installs nothing, so the SDK is not available here, and
 * `../manifest.ts` is not imported because it imports the SDK. The part of the manifest the app reads (the title and the
 * panels) is written out below instead: keep it equal to `manifest.ts`.
 *
 * HOOKS come from the frame's own copy of React, `globalThis.fyFrame.react`. This file bundles no React, so a hook here
 * is the frame's hook. The design kit's classes (`fy-btn`, `fy-stack`, `fy-row`, `fy-muted`, `fy-num`) take their colours
 * from the app's theme, so nothing here names one.
 */

type Element = unknown;
interface FrameReact {
  readonly createElement: (type: string, props?: Record<string, unknown> | null, ...children: unknown[]) => Element;
  readonly useState: <T>(initial: T | (() => T)) => [T, (next: T | ((previous: T) => T)) => void];
  readonly useEffect: (effect: () => void | (() => void), deps?: readonly unknown[]) => void;
  readonly useCallback: <F extends (...args: never[]) => unknown>(callback: F, deps: readonly unknown[]) => F;
}
interface Client {
  readonly call: (
    route: string,
    init?: { readonly query?: Record<string, string>; readonly body?: unknown },
  ) => Promise<unknown>;
}

const frame = (globalThis as unknown as { readonly fyFrame: { readonly react: FrameReact } }).fyFrame;
const { createElement: h, useCallback, useEffect, useState } = frame.react;

/** How often the panel asks the daemon again. */
const EVERY_MS = 5_000;

const manifest = {
  id: 'hello-panel',
  title: 'Hello Panel',
  ui: { panels: [{ slot: 'ferret.side', id: 'time', order: 90 }] },
};

type Shown =
  | { readonly kind: 'waiting' }
  | { readonly kind: 'time'; readonly now: string }
  | { readonly kind: 'failed' };

const instantOf = (body: unknown): string | undefined => {
  const now = (body as { readonly now?: unknown } | null)?.now;
  return typeof now === 'string' && !Number.isNaN(Date.parse(now)) ? now : undefined;
};

export default {
  half: 'app',
  manifest,
  build: ({ client }: { readonly client: Client }) => {
    const TimePanel = (): Element => {
      const [shown, setShown] = useState<Shown>({ kind: 'waiting' });
      const refresh = useCallback(() => {
        client
          .call('GET /v1/hello-panel/time')
          .then(body => {
            const now = instantOf(body);
            setShown(now === undefined ? { kind: 'failed' } : { kind: 'time', now });
          })
          .catch(() => setShown({ kind: 'failed' }));
      }, []);
      useEffect(() => {
        refresh();
        const timer = setInterval(refresh, EVERY_MS);
        return () => clearInterval(timer);
      }, [refresh]);
      const line =
        shown.kind === 'time'
          ? h('p', { className: 'fy-num', style: { textAlign: 'left' } }, new Date(shown.now).toLocaleTimeString())
          : h(
              'p',
              { className: 'fy-muted', role: 'status' },
              shown.kind === 'waiting' ? 'Asking the daemon…' : 'The daemon did not answer.',
            );
      return h(
        'div',
        { className: 'fy-stack' },
        h('p', { className: 'fy-muted' }, 'The daemon says it is:'),
        line,
        h(
          'div',
          { className: 'fy-row' },
          h('button', { className: 'fy-btn', type: 'button', onClick: refresh }, 'Refresh'),
        ),
      );
    };
    return { panels: { time: TimePanel } };
  },
};
