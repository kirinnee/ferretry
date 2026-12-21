/**
 * A FERRET'S LAST REPORT in a sheet: opened by a long press (or a right-click) on its row. The line is the daemon's cut to a
 * hundred characters; "Open chat" has the rest, and "Reply" (only when it is waiting on you) opens the same chat to answer.
 */
import type { PackRow, PackSelfRow } from '../../../contract/index.ts';
import { toneOf } from '../../lib/pack-model.ts';
import { BottomSheet, Button, relativeTime } from '../../ui.ts';
import { ModelName, StateDot, StateWord } from './pack-parts.tsx';

export function ReportSheet({
  member,
  nowMs,
  onOpenChat,
  onClose,
}: {
  readonly member: PackRow | PackSelfRow | undefined;
  readonly nowMs: number;
  readonly onOpenChat: (id: string) => void;
  readonly onClose: () => void;
}) {
  return (
    <BottomSheet
      ariaLabel="Last report"
      closeLabel="Close last report"
      id="pack-last-report"
      onClose={onClose}
      open={member !== undefined}
    >
      {member === undefined ? null : (
        <div className="fy-pk-sheet" data-pack-sheet={member.id}>
          <div className="fy-pk-sheet-h">
            <StateDot member={member} />
            <b title={member.name}>{member.name}</b>
            <ModelName model={member.model} />
            <StateWord member={member} />
          </div>
          {member.last === undefined ? (
            <p className="fy-pk-empty">{member.name} has not reported yet. Open its chat to see what it is doing.</p>
          ) : (
            <>
              <p className="fy-pk-sheet-when">Last report · {relativeTime(member.last.at, nowMs)}</p>
              <p className="fy-pk-sheet-text">{member.last.text}</p>
              <p className="fy-pk-note">This is the first 100 characters. Open its chat for the rest.</p>
            </>
          )}
          <div className="fy-pk-sheet-actions">
            <Button onClick={() => onOpenChat(member.id)} variant="primary">
              Open chat
            </Button>
            {toneOf(member) === 'needs' ? (
              <Button onClick={() => onOpenChat(member.id)} variant="secondary">
                Reply
              </Button>
            ) : null}
          </div>
        </div>
      )}
    </BottomSheet>
  );
}
