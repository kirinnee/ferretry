import {
  type HandoffPointer,
  parseAutomaticMessage,
  parseCombinedDelivery,
  parseFerretryNotice,
  parsePeerEnvelope,
} from '@ferretry/core-mailbox/contract';
import { type ReactNode, useState } from 'react';
import { isBoardNudge } from '../transcript/board-nudge.ts';
import { ferretryFeatureOf } from '../composer/ferretry-sender.ts';
import { decidedLine, heldBack } from './decided-line.ts';
import { parseInstructionsUpdate } from '../transcript/instructions-update.ts';
import { handedOverDraft, isFerretryNoticeSend, isOwnSend, ledgerPlacementCopy } from './ledger-placement.ts';
import { clockOfInstant, useShownWords } from '@ferretry/app';
import { type OwnerReplyPart, readOwnerReply } from '@ferretry/core-asks/contract/v2';
import { OwnText } from '../hypermedia/own-text.tsx';
import { stripFraming } from './message-framing.ts';
import type { LedgerSendRecord } from './send-ledger.ts';
import type { SendReceipt } from './send-receipt-model.ts';
import { type AgentRunMark, screenIdOf, type TranscriptEntry } from './transcript-entries.ts';
import { automaticOf } from './automatic-source.ts';
import {
  AutomaticMessageRow,
  BoardNudgeRow,
  FerretryMessageRow,
  HandoffNoticeRow,
  InstructionsUpdateRow,
  PeerMessageRow,
  SystemNoticeRow,
} from '../transcript/agent-message-rows.tsx';
import { CommandRow } from '@ferretry/app';
import {
  HandoffBody,
  type HandoffReading,
  HandoffVia,
  HandoffViaDetail,
  HandoffPart,
  HandoffView,
  OwnMessageBody,
  useHandoffReading,
  useOwnWords,
} from './handoff-message.tsx';
import { HypermediaProse } from '../hypermedia/hypermedia-prose.tsx';
import { HarnessEventRow } from '../transcript/harness-event-row.tsx';
import {
  type LedgerActions,
  LedgerActionsHost,
  LedgerMessage,
  OutboxFiles,
  type SendCancel,
  type SendRetry,
  type SendSubmit,
} from './ledger-message.tsx';
import { RowBodySlot, RowSlot } from './row-slots.tsx';
import { MessageMenu } from '../fork/message-menu.tsx';
import { CONVERSATION_ROW_ACTIONS_SLOT } from '../../contract/index.ts';
import { MessageFooter } from './send-receipt.tsx';
import { SentMessageRow } from './sent-message.tsx';
import { type SendDismiss, type SendExpand, SettledSendNote } from './settled-send-note.tsx';
import { ToolGroup } from './tool-group.tsx';
import { messageImageAlt, TranscriptImages } from './transcript-images.tsx';

export interface TranscriptRowProps {
  readonly entry: TranscriptEntry;
  /** The preceding visible entry controls the transcript's asymmetric rhythm. */
  readonly previous?: TranscriptEntry;
  /** The session is actively working — only a live session can have a tool
   *  still running. */
  readonly live?: boolean;
  /** This row is the final block in the transcript. */
  readonly isLast?: boolean;
  /**
   * This row is the last ASSISTANT item, the one a live session is still streaming into. A message the owner queued
   * meanwhile sits after it, so "the last row" is the wrong question; absent, it is `isLast`.
   */
  readonly lastAssistant?: boolean;
  /** Offered on a ledger row, and only when a retry is possible at all. */
  readonly onRetry?: SendRetry;
  /** Offered on a ledger row for a message that was not proven delivered. */
  readonly onCancel?: SendCancel;
  /** Offered on a ledger row, and only a message typed in the composer uses it. */
  readonly onSubmit?: SendSubmit;
  /** Offered on a send that is not delivered: put it away on this device. */
  readonly onDismiss?: SendDismiss;
  /** Opens or folds a settled send's one-line note. */
  readonly onExpand?: SendExpand;
  /** An assistant row follows this one, so a delivered send on it reads as `read`. */
  /** Where an assistant text sits in its run of agent output; only the first names the agent. */
  readonly run?: AgentRunMark | undefined;
  readonly answered?: boolean;
}

