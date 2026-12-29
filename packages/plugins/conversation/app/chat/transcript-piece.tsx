import { memo } from 'react';
import { type AgentRunMark, screenIdOf, type TranscriptItem } from './transcript-entries.ts';
import { ChatRequestsAfter } from './chat-requests-view.tsx';
import { TranscriptRow } from './transcript-row.tsx';
import type { SendCancel, SendRetry, SendSubmit } from './ledger-message.tsx';
import type { SendDismiss, SendExpand } from './settled-send-note.tsx';
import { ConversationGap, RecordRest } from './conversation-rest.tsx';
import { RowSlot } from './row-slots.tsx';
import { RowSettingCard } from '../setting-cards/row-setting-card.tsx';
import { CONVERSATION_ROW_SLOT } from '../../contract/index.ts';

interface PieceProps {
  readonly item: TranscriptItem;
  readonly run: AgentRunMark | undefined;
  readonly isLast: boolean;
  readonly lastAssistant: boolean;
  readonly live: boolean | undefined;
  readonly agentName: string | undefined;
  readonly onCancel: SendCancel | undefined;
  readonly onDismiss: SendDismiss | undefined;
  readonly onExpand: SendExpand | undefined;
  readonly onRetry: SendRetry | undefined;
  readonly onSubmit: SendSubmit | undefined;
}

/** A settled projected piece keeps every mounted card, frame and selection while later pieces grow. */
export const TranscriptPiece = memo(
  function TranscriptPiece(props: PieceProps) {
    const { item, agentName } = props;
    const entry =
      item.entry.kind === 'assistant' && agentName !== undefined && agentName !== ''
        ? { ...item.entry, label: agentName }
        : item.entry;
    return (
      <>
        <TranscriptRow
          answered={item.answered === true}
          entry={entry}
          previous={item.previous}
          run={props.run}
          isLast={props.isLast}
          lastAssistant={props.lastAssistant}
          live={props.live}
          onCancel={props.onCancel}
          onDismiss={props.onDismiss}
          onExpand={props.onExpand}
          onRetry={props.onRetry}
          onSubmit={props.onSubmit}
        />
        <RowSettingCard entry={item.entry} />
        <RowSlot entry={item.entry} slot={CONVERSATION_ROW_SLOT} />
        {item.entry.rest === undefined || item.entry.event !== undefined ? null : <RecordRest id={item.entry.rest} />}
        {item.entry.kind === 'notice' ? <ConversationGap id={item.entry.id} /> : null}
        <ChatRequestsAfter id={screenIdOf(item.entry)} />
      </>
    );
  },
  (a, b) =>
    a.item.entry === b.item.entry &&
    a.item.previous === b.item.previous &&
    a.item.answered === b.item.answered &&
    a.run?.role === b.run?.role &&
    a.run?.end === b.run?.end &&
    a.run?.open === b.run?.open &&
    a.isLast === b.isLast &&
    a.lastAssistant === b.lastAssistant &&
    a.live === b.live &&
    a.agentName === b.agentName &&
    a.onCancel === b.onCancel &&
    a.onDismiss === b.onDismiss &&
    a.onExpand === b.onExpand &&
    a.onRetry === b.onRetry &&
    a.onSubmit === b.onSubmit,
);
