import { ShellLine } from './views.tsx';

/** The one sentence a settings page says while its machine is away, whatever the page is (the shell says it, a plugin never does). */
export const settingsOfflineWords = (machine: string): string =>
  `${machine} is offline. Settings kept on it can’t be read or changed until it is back.`;

/**
 * THE ONE LINE ABOVE A MACHINE'S SETTINGS PAGE WHILE THE MACHINE IS AWAY. Drawn by the shell for every tab, so a page that
 * waits on the machine (or ends in an error of its own) is never a heading alone with no word why. It leaves by itself when
 * the machine is back; it holds nothing, so nothing typed is lost. "Look again now" asks every machine to read again now.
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