/**
 * A deliberately asymmetric transcript reading: assistant messages use the
 * shared rich renderer while human prose stays literal, and tool calls and
 * daemon notices recede into compact chrome. A `tool` row that carries calls
 * renders as the collapsed tool group, and a `command` row as the one-line slash
 * command; attachments remain owned by a later port.
 */
export function TranscriptRow({
  entry,
  previous,
  live = false,
  isLast = false,
  lastAssistant = isLast,
  onRetry,
  onCancel,
  onSubmit,
  onDismiss,
  onExpand,
  answered = false,
  run,
}: TranscriptRowProps) {
  const rhythm = transcriptRhythm(entry, previous);
  if (entry.sent !== undefined)
    return <SentMessageRow entry={entry} isLast={isLast} live={live} rhythm={rhythm} sent={entry.sent} />;
  if (entry.kind === 'ledger' && entry.ledger !== undefined && entry.settled === 'slim')
    return (
      <div className="fy-message fy-message-ledger" data-transcript-kind="ledger" data-settled="slim" {...rhythm}>
        <SettledSendNote onDismiss={onDismiss} onExpand={onExpand} record={entry.ledger} />
      </div>
    );
  const own = ownSendOf(entry);
  if (own !== undefined)
    return (
      <OwnSendRow
        answered={answered}
        entry={entry}
        onCancel={onCancel}
        onCollapse={entry.settled === 'expanded' ? onExpand : undefined}
        onDismiss={onDismiss}
        onRetry={onRetry}
        onSubmit={onSubmit}
        record={own}
        rhythm={rhythm}
      />
    );
  // Ferretry's own sentences have rows of their own below: only a script's is drawn as its message.
  const behind = entry.handoff === undefined ? automaticOf(entry) : undefined;
  const source = behind?.kind === 'ferretry' ? undefined : behind;
  if (source !== undefined && entry.kind === 'ledger' && entry.ledger !== undefined)
    return (
      <LedgerActionsHost
        onCancel={onCancel}
        onCollapse={entry.settled === 'expanded' ? onExpand : undefined}
        onDismiss={onDismiss}
        onRetry={onRetry}
        onSubmit={onSubmit}
        record={entry.ledger}
      >
        {actions => <AutomaticMessageRow actions={actions} entry={entry} rhythm={rhythm} source={source} />}
      </LedgerActionsHost>
    );
  if (source !== undefined && entry.kind === 'user')
    return <AutomaticMessageRow entry={entry} rhythm={rhythm} source={source} />;
  if (entry.kind === 'ledger' && entry.ledger !== undefined) {
    if (isBoardNudge(entry.ledger))
      return <BoardMessageRow entry={entry} onItsWay rhythm={rhythm} text={entry.ledger.message} />;
    const noted = parseInstructionsUpdate(entry.ledger.message, entry.ledger.queue?.by);
    if (noted !== null) return <InstructionsUpdateRow entry={entry} rhythm={rhythm} update={noted} />;
    const sentBy = ferretryRowFeature(entry.ledger);
    if (sentBy !== undefined)
      return <FerretryMessageRow entry={entry} feature={sentBy} rhythm={rhythm} text={entry.ledger.message} />;
    return (
      <div className="fy-message fy-message-ledger" data-transcript-kind="ledger" {...rhythm}>
        {isFerretryNoticeSend(entry.ledger) ? <span className="fy-system-label">Ferretry</span> : null}
        <LedgerMessage
          onCancel={onCancel}
          onCollapse={entry.settled === 'expanded' ? onExpand : undefined}
          onDismiss={onDismiss}
          onRetry={onRetry}
          onSubmit={onSubmit}
          placement={entry.placement}
          record={entry.ledger}
        />
      </div>
    );
  }
  if (entry.kind === 'tool' && entry.tools !== undefined && entry.tools.length > 0) {
    return (
      <div className="fy-message fy-message-tool fy-message-tools" data-transcript-kind="tool" {...rhythm}>
        <ToolGroup calls={entry.tools} isLast={isLast} live={live} />
      </div>
    );
  }
  if (entry.kind === 'command' && entry.command !== undefined) {
    return (
      <div className="fy-message fy-message-command" data-transcript-kind="command" {...rhythm}>
        <CommandRow command={entry.command} />
      </div>
    );
  }
  if (entry.kind === 'user' && entry.peer !== undefined)
    return <PeerMessageRow entry={entry} peer={entry.peer} rhythm={rhythm} />;
  if (entry.kind === 'user' && entry.handoff !== undefined)
    return <HandoffRow answered={answered} entry={entry} handoff={entry.handoff} rhythm={rhythm} />;
  if (entry.kind === 'system' && entry.event !== undefined)
    return <HarnessEventRow event={entry.event} rhythm={rhythm} rest={entry.rest} />;
  if (entry.kind === 'system') return <SystemNoticeRow entry={entry} folds={entry.notice === true} rhythm={rhythm} />;
  if (entry.kind === 'user' && entry.send !== undefined && isBoardNudge(entry.send))
    return <BoardMessageRow entry={entry} rhythm={rhythm} text={entry.text} />;
  const instructions = entry.kind === 'user' ? parseInstructionsUpdate(entry.text, entry.send?.queue?.by) : null;
  if (instructions !== null) return <InstructionsUpdateRow entry={entry} rhythm={rhythm} update={instructions} />;
  const ferretryFeature =
    entry.kind === 'user'
      ? (ferretryRowFeature(entry.send) ?? (behind?.kind === 'ferretry' ? (behind.part ?? 'Notice') : undefined))
      : undefined;
  if (ferretryFeature !== undefined)
    return <FerretryMessageRow entry={entry} feature={ferretryFeature} rhythm={rhythm} text={entry.text} />;
  if (entry.kind === 'user' && entry.send !== undefined && isFerretryNoticeSend(entry.send))
    return (
      <SystemNoticeRow
        entry={{ ...entry, text: parseFerretryNotice(entry.text) ?? entry.text }}
        folds
        rhythm={rhythm}
      />
    );
  if (entry.kind === 'user') return <OwnMessageRow answered={answered} entry={entry} rhythm={rhythm} />;
  return <TranscriptTextRow arriving={live && lastAssistant} entry={entry} rhythm={rhythm} run={run} />;
}

