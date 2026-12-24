import { useOptionalRouter } from '../router/router.tsx';
import { useBanner } from './banner-queue.ts';
import { useRuntimeVersion, useShell } from './context.tsx';
import { routeDaemon } from './nav-targets.ts';

export const crowdedWords =
  'Too many pages of this machine are open, so new messages do not arrive on this one. Close another page, or turn on the tunnel in this machine’s Connection settings.';

/**
 * Said when the relay has no place left for what this page needs (`session/places.ts`): a chat that stands still must say
 * why. It goes by itself as soon as a place is free. Over a tunnel or a direct connection there is no such limit.
 */
export function CrowdedBar() {
  const { runtime } = useShell();
  useRuntimeVersion(runtime);
  const route = useOptionalRouter()?.route;
  const daemon = route === undefined ? undefined : routeDaemon(route);
  const crowded = daemon !== undefined && runtime.crowded(daemon);
  const { turn } = useBanner(daemon, 'crowded', crowded);
  if (!crowded || !turn) return null;
  return (
    <div className="fy-shell-line" data-crowded-bar="" role="status">
      <p className="m-0 text-ui leading-base text-fg">{crowdedWords}</p>
    </div>
  );
}
