/**
 * STOPPING A FERRET, for every place a person can do it (the Actions menu, a list row's menu, the Stop beside the state): ONE window, which asks
 * about the stop and, when the ferret has open agenda items, about them too (owner, 27 Dec 2026: a person who
 * stops a ferret is asked whether its agenda is closed as not needed). A ferret that died, or was stopped by another ferret, asks nobody anything: nothing of this runs then.
 *
 * THE WINDOW GOES AT THE PRESS. A stop takes some seconds (the CLI is asked to exit and gets a moment for it, then what it started is ended), and nobody
 * is to look at a turning button for that long: the page's own line says that the ferret is being stopped, its items leave this device's lists at once, and
 * the rest runs behind. The ferret is stopped FIRST and its items are closed after, so a running ferret is not told about each of them just before it
 * ends. When the stop or the closing is refused the line says so, and the lists are read again: what is open is the machine's word, never this page's memory.
 */

import { daemonOfClient, useAppHook } from '@ferretry/app';
import { pageLines } from '@ferretry/app/ui';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import {
  FERRETS_OPEN_ITEMS_HOOK,
  type FerretSummary,
  type FerretsOpenItems,
  isFerretsOpenItems,
} from '../../../contract/index.ts';
import type { FerretsClient } from '../../lib/client.ts';
import { Button, Dialog } from '../../ui.ts';
import { DetailedFailure, stopFerret } from './ferret-operations.ts';
import { answerLost, whatCameOfStop } from './lost-stop.ts';
import { failureSentence } from './use-action-menu.ts';

/** The window never waits longer than this for the number of items: a slow machine must not keep a person from stopping a ferret. */
const COUNT_WAIT_MS = 3_000;