/**
 * The Board's own message to a ferret: today's grey line, OFFERED FIRST to the panels of `conversation.row-body` with `by: 'board'` (the
 * send's own record says who wrote it, never the words). A panel that reads it in full (Agenda: the owner's "Commit it" press) draws the whole
 * row through `frame`, on the owner's side like their own words; every other Board line, and every chat without such a panel, is the grey line
 * exactly as before, with no bubble round it. The row's spacing stays the line's own (`densityOf`): it is decided before any panel is asked.
 */
function BoardMessageRow({
  entry,
  rhythm,
  text,
  onItsWay = false,
}: {
  readonly entry: TranscriptEntry;
  readonly rhythm: Record<string, string | undefined>;
  readonly text: string;
  readonly onItsWay?: boolean;
}) {
  const frame = (body: ReactNode) => (
    <article className="fy-message fy-message-user" data-board-press="" data-transcript-kind="user" {...rhythm}>
      <span className="sr-only">You pressed:</span>
      <EntryBody entry={entry} prose={body} speaker="user" />
      <MessageFooter clock={clockOfInstant(entry.at, { now: Date.now() })} side="own" />
    </article>
  );
  return (
    <RowBodySlot
      by="board"
      fallback={<BoardNudgeRow entry={entry} rhythm={rhythm} text={text} />}
      frame={frame}
      id={entry.id}
      onItsWay={onItsWay}
      text={text}
    />
  );
}

/**
 * The reader's own send this row is: the send it travels as (a `ledger` row), or the send a transcript
 * row wears. A teammate's or Ferretry's send keeps its own row shapes.
 */
const ownSendOf = (entry: TranscriptEntry): LedgerSendRecord | undefined => {
  if (entry.kind === 'ledger') return entry.ledger !== undefined && isOwnSend(entry.ledger) ? entry.ledger : undefined;
  if (entry.kind !== 'user' || entry.peer !== undefined || entry.send === undefined) return undefined;
  return isOwnSend(entry.send) ? entry.send : undefined;
};

