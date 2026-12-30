import { type ReactNode, useEffect, useId, useRef, useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { UPDATE_DAEMON_COMMAND } from '../client/sentences.ts';
import { daemonTitle } from '../daemons/daemon-list.ts';
import { useOptionalRouter } from '../router/router.tsx';
import { ActionButton } from '../ui/action-button.tsx';
import { browserClipboardWriter, CopyButton } from '../ui/copy-button.tsx';
import { Button } from '../ui/primitives.tsx';
import { useBanner } from './banner-queue.ts';
import { useRuntimeVersion, useShell } from './context.tsx';
import { routeDaemon } from './nav-targets.ts';
import { reloadForNewest } from './newer-app.ts';
import { useOverlayDaemon, useOverlayRoute } from './overlay-layers.tsx';
import { type RequestKind, useRegisterRequestKind } from './request-kinds.ts';
import { frontIsClosedToOldApp, useTakesNewApp } from './takes-new-app.ts';
import { useTellsOfUpdate } from './update-away.ts';
import {
  sendsToTerminal,
  UpdateNowButton,
  type UpdateDoorCalls,
  updateNowWords,
  useUpdateDoor,
} from './update-now.tsx';
import './behind-bar.css';

/** How long after each asking the page asks again which build the computer is, while its line says it was updated and the computer still looks older. */
const ASK_AGAIN_MS: readonly number[] = [2_000, 6_000, 15_000, 30_000];

interface RowProps {
  /** Few enough for two short rows beside the button on a phone: the line stands on every page. */
  readonly words: string;
  readonly act: ReactNode;
  /** What a press on the words shows. */
  readonly more: ReactNode;
  readonly isOpen: boolean;
  /** Something stands under the row though nobody opened it: what the press does now, or that nothing is known yet. */
  readonly tells?: boolean;
  readonly onOpen: () => void;
}

function Row({ words, act, more, isOpen, tells = false, onOpen }: RowProps) {
  const id = useId();
  return (
    <>
      <div className="fy-behind__row" role="status">
        <button aria-controls={id} aria-expanded={isOpen} className="fy-behind__words" onClick={onOpen} type="button">
          <span>{words}</span>
          <ChevronDown aria-hidden="true" className="fy-behind__more-sign" size={16} />
        </button>
        {act}
      </div>
      <div className="fy-behind__more" hidden={!isOpen && !tells} id={id}>
        {more}
      </div>
    </>
  );
}

/**
 * The computer is the older side: the press its update door answers across builds, or the command where there is no press. After the update the
 * closed parts open by themselves; the page is never loaded here, for it is a page in use (a call, a message half written).
 */
function ComputerBehind({
  calls,
  daemon,
  onUpdated,
  why,
}: {
  readonly calls: UpdateDoorCalls;
  readonly daemon: string;
  /** The computer was updated (by a press here, on another device, or in a terminal): this page asks it again which build it is. */
  readonly onUpdated: () => void;
  readonly why: ReactNode;
}) {
  const hold = useUpdateDoor(calls);
  const { view } = hold;
  const updated = view.phase === 'done';
  // This page was open while the computer changed: what it knew of the computer is old, and so is the line. Asking again makes it the newer side,
  // so the line becomes the one that says to reload. The page itself is never loaded here: it may be in use.
  const ask = useRef(onUpdated);
  ask.current = onUpdated;
  // One answer can be lost as the computer comes up again: asked a few times, with an end, and only while this line stands (once the page knows the
  // computer is newer the line is the other one and this one is gone with its timers).
  useEffect(() => {
    if (!updated) return undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let asked = 0;
    const again = (): void => {
      ask.current();
      asked += 1;
      const wait = ASK_AGAIN_MS[asked - 1];
      if (wait !== undefined) timer = setTimeout(again, wait);
    };
    again();
    return () => clearTimeout(timer);
  }, [updated]);
  useTellsOfUpdate(daemon, view.phase === 'updating' && !view.slow);
  const [opened, setOpened] = useState(false);
  const press = view.door?.can === 'press';
  const command = (!press && view.phase !== 'looking') || sendsToTerminal(view);
  // What the press does now has to be seen, whoever pressed it.
  const tells = press && (view.phase !== 'open' || view.door?.behind !== true || view.note !== undefined);
  const open = (): void => setOpened(now => !now);
  return (
    <Row
      act={
        press ? (
          <UpdateNowButton hold={hold} />
        ) : command ? (
          <Button onClick={open} variant="primary">
            How to update
          </Button>
        ) : null
      }
      isOpen={opened}
      more={
        <>
          {press ? (
            <p className="m-0" role="status">
              {updateNowWords(view)}
            </p>
          ) : null}
          {view.note === undefined ? null : (
            <p className="m-0" role="alert">
              {view.note}
            </p>
          )}
          {command ? (
            <div className="fy-behind__command">
              <span>On that computer, run</span>
              <code>{UPDATE_DAEMON_COMMAND}</code>
              <CopyButton label="Copy command" text={UPDATE_DAEMON_COMMAND} write={browserClipboardWriter()} />
            </div>
          ) : null}
          {/* The names of the closed parts are for who asks: they took a phone's height from the chat for as long as the press had something to tell. */}
          {opened ? why : null}
        </>
      }
      onOpen={open}
      tells={tells}
      words={
        updated
          ? 'Some parts are closed. This computer was updated.'
          : press
            ? 'Some parts are closed. Updating takes a minute.'
            : 'Some parts are closed until an update.'
      }
    />
  );
}

function AppBehind({ why }: { readonly why: ReactNode }) {
  const [isOpen, setOpen] = useState(false);
  return (
    <Row
      act={
        <ActionButton busyLabel="Getting it…" onAction={() => reloadForNewest()} variant="primary">
          Reload
        </ActionButton>
      }
      isOpen={isOpen}
      more={why}
      onOpen={() => setOpen(now => !now)}
      words="Some parts are closed until you reload."
    />
  );
}

/**
 * SOME PARTS OF THIS COMPUTER ARE CLOSED, because this app and the computer are different builds. The rest works, so without a line at the top
 * nobody would learn it who does not open one of those parts: a ferret could wait there for a yes that no window shows. One line on every page
 * of that computer (an item over a page is about ITS computer) says it, with the one press that ends it; which parts, and why, is behind its words.
 */
export function BehindBar() {
  const { runtime } = useShell();
  useRuntimeVersion(runtime);
  const route = useOptionalRouter()?.route;
  const over = useOverlayDaemon();
  const front = useOverlayRoute() ?? route;
  const daemon = over ?? (route === undefined ? undefined : routeDaemon(route));
  const connection = daemon === undefined ? undefined : runtime.connection(daemon);
  const client = connection?.kind === 'connected' ? connection.client : undefined;
  useTakesNewApp(client?.daemonVersion !== undefined && frontIsClosedToOldApp(runtime, daemon, front));
  // Until the computer has said its version nothing tells which side is older, and the wrong remedy would show for a moment. Settings ›
  // Updates has the same line in its own page.
  const said = client?.daemonVersion !== undefined && !(route?.kind === 'daemon-settings' && route.tab === 'updates');
  const closed = said && daemon !== undefined ? runtime.partsClosed(daemon) : [];
  const { turn } = useBanner(daemon, 'behind', closed.length > 0);
  if (closed.length === 0 || !turn || daemon === undefined || client === undefined) return null;
  const paired = runtime.daemons.get(daemon);
  const machine = paired === undefined ? 'this computer' : daemonTitle(paired);
  const isOlder = runtime.remedy(daemon) === 'update-daemon';
  const why = (
    <p className="m-0">
      {`${isOlder ? `${machine} is older than this app.` : `This app does not match ${machine}.`} Closed: ${closed.join(', ')}. A request may wait there unseen.`}
    </p>
  );
  return (
    <div className="fy-behind" data-behind-bar={isOlder ? 'update' : 'reload'}>
      {isOlder ? (
        <ComputerBehind
          calls={client.forPackage('updates')}
          daemon={daemon}
          key={daemon}
          onUpdated={() => void client.refreshBuild()}
          why={why}
        />
      ) : (
        <AppBehind key={daemon} why={why} />
      )}
    </div>
  );
}

/** The requests nobody can read: none is listed, and trying again cannot help. */
const CLOSED: RequestKind = { closed: true, list: async () => [] };

/**
 * Stands in the lists of requests for the parts that are closed, which register no kind of their own: without it every list would count the kinds
 * that are left, find them answered, and say that nothing waits.
 */
export function ClosedRequests({ daemon }: { readonly daemon: string }) {
  useRegisterRequestKind(daemon, 'closed-parts', CLOSED);
  return null;
}
