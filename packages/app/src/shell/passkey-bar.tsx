import { useLayoutEffect, useRef } from 'react';
import type { PasskeyNeed } from '../passkey/passkey.ts';
import { useOptionalRouter } from '../router/router.tsx';
import { useBanner, useSetupHolder } from './banner-queue.ts';
import { useRuntimeVersion, useShell } from './context.tsx';
import { routeDaemon } from './nav-targets.ts';
import { useOverlayDaemon, useOverlayEntry } from './overlay-layers.tsx';

/** What the bar says for each passkey a machine wants, and the words on its one button. */
const WORDS: Readonly<Record<PasskeyNeed['kind'], { readonly line: string; readonly press: string }>> = {
  unlock: { line: 'This machine is locked until you confirm it’s you.', press: 'Unlock' },
  'step-up': { line: 'Part of this page needs you to confirm it’s you.', press: 'Confirm it’s you' },
};

/**
 * THE ONE PRESS FOR A PASSKEY NOBODY ASKED FOR YET (A555 r7).
 *
 * A read the person did not cause — the page loading after a reload or a deep link, a poll — raises no passkey prompt:
 * a modal nobody asked for, over the page, again and again, was the owner's "flickers ALOT". Its refusal is its answer.
 * But a refusal with no way to answer it is a dead end, and not every page draws its own "Confirm it's you". So when
 * the machine the route names refused such a read, the shell draws this one quiet line with one button: pressing it is
 * the person's act, so it opens the ONE prompt (Access's, with "Add a passkey" in it for a device that holds none), and
 * once confirmed the machine's views are built again so they read again (`ShellRuntime.confirmUnasked`).
 *
 * It is drawn IN FLOW in the frame's status strip (from `BackgroundViews`), a row under the top bar: never over the
 * header's own controls or under a phone's notch. A daemon-less screen (the pair-success screen, which offers its own
 * "Add a passkey now") gets no line.
 */
export function PasskeyBar() {
  const { runtime } = useShell();
  useRuntimeVersion(runtime);
  const router = useOptionalRouter();
  const route = router?.route;
  // An item opening OVER a page is a navigation too: the page's own entry does not change, the overlay's does (A555 r7).
  const pageEntry = router?.entryKey;
  const overEntry = useOverlayEntry();
  // Every navigation is told to the runtime BEFORE the new page's effects read (a layout effect runs first): those
  // reads are the page's, never the click's, so none of them opens the prompt (`ShellRuntime.noteNavigation`).
  useLayoutEffect(() => {
    if (pageEntry !== undefined || overEntry !== undefined) runtime.noteNavigation();
  }, [runtime, pageEntry, overEntry]);
  const busy = useRef(false);
  // An item of ANOTHER computer over this page: its unlock is the one asked for, not the page under it.
  const overDaemon = useOverlayDaemon();
  const daemon = overDaemon ?? (route === undefined ? undefined : routeDaemon(route));
  const need = daemon === undefined ? undefined : runtime.unaskedNeed(daemon);
  // The banner queue's first place: a machine that wants its unlock outranks every other banner (`banner-queue.ts`). Only
  // the unlock is that banner: a machine that asks THIS device for no unlock (a phone) never claims it, and a part of a
  // page that wants one confirmation takes the quieter `confirm` place beside it.
  const { turn } = useBanner(daemon, need?.kind === 'unlock' ? 'unlock' : 'confirm', need !== undefined);
  // An item opened from a link lies over the machine's Home, where unfinished setup steps hold every banner back. They are not on
  // screen then, and without this line the item could not be unlocked at all, so over a page it does not wait for them.
  const passesSetup = useSetupHolder(daemon) !== undefined && overEntry !== undefined;
  if (daemon === undefined || need === undefined || !(turn || passesSetup)) return null;
  const words = WORDS[need.kind];
  // Never disabled: the prompt hands focus back to this button when it closes. A second press while one is open is a no-op.
  const press = (): void => {
    if (busy.current) return;
    busy.current = true;
    void runtime.confirmUnasked(daemon).finally(() => {
      busy.current = false;
    });
  };
  return (
    <div className="fy-shell-line flex flex-wrap items-center gap-x-3 gap-y-1" data-passkey-bar={need.kind}>
      <p className="m-0 min-w-0 flex-1 text-ui leading-base text-fg">{words.line}</p>
      <button
        type="button"
        className="kt-btn shrink-0"
        data-variant="primary"
        data-passkey-bar-press=""
        onClick={press}
      >
        {words.press}
      </button>
    </div>
  );
}
