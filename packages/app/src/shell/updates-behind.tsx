import { useEffect } from 'react';
import { UPDATE_DAEMON_COMMAND } from '../client/sentences.ts';
import { browserClipboardWriter, type ClipboardWriter, CopyButton } from '../ui/copy-button.tsx';
import { sendsToTerminal, UpdateNow, type UpdateDoorCalls, useUpdateDoor } from './update-now.tsx';
import './update-now.css';

/** A fresh document: after this computer was updated from here. */
const reload = (): void => window.location.reload();

/**
 * SETTINGS › UPDATES ON A COMPUTER THAT IS OLDER THAN THIS APP, when only the contract of the plugin "Updates" differs: the plugin's own
 * page cannot be drawn then, and a line alone left no way to update. This draws the one press the computer's update door answers across
 * builds (`FROZEN_ROUTES`), and the command where there is no press. A component of its own, because the door's hook cannot be called
 * conditionally from `PluginView`.
 */
export function UpdatesBehind({
  calls,
  words = 'This computer runs an older version than this app.',
  write = browserClipboardWriter(),
}: {
  readonly calls: UpdateDoorCalls;
  /** What is said above the button. */
  readonly words?: string;
  /** The clipboard the command's copy button writes to (injected in tests, like every other copy button). */
  readonly write?: ClipboardWriter;
}) {
  const hold = useUpdateDoor(calls);
  const { view } = hold;
  const updated = view.phase === 'done';
  useEffect(() => {
    if (updated) reload();
  }, [updated]);
  const press = view.door?.can === 'press';
  // No press: a computer with no door at all (a 404: an older build), or one that is updated by hand. A press that sends the person to
  // the computer (it failed, or asked in vain) shows the command too.
  const command = (!press && view.phase !== 'looking') || sendsToTerminal(view);
  return (
    <div className="fy-shell-line fy-shell-line--warn" data-updates-behind="">
      <p className="m-0" role="status">
        {words}
      </p>
      {press ? <UpdateNow hold={hold} /> : null}
      {command ? (
        <div className="fy-updatesbehind__command" data-updates-behind-command="">
          <code>{UPDATE_DAEMON_COMMAND}</code>
          <CopyButton label="Copy command" text={UPDATE_DAEMON_COMMAND} write={write} />
        </div>
      ) : null}
    </div>
  );
}