/** A send on its way has no document to read yet: it is drawn from its own copy until it lands. */
const ON_ITS_WAY: HandoffReading = { state: 'reading' };

/**
 * THE READER'S OWN MESSAGE WHILE THE LEDGER KNOWS IT AS A SEND — on its way, after the conversation, or
 * on the transcript row it became. One component for both, drawn under one key (`sendRowId`), so when
 * the message lands the bubble stays the same element where it is: the words do not change, the time
 * does not change, and only the mark moves on. The controls a travelling send offers fold away, because
 * it is in the conversation now.
 *
 * A message handed over through a FILE reads the same the whole way: the send's own copy of the
 * document while it travels and while the document is read, then the document itself.
 */
function OwnSendRow({
  entry,
  record,
  rhythm,
  answered,
  onRetry,
  onCancel,
  onSubmit,
  onDismiss,
  onCollapse,
}: {
  readonly entry: TranscriptEntry;
  readonly record: LedgerSendRecord;
  readonly rhythm: Record<string, string | undefined>;
  readonly answered: boolean;
  readonly onRetry?: SendRetry | undefined;
  readonly onCancel?: SendCancel | undefined;
  readonly onSubmit?: SendSubmit | undefined;
  readonly onDismiss?: SendDismiss | undefined;
  readonly onCollapse?: SendExpand | undefined;
}) {
  // What the owner decided is said in their own words here; the sentence the ferret got is not theirs, whichever way it travelled.
  const decided = decidedLine(record);
  const pointer = entry.kind === 'user' && decided === undefined ? entry.handoff : undefined;
  const { reading, source } = useHandoffReading(pointer?.name);
  const draft = decided === undefined ? handedOverDraft(record, pointer) : undefined;
  const held = decided === undefined ? undefined : heldBack(record);
  const travelling = entry.kind === 'ledger';
  const boundary = travelling ? ledgerPlacementCopy(entry.placement ?? 'chronological') : undefined;
  const viaFile = pointer !== undefined || draft !== undefined;
  return (
    <LedgerActionsHost
      enabled={travelling}
      onCancel={onCancel}
      onCollapse={onCollapse}
      onDismiss={onDismiss}
      onRetry={onRetry}
      onSubmit={onSubmit}
      record={record}
    >
      {actions => (
        <OwnMessageRow
          actions={actions}
          answered={answered}
          decided={decided}
          entry={entry}
          record={record}
          rhythm={rhythm}
          sendRow={travelling ? 'travelling' : 'landed'}
          viaTurnFile={viaFile && (pointer === undefined || reading.state !== 'gone')}
        >
          {pointer === undefined && !travelling && draft !== undefined && source !== null ? (
            <HandoffPart attachmentIds={record.attachmentIds} draft={draft} source={source} text={entry.text} />
          ) : viaFile ? (
            <HandoffView
              draft={draft}
              pointer={pointer}
              pointerText={entry.text}
              reading={pointer === undefined ? ON_ITS_WAY : reading}
              source={source}
            />
          ) : (
            <OwnMessageBody
              id={entry.id}
              onItsWay={travelling}
              record={record}
              text={decided ?? (travelling ? record.message : entry.text)}
            >
              <OwnWords
                id={entry.id}
                onItsWay={travelling}
                text={decided ?? (travelling ? record.message : entry.text)}
              />
            </OwnMessageBody>
          )}
          <OutboxFiles record={record} />
          {held === undefined ? null : (
            <p className="m-0 pt-1 text-meta text-muted" data-held-back="">
              {held}
            </p>
          )}
          {boundary === undefined ? null : (
            <span className="sr-only" data-ledger-boundary>
              {boundary}
            </span>
          )}
        </OwnMessageRow>
      )}
    </LedgerActionsHost>
  );
}

/**
 * A message the agent was handed through a FILE, which is either the reader's own or a ferret's: only
 * the document says which, because a ferret's message carries its banner there. A delivered send that
 * names its sender says so sooner, while the document is still being read, so a ferret's message never
 * flashes up as the reader's own bubble first.
 */
