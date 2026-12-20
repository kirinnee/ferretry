/**
 * SETTINGS › THIS DEVICE › CLOSING TABS: the one switch for "ask before closing a tab a ferret or a job is using".
 * On by default. Off, every close goes straight through. Kept in this browser (`ask-before-closing`), never on a machine.
 */
import { SettingRow, SettingSwitch } from '../compose/setting-row.tsx';
import { useAskBeforeClosing, writeAskBeforeClosing } from '../ui/ask-before-closing.ts';

export function AskBeforeClosingSetting() {
  const ask = useAskBeforeClosing() === 'on';
  return (
    <SettingRow
      settingId="ask-before-closing"
      name="Ask before closing"
      hint={
        ask ? 'Asks first when a ferret or a job is using the tab' : 'Closes at once, even when something is using it'
      }
      explanation="Closing a tab nobody is using never asks. When a ferret or a job is using it, closing stops what it is doing, so Ferretry asks once: Keep it or Close. Turn this off to close without asking."
      control={labelId => (
        <SettingSwitch checked={ask} labelledBy={labelId} onChange={on => writeAskBeforeClosing(on ? 'on' : 'off')} />
      )}
    />
  );
}
