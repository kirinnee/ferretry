import { useOptionalRouter } from '../router/router.tsx';
import { Button } from '../ui/primitives.tsx';
import { useBanner } from './banner-queue.ts';
import { useRuntimeVersion, useShell } from './context.tsx';
import { daemonTitle } from '../daemons/daemon-list.ts';
import { routeDaemon } from './nav-targets.ts';
import { useOverlayDaemon } from './overlay-layers.tsx';
import { type RequestKind, useRegisterRequestKind } from './request-kinds.ts';
import { UpdatesBehind } from './updates-behind.tsx';

const reload = (): void => window.location.reload();

/**
 * SOME PARTS OF THIS COMPUTER ARE CLOSED, because this app and the computer are different builds. The rest works, so without a line at the top
 * nobody would learn it who does not open one of those parts: a ferret could wait there for a yes that no window shows. One line on every page
 * of that computer (an item over a page is about ITS computer) says it, with the one press that ends it.
 */
export function BehindBar() {
  const { runtime } = useShell();
  useRuntimeVersion(runtime);
  const route = useOptionalRouter()?.route;
  const over = useOverlayDaemon();
  const daemon = over ?? (route === undefined ? undefined : routeDaemon(route));
  const connection = daemon === undefined ? undefined : runtime.connection(daemon);
  const client = connection?.kind === 'connected' ? connection.client : undefined;
  // Until the computer has said its version nothing tells which side is older, and the wrong remedy would show for a moment. Settings ›
  // Updates has the same line in its own page.
  const said = client?.daemonVersion !== undefined && !(route?.kind === 'daemon-settings' && route.tab === 'updates');
  const closed = said && daemon !== undefined && runtime.partsClosed(daemon);
  const { turn } = useBanner(daemon, 'behind', closed);
  if (!closed || !turn || daemon === undefined || client === undefined) return null;
  const paired = runtime.daemons.get(daemon);
  const machine = paired === undefined ? 'This computer' : daemonTitle(paired);
  if (runtime.remedy(daemon) === 'update-daemon')
    return (
      <div data-behind-bar="update">
        <UpdatesBehind
          key={daemon}
          calls={client.forPackage('updates')}
          words={`${machine} is older than this app. Until it is updated some parts are closed, and a request that waits there may not show.`}
        />
      </div>
    );
  return (
    <div className="fy-shell-line fy-shell-line--warn" data-behind-bar="reload">
      <p className="m-0" role="status">
        {`This app does not match ${machine}. Until you reload some parts are closed, and a request that waits there may not show.`}
      </p>
      <Button variant="primary" onClick={reload}>
        Reload
      </Button>
    </div>
  );
}

/** A source of requests nobody can read. */
const CLOSED: RequestKind = { list: () => Promise.reject(new Error('a part of this computer is closed')) };

/**
 * Stands in the lists of requests for the parts that are closed, which register no kind of their own: without it every list would count the kinds
 * that are left, find them answered, and say that nothing waits. With it they say that something could not be read.
 */
export function ClosedRequests({ daemon }: { readonly daemon: string }) {
  useRegisterRequestKind(daemon, 'closed-parts', CLOSED);
  return null;
}