function HandoffRow({
  entry,
  handoff,
  rhythm,
  answered,
}: {
  readonly entry: TranscriptEntry;
  readonly handoff: HandoffPointer;
  readonly rhythm: Record<string, string | undefined>;
  readonly answered: boolean;
}) {
  const { reading, source } = useHandoffReading(handoff.name);
  const notice = reading.state === 'read' ? parseFerretryNotice(reading.handoff.message) : null;
  if (notice !== null) return <HandoffNoticeRow entry={entry} notice={notice} rhythm={rhythm} />;
  if (entry.send !== undefined && isBoardNudge(entry.send))
    return (
      <BoardMessageRow
        entry={entry}
        rhythm={rhythm}
        text={reading.state === 'read' ? stripFraming(reading.handoff.message).body : entry.text}
      />
    );
  const instructions =
    reading.state === 'read' ? parseInstructionsUpdate(reading.handoff.message, entry.send?.queue?.by) : null;
  if (instructions !== null) return <InstructionsUpdateRow entry={entry} rhythm={rhythm} update={instructions} />;
  const ferretryFeature = ferretryRowFeature(entry.send);
  if (ferretryFeature !== undefined && reading.state === 'read')
    return (
      <FerretryMessageRow entry={entry} feature={ferretryFeature} rhythm={rhythm} text={reading.handoff.message} />
    );
  // Its record says a script sent it before the document is read, and the document's own first line says it where no record does.
  const automatic = reading.state === 'read' ? parseAutomaticMessage(reading.handoff.message) : undefined;
  const script = automatic?.source ?? automaticOf(entry);
  if (script?.kind === 'ferretry' && reading.state === 'read')
    return (
      <FerretryMessageRow
        entry={entry}
        feature={script.part ?? 'Notice'}
        rhythm={rhythm}
        text={reading.handoff.message}
      />
    );
  if (script !== undefined)
    return (
      <AutomaticMessageRow
        body={
          automatic !== undefined && source !== null && reading.state === 'read' ? (
            <HandoffBody handoff={{ ...reading.handoff, message: automatic.message }} peer source={source} />
          ) : (
            <HandoffView peer pointer={handoff} pointerText={entry.text} reading={reading} source={source} />
          )
        }
        entry={entry}
        rhythm={rhythm}
        source={script}
      />
    );
  const combined = reading.state === 'read' ? parseCombinedDelivery(reading.handoff.message) : null;
  if (combined !== null && source !== null && reading.state === 'read')
    return (
      <>
        {combined.parts.map((part, position) => (
          <PeerMessageRow
            body={
              <HandoffBody
                peer
                handoff={{
                  ...reading.handoff,
                  message: part.body,
                  // The turn's files belong to the turn, not to a sender: they sit under the last message.
                  ...(position === combined.parts.length - 1 ? {} : { attachments: [] }),
                }}
                source={source}
              />
            }
            entry={entry}
            key={`${part.envelope.name}:${part.envelope.part?.index ?? position}`}
            peer={part.envelope}
            rhythm={rhythm}
            text={part.body}
          />
        ))}
      </>
    );
  const parsed = reading.state === 'read' ? parsePeerEnvelope(reading.handoff.message) : null;
  if (parsed !== null && source !== null && reading.state === 'read')
    return (
      <PeerMessageRow
        body={<HandoffBody handoff={{ ...reading.handoff, message: parsed.body }} peer source={source} />}
        entry={entry}
        peer={parsed.envelope}
        rhythm={rhythm}
        text={parsed.body}
      />
    );
  const sender = entry.send?.from;
  if (sender !== undefined && entry.send !== undefined)
    return (
      <PeerMessageRow
        body={<HandoffView peer pointer={handoff} pointerText={entry.text} reading={reading} source={source} />}
        entry={entry}
        peer={{
          name: entry.send.fromName ?? sender,
          sessionId: sender,
          kind: entry.send.replyExpected === true ? 'question' : 'message',
          replyExpected: entry.send.replyExpected === true,
          note: '',
        }}
        rhythm={rhythm}
        {...(reading.state === 'read' ? { text: stripFraming(reading.handoff.message).body } : {})}
      />
    );
  return (
    <OwnMessageRow answered={answered} entry={entry} rhythm={rhythm} viaTurnFile={reading.state !== 'gone'}>
      <HandoffView pointer={handoff} pointerText={entry.text} reading={reading} source={source} />
    </OwnMessageRow>
  );
}
/**
 * The reader's own message: no "You · 14:02:55" header — the bubble's alignment already says who — and
 * its time and receipt as one small faded line at its foot (`send-receipt.tsx`), on the reader's own
 * clock (`message-clock.ts`). A message the agent was handed through a file shows what the file holds
 * (`handoff-message.tsx`), never the pointer it was typed. An agenda item's conversation draws the owner's words with
 * this same row (`agenda-item-history.tsx`), its `receipt` saying how far they are known to have got.
 */
