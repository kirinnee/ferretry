import { useEffect, useState, useSyncExternalStore } from 'react';
import { daemonTitle } from '../daemons/daemon-list.ts';
import { LOADING_DELAY_MS } from '../ui/loading-gate.ts';
import { useOptionalShell } from './context.tsx';
import { ShellLine } from './views.tsx';

/** The one sentence a settings page says while its machine is away, whatever the page is (the shell says it, a plugin never words it again). */
export const settingsOfflineWords = (machine: string): string =>
  `${machine} is offline. Settings kept on it can’t be read or changed until it is back.`;

/**
 * THE ONE LINE OVER A SETTINGS PAGE WHILE ITS MACHINE IS AWAY, so a page that waits on the machine (or ends in an error of its
 * own) is never a heading alone with no word why. It leaves by itself when the machine is back; it holds nothing, so nothing
 * typed is lost. "Look again now" asks every machine to read again now.
 */
export function SettingsOfflineLine({
  machine,
  onLookAgain,
}: {
  readonly machine: string;
  readonly onLookAgain: () => void;
}) {
  return (
    <div className="fy-settings-offline" data-settings-offline="">
      <ShellLine tone="warn">{settingsOfflineWords(machine)}</ShellLine>
      <button type="button" className="kt-btn" data-settings-look-again="" onClick={onLookAgain}>
        Look again now
      </button>
    </div>
  );
}

/**
 * `flag`, but only once it has stood for `ms` (the one short wait the app's loaders use): a machine that is still being connected to is
 * "offline" for a moment, and a healthy machine must never flash the offline line in it. Goes `false` at once.
 */
export function useHeldTrue(flag: boolean, ms: number = LOADING_DELAY_MS): boolean {
  const [held, setHeld] = useState(false);
  useEffect(() => {
    if (!flag) {
      setHeld(false);
      return;
    }
    const timer = setTimeout(() => setHeld(true), ms);
    return () => clearTimeout(timer);
  }, [flag, ms]);
  return flag && held;
}

const noSubscription = (): (() => void) => () => undefined;
const noVersion = (): number => 0;

/**
 * Whether a machine counts as online, for a page that reads it. A page waits under no loader while this is `false` (the line over it
 * says why, and it reads again by itself when this turns `true`); it is `true` with no shell and for a machine the shell does not know,
 * where nothing says the machine is away.
 */
export function useMachineOnline(daemon: string): boolean {
  const shell = useOptionalShell();
  const runtime = shell?.runtime;
  useSyncExternalStore(
    runtime?.subscribe ?? noSubscription,
    runtime?.version ?? noVersion,
    runtime?.version ?? noVersion,
  );
  if (runtime === undefined || runtime.daemons.get(daemon) === undefined) return true;
  return runtime.online(daemon);
}

/**
 * For a page the shell does NOT cover: an "Only this browser" page that still reads the machine (the shell draws its line over
 * machine pages only). The same words and the same way out, drawn by the page itself; nothing while the machine is online or
 * when there is no shell.
 */
export function MachineOfflineLine({ daemon }: { readonly daemon: string }) {
  const online = useMachineOnline(daemon);
  const away = useHeldTrue(!online);
  const shell = useOptionalShell();
  const paired = shell?.runtime.daemons.get(daemon);
  if (!away || shell === null || paired === undefined) return null;
  return <SettingsOfflineLine machine={daemonTitle(paired)} onLookAgain={() => shell.runtime.retryReads()} />;
}
