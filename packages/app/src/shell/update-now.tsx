import { RESTART_AND_FERRETS } from '@ferretry/std';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { Button } from '../ui/primitives.tsx';
import { UPDATE_DAEMON_COMMAND } from '../client/sentences.ts';
import { browserFeedAwarePollEnvironment } from '../poll/feed-aware-poll.ts';
import { UpdateDoorStore, type UpdateDoorView } from './update-door.ts';
import './update-now.css';

/** The two calls of a machine's update door, over whichever client the caller has. */
export interface UpdateDoorCalls {
  call(
    route: string,
    init?: { readonly body?: unknown; readonly quiet?: boolean; readonly signal?: AbortSignal },
  ): Promise<unknown>;
}

export interface UpdateDoorHold {
  readonly view: UpdateDoorView;
  readonly press: () => void;
}

/** One machine's update door while the caller is drawn; `undefined` calls: no machine to ask, and it stays closed. */
export function useUpdateDoor(calls: UpdateDoorCalls | undefined): UpdateDoorHold {
  const [store] = useState(
    () =>
      new UpdateDoorStore({
        read: async () => {
          if (calls === undefined) throw new Error('no machine');
          return await calls.call('GET /v1/update-door', { quiet: true });
        },
        press: async signal => {
          if (calls === undefined) throw new Error('no machine');
          return await calls.call('POST /v1/update-door', { body: {}, signal });
        },
        later: (work, milliseconds) => {
          const timer = setTimeout(work, milliseconds);
          return () => clearTimeout(timer);
        },
        now: () => Date.now(),
        hidden: browserFeedAwarePollEnvironment.hidden,
        onVisible: browserFeedAwarePollEnvironment.onVisible,
      }),
  );
  const asks = calls !== undefined;
  useEffect(() => (asks ? store.start() : undefined), [store, asks]);
  const view = useSyncExternalStore(store.subscribe, store.view, store.view);
  return { view, press: () => void store.press() };
}

/**
 * What stands beside the button, or in its place. Total: every phase has its words. `onStopPage`: the full page of a computer this app is
 * newer than. There "no newer version yet" means the program is not published yet, and the sentence says so, never "newest".
 */
export function updateNowWords(view: UpdateDoorView, onStopPage = false): string {
  switch (view.phase) {
    case 'looking':
    case 'closed':
      return 'Looking for a newer version…';
    case 'asking':
      // Only a computer of an older build asks for the passkey here.
      return view.slow
        ? `Does nothing ask you here? Then run ${UPDATE_DAEMON_COMMAND} in a terminal on the computer.`
        : 'Starting. If this device asks, confirm that it is you.';
    case 'open':
      return view.door?.behind === true
        ? `It keeps a copy of your data first. Ferretry stops for about a minute. ${RESTART_AND_FERRETS}`
        : view.door?.behind === false
          ? onStopPage
            ? 'The button shows here in a few minutes.'
            : 'This computer has the newest version. One that was just announced shows here within a few minutes.'
          : 'Could not see yet whether a newer version is there. This page looks again by itself.';
    case 'updating':
      return view.slow
        ? `This takes longer than usual. Look at the computer itself: fy daemon status says whether Ferretry runs there.`
        : view.down
          ? 'Putting the new version in. The computer answers again in about a minute.'
          : view.ours
            ? 'Downloading the new version. When it has only just come out, this can take a few minutes. You can close this page: the update goes on.'
            : // A page drawn anew finds the update at some step: words that are true at every one, so the line never goes back.
              'An update is running. The computer may not answer for about a minute. You can close this page: the update goes on.';
    case 'done':
      return 'Updated. A copy of your data from before is kept on the computer.';
    case 'failed':
      return `The update did not work. Wait a few minutes and press again, or run ${UPDATE_DAEMON_COMMAND} on the computer: it says what is wrong there.`;
  }
}

/** Whether what stands beside the button sends the person to the computer itself: the page then shows the command, ready to copy. */
export const sendsToTerminal = (view: UpdateDoorView): boolean =>
  view.note !== undefined || view.phase === 'failed' || (view.phase === 'asking' && view.slow);

/** The press itself, where there is something to press; the words stand wherever the caller has room for them. */
export function UpdateNowButton({ hold }: { readonly hold: UpdateDoorHold }) {
  const { view, press } = hold;
  const busy = view.phase === 'asking' || view.phase === 'updating';
  if (!busy && view.phase !== 'failed' && !(view.phase === 'open' && view.door?.behind === true)) return null;
  return (
    <Button variant="primary" disabled={busy} onClick={press}>
      {view.phase === 'asking'
        ? 'Starting…'
        : busy
          ? 'Updating…'
          : view.phase === 'failed'
            ? 'Try again'
            : 'Update now'}
    </Button>
  );
}

/** THE ONE PRESS: a machine on the preview takes the newest version. Drawn on the page of a machine that is behind and in Settings. */
export function UpdateNow({
  hold,
  onStopPage = false,
}: {
  readonly hold: UpdateDoorHold;
  readonly onStopPage?: boolean;
}) {
  const { view } = hold;
  const busy = view.phase === 'asking' || view.phase === 'updating';
  return (
    <div className="fy-updatenow" data-update-now={view.phase} aria-busy={busy}>
      <p className="fy-updatenow__words" role="status">
        {updateNowWords(view, onStopPage)}
      </p>
      <UpdateNowButton hold={hold} />
      {view.note === undefined ? null : (
        <p className="fy-updatenow__note" role="alert">
          {view.note}
        </p>
      )}
    </div>
  );
}
