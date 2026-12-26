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
  write = browserClipboardWriter,
}: {
  readonly calls: UpdateDoorCalls;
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
        This computer runs an older version than this app.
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

/**
 * SETTINGS › UPDATES ON A LOCKED BROWSER: the page itself waits for the unlock, but the update door is given while the computer is locked
 * (`unlockExempt`; the owner, 2026-12-26: "no passkey for an update"), so the one press is drawn UNDER the lock line, from the door alone.
 * Only when the door says it can press and a newer version is there (or a press is under way): up to date, a door that cannot press, and no
 * door add nothing at all, not even a command. Who may press is the computer's to decide, as ever. After "done" nothing reloads: the page
 * stays as it is until the person unlocks or reloads.
 */
export function UpdatesLocked({ calls }: { readonly calls: UpdateDoorCalls }) {
  const hold = useUpdateDoor(calls);
  const { view } = hold;
  const under = view.phase !== 'looking' && view.phase !== 'closed' && view.phase !== 'open';
  if (view.door?.can !== 'press' || !(view.door.behind === true || under)) return null;
  return (
    <div className="fy-shell-line fy-shell-line--warn" data-updates-locked="">
      <UpdateNow hold={hold} />
    </div>
  );
}