function OwnMessageRow({
  entry,
  rhythm,
  answered,
  children,
  viaTurnFile = false,
  record = entry.send,
  receipt,
  actions,
  sendRow,
  decided,
}: {
  readonly entry: TranscriptEntry;
  readonly rhythm: Record<string, string | undefined>;
  readonly answered: boolean;
  /** What the message holds, when it is not `entry.text` — a hand-off's document. */
  readonly children?: ReactNode;
  /** The message travelled as a file: say so on the foot's own line, not on one of its own. */
  readonly viaTurnFile?: boolean;
  /** The send this message is. Its time is when it was SENT, so it reads the same before and after it lands. */
  readonly record?: LedgerSendRecord | undefined;
  /** What a send still on its way offers: its "⋯" button on the foot, and its notes under it. */
  readonly actions?: LedgerActions | undefined;
  /** Whether this bubble is a send on its way or the transcript row it became. */
  readonly sendRow?: 'travelling' | 'landed';
  /** The receipt when the ledger holds no `record` of the send but its state is known another way. */
  readonly receipt?: SendReceipt | undefined;
  /** What the owner decided, when the message is that ({@link decidedLine}): what Copy gives, as on the screen. */
  readonly decided?: string | undefined;
}) {
  const [viaOpen, setViaOpen] = useState(false);
  const copyText = useOwnWords(decided ?? entry.text, record);
  return (
    <article
      className="fy-message fy-message-user"
      data-send-id={record?.sendId}
      data-send-row={sendRow}
      data-transcript-kind="user"
      {...rhythm}
    >
      <span className="sr-only">You said:</span>
      {children ?? (
        <OwnMessageBody
          id={entry.id}
          logImages={<EntryImages entry={entry} speaker="user" />}
          onItsWay={false}
          record={record}
          text={entry.text}
        >
          <EntryBody entry={entry} prose={<OwnWords id={entry.id} text={entry.text} />} speaker="user" />
        </OwnMessageBody>
      )}
      <MessageFooter
        answered={answered}
        clock={clockOfInstant(record?.acceptedAt, { now: Date.now() }) ?? clockOfInstant(entry.at, { now: Date.now() })}
        lead={viaTurnFile ? <HandoffVia onToggle={() => setViaOpen(current => !current)} open={viaOpen} /> : undefined}
        leadDetail={viaTurnFile && viaOpen ? <HandoffViaDetail /> : undefined}
        receipt={receipt}
        record={record}
        side="own"
        trailing={
          actions?.trigger ??
          (sendRow === 'travelling' ? undefined : (
            <MessageMenu
              offsets={entry.offset === undefined ? [] : [entry.offset, ...(entry.alsoAt ?? [])]}
              sourceIdentity={entry.sourceIdentity}
              text={stripFraming(copyText).body}
            />
          ))
        }
      />
      {actions?.panels}
    </article>
  );
}

/**
 * An answer on an item before its card is there: which item, and what was pressed or typed, small and quiet. Never the text the ferret gets.
 */
function QuietReply({ reply }: { readonly reply: OwnerReplyPart }) {
  const said = [reply.choice, reply.words].filter(part => part !== undefined && part !== '').join(' · ');
  return (
    <div className="text-[11px] text-muted" data-quiet-reply="">
      <p>{reply.items.map(item => item.title ?? item.id).join(', ')}</p>
      <p>{said === '' ? 'Answered' : said}</p>
    </div>
  );
}

/**
 * The reader's own words, literal — or whatever the panels of `conversation.row-body` draw for them: Agenda's compact
 * card when the daemon worded them about agenda items (an answer from a card, a reply naming `!A45`). One component
 * either way, so the bubble stays ONE element from sent to answered (a send on its way is offered with `onItsWay`).
 */
