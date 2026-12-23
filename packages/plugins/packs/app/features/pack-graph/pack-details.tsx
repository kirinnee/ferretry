/**
 * A FERRET'S DETAILS, shown when its card is pressed: the last words in full, turns, tokens, context, cost, a Reply when it
 * waits on you, and Open chat. On a wide page it stands in the right column above "Last reported"; on a phone it is a sheet
 * from below. Both are the same body, so they cannot say different things.
 */
import type { PackRow, PackSelfRow } from '../../../contract/index.ts';
import { factsOf } from '../../lib/card-facts.ts';
import { shortModel, toneOf } from '../../lib/pack-model.ts';
import { BottomSheet, Button, relativeTime, useBackDismiss } from '../../ui.ts';
import { PrChip, TaskRef } from '../pack-tree/pack-parts.tsx';
import { StateLabel } from './helper-card.tsx';

type Member = PackRow | PackSelfRow;

export function DetailsBody({
  member,
  nowMs,
  onOpenChat,
}: {
  readonly member: Member;
  readonly nowMs: number;
  readonly onOpenChat: (id: string) => void;
}) {
  const { facts, why } = factsOf(member);
  return (
    <div className="fy-pd" data-pack-details={member.id}>
      <div className="fy-pd-head">
        <b className="fy-pd-name">{member.name}</b>
        <span className="fy-pd-model" title={member.model}>
          {shortModel(member.model)}
        </span>
        <StateLabel member={member} />
      </div>
      {member.last === undefined ? (
        <p className="fy-pd-said">{member.name} has not reported yet. Open its chat to see what it is doing.</p>
      ) : (
        <>
          <p className="fy-pd-when">Last words · {relativeTime(member.last.at, nowMs)}</p>
          <p className="fy-pd-said">{member.last.text}</p>
        </>
      )}
      <dl className="fy-pd-facts" title={why}>
        {facts.map(fact => (
          <div key={fact.label}>
            <dt>{fact.label}</dt>
            <dd data-missing={fact.missing ? '' : undefined}>{fact.value}</dd>
          </div>
        ))}
      </dl>
      {member.task === undefined && member.pr === undefined ? null : (
        <span className="fy-pd-refs">
          <TaskRef member={member} />
          <PrChip member={member} />
        </span>
      )}
      <div className="fy-pd-actions">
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
  );
}

/** The phone's version: the same body in a sheet from below. */
export function DetailsSheet({
  member,
  nowMs,
  onClose,
  onOpenChat,
}: {
  readonly member: Member | undefined;
  readonly nowMs: number;
  readonly onClose: () => void;
  readonly onOpenChat: (id: string) => void;
}) {
  // The phone’s back gesture closes the sheet instead of leaving the page.
  useBackDismiss(member !== undefined, onClose);
  return (
    <BottomSheet
      ariaLabel="Details"
      closeLabel="Close details"
      id="pack-details"
      onClose={onClose}
      open={member !== undefined}
    >
      {member === undefined ? null : (
        <div data-pack-sheet={member.id}>
          <DetailsBody
            member={member}
            nowMs={nowMs}
            onOpenChat={id => {
              // Open the chat FIRST, then close: the sheet’s back-gesture clean-up then finds another history entry on top and
              // walks back over nothing (closing first would pop the entry the chat is about to be pushed on).
              onOpenChat(id);
              onClose();
            }}
          />
        </div>
      )}
    </BottomSheet>
  );
}
