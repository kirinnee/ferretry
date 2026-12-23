import { daemonTitle } from '../daemons/daemon-list.ts';
import { useOptionalShell, useRuntimeVersion } from './context.tsx';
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
 * For a page the shell does NOT cover: an "Only this browser" page that still reads the machine (the shell draws its line over
 * machine pages only). The same words and the same way out, drawn by the page itself; nothing while the machine is online or
 * when there is no shell.
 */
export function MachineOfflineLine({ daemon }: { readonly daemon: string }) {
  const shell = useOptionalShell();
  // A hook may not be skipped: the runtime is only read once there is a shell (a plugin's own suite draws none).
  if (shell === null) return null;
  return <WithRuntime daemon={daemon} runtime={shell.runtime} />;
}

function WithRuntime({
  daemon,
  runtime,
}: {
  readonly daemon: string;
  readonly runtime: NonNullable<ReturnType<typeof useOptionalShell>>['runtime'];
}) {
  useRuntimeVersion(runtime);
  const paired = runtime.daemons.get(daemon);
  if (paired === undefined || runtime.online(daemon)) return null;
  return <SettingsOfflineLine machine={daemonTitle(paired)} onLookAgain={() => runtime.retryReads()} />;
}