function OwnWords({
  id,
  text,
  onItsWay = false,
}: {
  readonly id: string;
  readonly text: string;
  readonly onItsWay?: boolean;
}) {
  const { body } = stripFraming(text);
  const reply = onItsWay ? readOwnerReply(body)?.parts[0] : undefined;
  return (
    <RowBodySlot
      fallback={reply === undefined ? <OwnText body={body} /> : <QuietReply reply={reply} />}
      id={id}
      onItsWay={onItsWay}
      text={text}
    />
  );
}

/**
 * An agent's (or a chrome row's) text: its name, small, above; its words; its time at its foot. An agenda item's
 * conversation draws the ferret's words with this same row (`agenda-item-history.tsx`), in its own prose (`body`) and
 * with a tag beside the name (`aside`).
 */
function TranscriptTextRow({
  entry,
  rhythm,
  run,
  body,
  aside,
  arriving = false,
}: {
  readonly entry: TranscriptEntry;
  /** This is the live session's last row, whose text may still be growing: a closing fence on its last line is not yet one. */
  readonly arriving?: boolean;
  readonly rhythm: Record<string, string | undefined>;
  readonly run?: AgentRunMark | undefined;
  /** What the message says, drawn by the caller instead of the chat's prose. */
  readonly body?: ReactNode;
  /** A small tag after the name. */
  readonly aside?: ReactNode;
}) {
  const label = entry.label ?? defaultLabel(entry.kind);
  const chrome = entry.kind === 'tool' || entry.kind === 'command' || entry.kind === 'notice';

  // Only the first text of a run names the agent; a continuation keeps the name for a screen reader.
  const continued = run?.role === 'continue';
  const footer = <MessageFooter clock={clockOfInstant(entry.at)} side="other" />;
  // While the ferret works, the newest text of a run nothing closed may not be its last: a time shown now goes again when
  // the next text comes, and everything below moves up by a line. It comes once, when the turn is over; until then as on
  // any other text. An answer from before the person's newest message is closed and keeps its time.
  const timed = run === undefined || (run.end && !(arriving && run.open === true));
  return (
    <article
      className={`fy-message fy-message-${entry.kind}${chrome ? ' fy-message-chrome' : ''}`}
      data-transcript-kind={entry.kind}
      data-transcript-run={run?.role}
      {...rhythm}
    >
      <header className={continued ? 'sr-only' : undefined}>
        <span>{label}</span>
        {aside}
      </header>
      {body ?? (
        <EntryBody
          entry={entry}
          prose={
            entry.kind === 'assistant' ? (
              <AssistantProse arriving={arriving} text={entry.text} />
            ) : (
              <p>{stripFraming(entry.text).body}</p>
            )
          }
          speaker={entry.kind === 'assistant' ? 'assistant' : undefined}
        />
      )}
      {body === undefined && entry.kind === 'assistant' ? (
        <RowSlot entry={entry} slot={CONVERSATION_ROW_ACTIONS_SLOT} />
      ) : null}
      {timed ? footer : <div className="fy-run-time">{footer}</div>}
    </article>
  );
}

/**
 * What a message says: its words, and the pictures its log named under them. A row that is only a picture
 * has no empty paragraph above it — the picture is the message.
 */
function EntryImages({ entry, speaker }: { readonly entry: TranscriptEntry; readonly speaker: 'user' | 'assistant' }) {
  const images = entry.images;
  if (images === undefined || images.length === 0) return null;
  const alt = messageImageAlt(speaker, entry.label);
  return <TranscriptImages images={images.map(marker => ({ marker, alt }))} />;
}

function EntryBody({
  entry,
  prose,
  speaker,
}: {
  readonly entry: TranscriptEntry;
  readonly prose: ReactNode;
  readonly speaker: 'user' | 'assistant' | undefined;
}) {
  const images = entry.images;
  if (images === undefined || images.length === 0 || speaker === undefined) return prose;
  const alt = messageImageAlt(speaker, entry.label);
  return (
    <>
      {entry.text === '' ? null : prose}
      <TranscriptImages images={images.map(marker => ({ marker, alt }))} />
    </>
  );
}