/** How many items there are, `undefined` while that is not known. One that cannot be read, or not in time, counts as none. */
function useOpenItems(
  items: FerretsOpenItems | undefined,
  ferret: string,
  asking: boolean,
  waitMs: number,
): number | undefined {
  const [count, setCount] = useState<number | undefined>(undefined);
  useEffect(() => {
    if (!asking) return undefined;
    setCount(items === undefined ? 0 : undefined);
    if (items === undefined) return undefined;
    let live = true;
    const say = (found: number): void => {
      if (!live) return;
      live = false;
      setCount(found);
    };
    const timer = setTimeout(() => say(0), waitMs);
    items.count(ferret).then(say, () => say(0));
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [items, ferret, asking, waitMs]);
  return count;
}

const itemsWord = (count: number, open = ''): string => `${count} ${open}agenda item${count === 1 ? '' : 's'}`;

function StopWindow({
  name,
  count,
  onStop,
  onCancel,
}: {
  readonly name: string;
  readonly count: number | undefined;
  readonly onStop: (close: boolean) => void;
  readonly onCancel: () => void;
}) {
  const cancel = useRef<HTMLButtonElement | null>(null);
  // The harmless answer has the focus, so a stray Enter stops nothing.
  useEffect(() => cancel.current?.focus(), []);
  const some = count !== undefined && count > 0;
  const still = count === undefined;
  return (
    <Dialog
      footer={
        // Three buttons do not fit beside each other on a phone: the last goes under the others, over the whole width.
        <div className="flex w-full flex-wrap justify-end gap-2">
          <Button className="min-h-[44px]" data-stop-cancel="" onClick={onCancel} ref={cancel} type="button">
            Cancel
          </Button>
          <Button
            className="min-h-[44px]"
            data-stop-only=""
            disabled={still}
            onClick={() => onStop(false)}
            type="button"
            variant={some ? 'secondary' : 'destructive'}
          >
            {some ? 'Stop only' : 'Stop ferret'}
          </Button>
          {some ? (
            <Button
              className="min-h-[44px] shrink-0 grow sm:grow-0"
              data-stop-and-close=""
              onClick={() => onStop(true)}
              type="button"
              variant="destructive"
            >
              Stop and close them
            </Button>
          ) : null}
        </div>
      }
      onClose={onCancel}
      open
      title={`Stop ${name}?`}
      width="28rem"
    >
      {some ? (
        <p className="m-0 text-ui text-fg" data-stop-items="">
          {`${name} has ${itemsWord(count, 'open ')}. Close ${count === 1 ? 'it' : 'them'} as not needed too?`}
        </p>
      ) : (
        <p className="m-0 text-ui text-fg">The CLI exits; the transcript stays.</p>
      )}
    </Dialog>
  );
}

/** The ferrets this page is stopping now, wherever it was pressed: a second press asks nothing and stops nothing twice. */
const stopping = new Set<string>();

export interface StopFerret {
  /** Opens the window. */
  readonly ask: () => void;
  /** The window; the surface draws it once, anywhere in its tree. */
  readonly window: ReactNode;
}

export function useStopFerret(
  client: FerretsClient,
  ferret: Pick<FerretSummary, 'id'>,
  /** The ferret's display name, for the words. */
  name: string,
  reload: () => Promise<unknown>,
  countWaitMs: number = COUNT_WAIT_MS,
  /** How long between two looks at a ferret whose stop got no answer. */
  lookMs?: number,
): StopFerret {
  const daemon = daemonOfClient(client);
  const provided = useAppHook(daemon, FERRETS_OPEN_ITEMS_HOOK);
  const items = isFerretsOpenItems(provided) ? provided : undefined;
  const [asking, setAsking] = useState(false);
  const count = useOpenItems(items, ferret.id, asking, countWaitMs);
  // What came of it is the page's own line: the window, the menu and the page it was opened from may be gone by then.
  const about = { daemon, ferret: ferret.id, act: 'stop' };
  const key = JSON.stringify([daemon, ferret.id]);
  const sayStopping = (): void =>
    pageLines.say(about, { kind: 'answer', name, says: ' is being stopped.', stays: true });

  /** Stops it and closes its items. Says whether the items are closed. */
  const stopAndClose = async (close: boolean): Promise<boolean> => {
    try {
      await stopFerret(client, ferret.id);
    } catch (reason) {
      const came = await whatCameOfStop(client, ferret.id, reason, lookMs);
      if (came !== 'stopped') {
        pageLines.say(about, {
          kind: 'refused',
          name,
          says: ` ${came === 'refused' ? 'was not stopped' : 'may still be running'}: ${failureSentence(reason)}`,
          detail: reason instanceof DetailedFailure ? reason.detail : undefined,
        });
        return false;
      }
    }
    if (!close || items === undefined) {
      pageLines.say(about, { kind: 'answer', name, says: ' was stopped.' });
      return false;
    }
    try {
      const closed = await items.closeAll(ferret.id);
      pageLines.say(about, {
        kind: 'answer',
        name,
        says: ` was stopped, and ${itemsWord(closed)} ${closed === 1 ? 'was' : 'were'} closed as not needed.`,
      });
      return true;
    } catch (reason) {
      pageLines.say(about, {
        kind: 'refused',
        name,
        says: ` was stopped, but its agenda items ${answerLost(reason) ? 'may still be open' : 'are still open'}: ${failureSentence(reason)}`,
      });
      return false;
    }
  };

  const stop = async (close: boolean): Promise<void> => {
    setAsking(false);
    if (stopping.has(key)) return;
    stopping.add(key);
    sayStopping();
    const back = close ? items?.putAside?.(ferret.id) : undefined;
    let closed = false;
    try {
      closed = await stopAndClose(close);
    } finally {
      stopping.delete(key);
      back?.(closed);
    }
    await reload();
  };

  return {
    ask: () => {
      if (stopping.has(key)) sayStopping();
      else setAsking(true);
    },
    window: asking ? (
      <StopWindow
        count={count}
        name={name}
        onCancel={() => setAsking(false)}
        onStop={close => void stop(close).catch(() => undefined)}
      />
    ) : null,
  };
}
