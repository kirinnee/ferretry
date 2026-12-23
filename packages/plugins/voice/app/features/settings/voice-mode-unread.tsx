/**
 * Settings › Voice › Voice mode BEFORE the machine has said anything: the rows that need no machine stand there at once (the Talk
 * pointer, Pause before sending, the slot rows); what needs the machine waits behind the one loader while the machine counts as
 * online, and a wait that fails or runs out ends in a sentence with "Try again". While the machine is KNOWN to be away there is no
 * loader and no run-out: the line the page draws above says why, and the page reads again by itself when the machine is back.
 */
import { Loading } from '@ferretry/app/ui';
import { SlotOutlet, voiceModeSettingsRows } from '../../lib/voice-mode/slots.tsx';
import { SettingGroup } from '../../shell-voice.ts';
import { PauseRow } from './pause-row.tsx';

/** How long the machine has to answer the first read before the page stops waiting and says so. */
export const VOICE_READ_WAIT_MS = 8_000;
export const NO_ANSWER_WORDS = 'The machine did not answer, so its speech engine cannot be read now.';

/** The one pointer to where voice mode starts: the Talk button under any chat's message box. */
export function TalkPointer() {
  return (
    <li className="fy-vs-body">
      <p className="fy-vs-note text-fg" data-voice-talk-pointer="">
        Start voice mode with the Talk button under any chat's message box.
      </p>
    </li>
  );
}

export function VoiceModeUnread({
  error,
  online,
  onRetry,
}: {
  readonly error: string | null;
  readonly online: boolean;
  readonly onRetry: () => void;
}) {
  return (
    <SettingGroup label="Voice mode">
      <TalkPointer />
      <li className="fy-vs-body">
        {error === null ? (
          online ? (
            <Loading kind="panel" label="Reading the speech engine…" />
          ) : null
        ) : (
          <>
            <p role="alert" className="fy-vs-note" data-tone="warn">
              {error}
            </p>
            <button type="button" className="kt-btn" data-voice-engine-retry="" onClick={onRetry}>
              Try again
            </button>
          </>
        )}
      </li>
      <PauseRow />
      <SlotOutlet props={{}} registry={voiceModeSettingsRows} />
    </SettingGroup>
  );
}