function transcriptRhythm(
  entry: TranscriptEntry,
  previous: TranscriptEntry | undefined,
): Record<string, string | undefined> {
  const density = densityOf(entry);
  const priorDensity = previous === undefined ? undefined : densityOf(previous);
  const previousSpeaker = previous === undefined ? undefined : speakerOf(previous);
  const speakerChanged =
    density === 'message' &&
    priorDensity === 'message' &&
    speakerOf(entry) !== undefined &&
    speakerOf(entry) !== previousSpeaker;
  return {
    'data-transcript-after': priorDensity,
    'data-transcript-density': density,
    'data-transcript-turn': speakerChanged ? 'true' : undefined,
    // The log records the row stands for (space-joined ids), so a search hit can be scrolled to (`chat-search-model.ts`).
    'data-transcript-records': entry.records === undefined ? undefined : entry.records.join(' '),
    // The row's own name, the same at every opening: the place a chat is left at is kept by it (`rows-in-view.ts`).
    'data-transcript-row': screenIdOf(entry),
  };
}

/** The board's own automatic message: a system line between speakers, not a turn of the owner's. */
function isBoardNudgeEntry(entry: TranscriptEntry): boolean {
  const send = entry.kind === 'ledger' ? entry.ledger : entry.kind === 'user' ? entry.send : undefined;
  return send !== undefined && (isBoardNudge(send) || ferretryRowFeature(send) !== undefined);
}

function densityOf(entry: TranscriptEntry): 'message' | 'chrome' {
  // A message this ferret sent is a message, though a tool call carried it.
  if (entry.sent !== undefined) return 'message';
  if (isBoardNudgeEntry(entry)) return 'chrome';
  return entry.kind === 'user' || entry.kind === 'assistant' || entry.kind === 'ledger' ? 'message' : 'chrome';
}

function speakerOf(entry: TranscriptEntry): string | undefined {
  if (entry.sent !== undefined) return 'assistant';
  if (isBoardNudgeEntry(entry)) return undefined;
  // Another agent is its own speaker, so a peer message after yours reads as a change of turn.
  if (entry.kind === 'user' && entry.peer !== undefined) return `peer:${entry.peer.name}`;
  const source = automaticOf(entry);
  if (source !== undefined) return `automatic:${source.kind === 'script' ? source.ferret : source.kind}`;
  if (entry.kind === 'user' || entry.kind === 'ledger') return 'user';
  return entry.kind === 'assistant' ? 'assistant' : undefined;
}

/**
 * Assistant prose, read through THIS session's reference surface.
 *
 * The surface arrives from context rather than as a prop because a transcript
 * row is rendered by a virtualised list that already threads enough state; a
 * seventh resolver prop per row is how the transcript and the file preview would
 * end up proving references differently. Outside a session workspace the context
 * is empty and reference-shaped text stays prose, which is correct: nothing there
 * can prove a callsign or a path.
 */
function AssistantProse({ text, arriving }: { readonly text: string; readonly arriving: boolean }) {
  // The words that explain this chat, read once by the page. Not while the message is still arriving: its words are not all there to explain,
  // and a list that changes the read of every letter is not worth a dot that moves.
  const words = useShownWords();
  return (
    <HypermediaProse
      arriving={arriving}
      by="ferret"
      mergeCards
      plugins="ferret-message"
      {...(arriving || words === undefined ? {} : { terms: words })}
      text={text}
    />
  );
}

/** What a row with no label of its own is headed by. */
const DEFAULT_LABELS: Readonly<Record<TranscriptEntry['kind'], string>> = {
  user: 'You',
  assistant: 'Assistant',
  tool: 'Tool',
  command: 'Command',
  notice: 'Daemon',
  system: 'Ferretry',
  ledger: 'Send ledger',
};

const defaultLabel = (kind: TranscriptEntry['kind']): string => DEFAULT_LABELS[kind];

/** The part of Ferretry that sent a message the generic Ferretry row draws; Board and Instructions have their own rows. */
function ferretryRowFeature(send: LedgerSendRecord | undefined): string | undefined {
  const feature = ferretryFeatureOf(send);
  return feature === 'Board' || feature === 'Instructions' ? undefined : feature;
}
