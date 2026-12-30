/**
 * A send that is not (yet) in the conversation — still sending, held in the agent's queue, typed into its
 * composer but never submitted, settled without arriving, or taken back — shown as the reader's own
 * bubble with ONE receipt mark saying where it is (`send-receipt.tsx`), plus a small word when the state
 * needs the reader.
 *
 * The mark is a button: tapping it reads out WHY, which is the part a reader needs when a send is
 * anything but plainly fine. Beside it sits ONE small "⋯" button (`fy-ledger-more`) that opens a menu of
 * exactly the actions valid for the send's state, so a message that never lands is never something the
 * reader has to live with and never grows a toolbar either:
 *
 *   * CANCEL — takes it back, one tap. The daemon says what that did on the agent's screen (erased from
 *     the composer, or left in the agent's own queue, which Ferretry cannot edit); the row then says so.
 *   * PRESS ENTER — only for a message sitting typed in the composer: the harness never submits that by
 *     itself, so this presses Enter once. One tap, because the daemon refuses unless the composer holds
 *     exactly this message.
 *   * COPY TEXT — always, so cancelling never costs the words.
 *   * DISMISS — a message that will not go any more can be put away, on this device, with no question
 *     asked; and a settled one the reader opened can be hidden back to its one-line note.
 *   * RETRY, and every retry re-sends under the ORIGINAL id, so the daemon's ledger can never turn it
 *     into a second copy the agent reads without the reader being told:
 *       - NOT DELIVERED — the daemon proved it never arrived. Retry is one tap, because it cannot duplicate.
 *       - NEVER SENT — the queue gave it back and nothing was typed. It stands whole with one "Send again" under it
 *         (`not-sent-panel.tsx`), a new message under an id worked out from this one.
 *       - UNCONFIRMED — it could be proven neither way and may well have landed. "Send again" opens a
 *         warning that says what a second copy costs; nothing is sent until its own button is pressed.
 *       - SENDING / QUEUED — it may already be on its way. "Send again" opens the same warning first.
 *       - UNCONFIRMABLE — the daemon can prove no transcript is this session's, so NOTHING it sends can be
 *         confirmed. Offering "send again" there only types another copy into an agent that most likely
 *         has the first; the row says so instead, and the workspace's notice carries the remedies.
 *
 * Every action is latched synchronously through one ref, so a double activation is one request. When
 * the daemon refuses, its own sentence is shown — it knows why (the pane still shows the message typed,
 * the agent is holding it) and a generic "failed" would hide it.
 */

import { Ban, ChevronUp, Copy, CornerDownLeft, Ellipsis, Paperclip, Pencil, RotateCw, X } from 'lucide-react';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { Button, browserClipboardWriter, type ClipboardWriter } from '@ferretry/app/ui';
import { useInputModality } from '@ferretry/app/ui';
import { UPLOAD_DEFERRED_COPY } from '../composer/attachments.ts';
import { editOf, readOwnMessageFiles } from './own-message-files.ts';
import { displayCallsign } from '@ferretry/core-ferrets/contract';
import { type LedgerBlockPlacement, ledgerPlacementCopy } from './ledger-placement.ts';
import { clockOfInstant } from '@ferretry/app';
import { chipFromSender, ferretryChip, stripFraming } from './message-framing.ts';
import { peerFrom } from './peer-message.ts';
import type { LedgerSendRecord } from './send-ledger.ts';
import { KeptHerePanel, NotSentPanel } from './not-sent-panel.tsx';
import { isNotSent } from '../queue/not-sent.ts';
import {
  ASK_AGAIN_LIMIT_MS,
  askingAboutEdit,
  isTooLate,
  LEFT_WHILE_EDITED_COPY,
  savingLate,
  UNSURE_WHILE_EDITED_COPY,
} from '../queue/late-edit.ts';
import { effectiveQueueState, type QueueActions } from '../queue/send-queue.ts';
import { ContextMenu, type ContextMenuItem, type MenuAnchor } from '@ferretry/app/ui';
import { Textarea } from '@ferretry/app/ui';
import { useQueueActions } from '../queue/queue-actions-context.tsx';
import { MessageFooter } from './send-receipt.tsx';
import type { SendDismiss, SendExpand } from './settled-send-note.tsx';

export const UNBOUND_SEND_COPY =
  'Ferretry can’t confirm this, because it can’t find this session’s transcript. Check the Console tab before sending it again.';

export const RESEND_RISK_COPY =
  'The original may still have reached the agent. Sending again could make it read this twice — continue only if that is acceptable.';

export const OPEN_RESEND_RISK_COPY =
  'It may already be on its way. Sending again can make the agent read it twice — continue only if that is acceptable.';

export const QUEUED_CANCEL_COPY =
  'Cancelling removes it here only: the agent is holding it in its own queue and may still read it.';

/** Runs `action` at most once at a time. The latch is a ref and is set
 *  SYNCHRONOUSLY, so two activations in the same tick cannot both start. */
export const runResendOnce = async (
  latch: { current: boolean },
  action: () => Promise<boolean>,
): Promise<boolean | undefined> => {
  if (latch.current) return undefined;
  latch.current = true;
  try {
    return await action();
  } finally {
    latch.current = false;
  }
};

/** Re-sends a send under its original id. `force` is "send again anyway" for an unconfirmed or still-open one.
 *  Answers true only when the daemon accepted the new attempt. */
export type SendRetry = (record: LedgerSendRecord, force: boolean) => Promise<boolean>;

/** Takes a send back. Answers true only when the daemon accepted the cancel. */
export type SendCancel = (record: LedgerSendRecord) => Promise<boolean>;

/** Presses Enter once for a send typed in the agent's composer. Answers true only when the daemon did. */
export type SendSubmit = (record: LedgerSendRecord) => Promise<boolean>;

export interface LedgerMessageProps {
  readonly record: LedgerSendRecord;
  readonly placement?: LedgerBlockPlacement;
  readonly onRetry?: SendRetry;
  readonly onCancel?: SendCancel;
  readonly onSubmit?: SendSubmit;
  readonly onDismiss?: SendDismiss;
  readonly onCollapse?: SendExpand;
  readonly write?: ClipboardWriter;
}

type ActionKind = 'retry' | 'cancel' | 'enter' | 'edit';

/** What an action settled to. `message` is the daemon's own refusal sentence, when it gave one. */
interface Note {
  readonly kind: 'cancel' | 'enter' | 'edit';
  readonly result: 'done' | 'error';
  readonly message?: string | undefined;
  /** The message left while its editor stood open: said on the row it became as well, where nothing else is offered any more. */
  readonly left?: true;
  /** Nobody knows whether the edit was made: the sentence stands alone, without "was not saved" before it. */
  readonly unsure?: true;
  /** That is being asked right now: no failure, and no alert. */
  readonly asking?: true;
}

const refusal = (error: unknown): string | undefined =>
  error instanceof Error && error.message.trim().length > 0 ? error.message.trim() : undefined;

/**
 * The files a message on this device still has to upload, under its words: they go up before the send, once
 * the machine answers. Nothing for a message with none.
 */
export function OutboxFiles({ record, className }: { readonly record: LedgerSendRecord; readonly className?: string }) {
  const files = record.outbox?.files;
  if (files === undefined) return null;
  return (
    <ul
      aria-label="Files waiting to upload"
      className={`m-0 list-none pt-1 text-meta text-muted ${className ?? ''}`}
      data-outbox-files=""
    >
      {files.map(name => (
        <li className="min-w-0" key={name}>
          <span className="flex min-w-0 items-center gap-1">
            <Paperclip aria-hidden="true" className="shrink-0" size={11} />
            <span className="min-w-0 truncate text-fg">{name}</span>
          </span>
          <span className="block">{UPLOAD_DEFERRED_COPY}</span>
        </li>
      ))}
    </ul>
  );
}

export function LedgerMessage({
  record,
  placement = 'chronological',
  onRetry,
  onCancel,
  onSubmit,
  onDismiss,
  onCollapse,
  write = browserClipboardWriter(),
}: LedgerMessageProps) {
  const { from, body: peerBody } = peerFrom(record.message);
  const framed = stripFraming(peerBody);
  const body = framed.body;
  const chip =
    chipFromSender(record.queue?.by, displayCallsign) ??
    (from
      ? displayCallsign(from.name)
      : framed.ferretry || framed.feature !== undefined || framed.guest !== undefined
        ? ferretryChip(framed)
        : undefined);
  const boundary = ledgerPlacementCopy(placement);
  return (
    <div className="kt-bubble-row" data-ledger-placement={placement}>
      <span className="sr-only">
        {from ? `${displayCallsign(from.name)} sent:` : framed.guest === undefined ? 'You said:' : 'A guest said:'}
      </span>
      <div className="kt-bubble">
        {/* No "You" header: the bubble's alignment already says who sent it. A teammate's message
            keeps its sender's name, because alignment cannot. */}
        {chip === undefined ? null : (
          <div className="px-panel pt-1 text-[10.5px] font-medium text-muted" data-sender-chip>
            {chip}
          </div>
        )}
        {boundary === undefined ? null : (
          <span className="sr-only" data-ledger-boundary>
            {boundary}
          </span>
        )}
        {body ? (
          <div className="kt-user-copy min-w-0 max-w-full whitespace-pre-wrap break-words px-panel pb-0 pt-1 text-[13px] leading-snug text-[color:var(--bubble-fg)]">
            {body}
          </div>
        ) : null}
        <OutboxFiles className="px-panel" record={record} />
        <LedgerActionsHost
          onCancel={onCancel}
          onCollapse={onCollapse}
          onDismiss={onDismiss}
          onRetry={onRetry}
          onSubmit={onSubmit}
          record={record}
          write={write}
        >
          {({ trigger, panels }) => (
            <>
              <div className="px-panel pb-1">
                <MessageFooter
                  clock={clockOfInstant(record.acceptedAt, { now: Date.now() })}
                  record={record}
                  trailing={trigger}
                />
              </div>
              {panels}
            </>
          )}
        </LedgerActionsHost>
      </div>
    </div>
  );
}

/**
 * How long a send still on its way keeps its "⋯" actions button out of sight. Almost every message
 * lands within a poll or two, and a control that appears beside the time only to vanish a second later
 * is the flicker a reader sees right after sending. A message still travelling after this long is the
 * one whose way out matters, and it gets it. A message typed into the agent's composer and never
 * submitted is not on its way at all, so its Press Enter shows at once.
 */
export const OPEN_SEND_SETTLE_MS = 8_000;

/** How long "Copied" stays up before the line folds away. */
const COPIED_NOTICE_MS = 2_500;

/** True until `settleMs` after `since`, re-rendering once when that moment passes. */
const useStillSettling = (since: number, settleMs: number, enabled: boolean): boolean => {
  const remaining = enabled && Number.isFinite(since) ? since + settleMs - Date.now() : 0;
  const [, settled] = useState(0);
  const settling = remaining > 0;
  useEffect(() => {
    if (!settling) return;
    const timer = setTimeout(() => settled(tick => tick + 1), remaining);
    return () => clearTimeout(timer);
  });
  return settling;
};

export interface LedgerActionsProps {
  readonly record: LedgerSendRecord;
  readonly onRetry?: SendRetry | undefined;
  readonly onCancel?: SendCancel | undefined;
  readonly onSubmit?: SendSubmit | undefined;
  readonly onDismiss?: SendDismiss | undefined;
  readonly onCollapse?: SendExpand | undefined;
  readonly write?: ClipboardWriter;
  /** False draws nothing and keeps no timer — a send that is already in the conversation. */
  readonly enabled?: boolean;
}

/** The two halves of a send's actions: the small button that goes on the message's foot, and everything that is drawn under it. */
export interface LedgerActions {
  /** The "⋯" button and the menu it opens; null when this send offers nothing. Goes in `MessageFooter`'s `trailing`. */
  readonly trigger: ReactNode;
  /** The warning that guards a second copy, and what each action came to. Goes under the foot. */
  readonly panels: ReactNode;
}

const BUSY_COPY: Readonly<Record<ActionKind, string>> = {
  retry: 'Retrying…',
  cancel: 'Cancelling…',
  enter: 'Pressing Enter…',
  edit: 'Saving…',
};

/**
 * Everything a send that is NOT in the conversation offers: Retry, Send again, Cancel, Press Enter, Copy
 * text, Hide and Dismiss, plus the warnings that guard a second copy and what each action came to. The
 * actions live in ONE small "⋯" menu beside the status mark, so a message keeps the height it has when
 * nothing is wrong with it; the menu lists exactly the actions valid for the send's state. It is its own
 * component so the reader's own bubble and a teammate's draw the same controls, whichever shell carries
 * them: `children` receives the two halves and puts each where its shell wants it.
 */
export function LedgerActionsHost({
  children,
  ...props
}: LedgerActionsProps & { readonly children: (actions: LedgerActions) => ReactNode }) {
  return <>{children(useLedgerActions(props))}</>;
}

/** The "⋯" button and the menu it opens. Mounted only when a send has actions, so a row with none pays for nothing. */
function LedgerMoreMenu({
  items,
  busy,
  triggerRef,
  onOpenChange,
}: {
  readonly items: readonly ContextMenuItem[];
  readonly busy: boolean;
  readonly triggerRef: { current: HTMLButtonElement | null };
  /** Told whenever the menu opens or closes. */
  readonly onOpenChange?: (open: boolean) => void;
}) {
  const modality = useInputModality();
  const [anchor, setAnchor] = useState<MenuAnchor | null>(null);
  const isOpen = anchor !== null;
  useEffect(() => {
    onOpenChange?.(isOpen);
  }, [isOpen, onOpenChange]);
  const openMenu = (): void => {
    if (busy) return;
    const rect = triggerRef.current?.getBoundingClientRect();
    setAnchor({ x: rect?.right ?? 0, y: (rect?.bottom ?? 0) + 4 });
  };
  return (
    <>
      <button
        aria-busy={busy ? true : undefined}
        aria-expanded={anchor !== null}
        aria-haspopup="menu"
        aria-label="Message actions"
        className="fy-ledger-more"
        data-ledger-more=""
        onClick={openMenu}
        ref={triggerRef}
        title="Message actions"
        type="button"
      >
        <Ellipsis aria-hidden="true" size={16} />
      </button>
      <ContextMenu
        anchor={anchor ?? { x: 0, y: 0 }}
        ariaLabel="Message actions"
        items={items}
        onClose={() => setAnchor(null)}
        open={anchor !== null}
        touch={modality.touchAffected}
        triggerRef={triggerRef}
      />
    </>
  );
}

function useLedgerActions({
  record,
  onRetry,
  onCancel,
  onSubmit,
  onDismiss,
  onCollapse,
  write = browserClipboardWriter(),
  enabled = true,
}: LedgerActionsProps): LedgerActions {
  const body = stripFraming(peerFrom(record.message).body).body;
  const queueApi = useQueueActions();
  const [editing, setEditing] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [draft, setDraft] = useState('');
  /** The words the editor opened with: only words that differ are new ones. */
  const opened = useRef('');
  /** The last edit that was sent to the computer: its answer may have been lost, and then the message may hold it. */
  const tried = useRef<{ readonly words: string; readonly text: string } | null>(null);
  const actionHeld = useRef(false);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const keepRef = useRef<HTMLButtonElement | null>(null);
  const [busy, setBusy] = useState<ActionKind | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [copied, setCopied] = useState<'idle' | 'copied' | 'failed'>('idle');
  const [note, setNote] = useState<Note | null>(null);
  const [outcome, setOutcome] = useState<{
    readonly result: 'accepted' | 'error';
    readonly attempt: number;
    readonly message?: string | undefined;
  } | null>(null);
  const attempt = record.attempt ?? 1;
  // A retry's word is about THAT attempt. Once a newer one has settled, the row says its own state, so
  // "Sending again" can never outlive the send it described.
  const settledSince =
    outcome !== null && attempt > outcome.attempt && record.fate !== 'accepted' && record.fate !== 'queued';
  const result = settledSince ? null : (outcome?.result ?? null);
  const retryable = record.fate === 'timed_out' && record.retryable === true;
  const unbound = record.fate === 'unaccounted' && record.unaccountedReason === 'transcript_unbound';
  const unconfirmed = record.fate === 'unaccounted' && !unbound;
  const delivered = record.fate === 'delivered';
  const open = (record.fate === 'accepted' || record.fate === 'queued') && record.held !== true;
  // A message the durable queue holds is already safe on the daemon: its tick says where it is and why it waits,
  // so it never offers a resend. Until it is typed it can be edited or cancelled in the queue itself.
  const queueState = effectiveQueueState(record);
  const queueBacked = queueState === 'queued' || queueState === 'typing' || queueState === 'failed';
  const queueEditable = queueState === 'queued' && record.fate === 'accepted' && queueApi !== null;
  const edit = queueEditable ? editOf(record.message, readOwnMessageFiles(record.message, record)) : undefined;
  // While a queued message's menu or editor is open the chat reads the queue on every tick, so what it offers is not stale.
  const watching = queueBacked && (menuOpen || editing);
  const watch = queueApi?.watch;
  useEffect(() => (watching ? watch?.() : undefined), [watching, watch]);
  const typed = record.typedNotSent === true && open;
  const settling = useStillSettling(Date.parse(record.acceptedAt), OPEN_SEND_SETTLE_MS, enabled && open && !typed);
  // An answer on an item that only this device holds is no draft: nothing is offered but its words.
  // Held for a revive is kept deliberately; delivered and cancelled are done. Everything else can be taken back.
  const reply = record.outbox?.reply === true;
  const actionable =
    !reply &&
    !queueBacked &&
    (open || ((record.fate === 'timed_out' || record.fate === 'unaccounted') && record.held !== true));
  // It will still go into the ferret: putting it away would hide a message that is sent all the same. Cancel takes it back.
  const stillGoes =
    (record.fate === 'accepted' || record.fate === 'queued') &&
    record.withdrawn !== true &&
    record.outbox?.refused !== true &&
    queueState !== 'failed' &&
    queueState !== 'unconfirmed';
  const showCopy = !delivered && body.length > 0;
  const openRetry = open && !reply && !typed && !queueBacked && onRetry !== undefined && result !== 'accepted';
  const unconfirmedRetry = unconfirmed && onRetry !== undefined && result !== 'accepted';
  const resendable = openRetry || unconfirmedRetry;
  const retryOnce = retryable && !queueBacked && onRetry !== undefined && result !== 'accepted';
  const queuedCancel = record.fate === 'queued' && !typed && !queueBacked;

  // The warning is gone, so focus goes back to the button that opened the menu rather than to the page.
  const closeConfirm = (): void => {
    setConfirming(false);
    triggerRef.current?.focus();
  };

  const retry = async (force: boolean): Promise<void> => {
    if (!onRetry || actionHeld.current) return;
    setBusy('retry');
    setOutcome(null);
    setNote(null);
    try {
      const accepted = await runResendOnce(actionHeld, () => onRetry(record, force));
      if (accepted !== undefined) setOutcome({ result: accepted ? 'accepted' : 'error', attempt });
      if (accepted === true) closeConfirm();
    } catch (error) {
      setOutcome({ result: 'error', attempt, message: refusal(error) });
    } finally {
      setBusy(null);
    }
  };

  const act = async (kind: 'cancel' | 'enter', action: () => Promise<boolean>): Promise<void> => {
    if (actionHeld.current) return;
    setBusy(kind);
    setNote(null);
    setOutcome(null);
    try {
      const done = await runResendOnce(actionHeld, action);
      if (done !== undefined) setNote({ kind, result: done ? 'done' : 'error' });
    } catch (error) {
      setNote({ kind, result: 'error', message: refusal(error) });
    } finally {
      setBusy(null);
    }
  };

  /** Hands the editor's new words to the message box; `false` when there are none, or no box to take them. */
  const newWordsBack = (): boolean => {
    const words = draft.trim();
    if (words === '' || words === opened.current.trim() || queueApi?.wordsBack === undefined) return false;
    // The message holds them already: they went with it.
    if (words === editOf(record.message, readOwnMessageFiles(record.message, record))?.words.trim()) return false;
    queueApi.wordsBack(words);
    return true;
  };

  // The message was taken while its editor stood open: there is nothing left to save, and the new words must not go with it.
  const settled = record.fate !== 'accepted' && record.fate !== 'queued';
  // In the conversation (`enabled` is off there) counts as taken, before the last proof of it.
  const leftWhileEdited = editing && busy === null && (!enabled || (edit === undefined && settled));
  useEffect(() => {
    if (!leftWhileEdited) return;
    setEditing(false);
    setNote(null);
    const last = tried.current;
    if (last !== null && last.words === draft.trim() && queueApi !== null) void askAboutTried(queueApi, last);
    // Other words were saved without an answer before these: the ferret may have those, so nothing is claimed about them.
    else if (newWordsBack())
      setNote(
        last === null
          ? { kind: 'edit', result: 'error', message: LEFT_WHILE_EDITED_COPY, left: true }
          : { kind: 'edit', result: 'error', message: UNSURE_WHILE_EDITED_COPY, left: true, unsure: true },
      );
  });

  /** These very words were saved once without an answer: the computer is asked again, and an edit it did make is answered as made. */
  const askAboutTried = async (
    api: QueueActions,
    last: { readonly words: string; readonly text: string },
  ): Promise<void> => {
    setNote({ kind: 'edit', result: 'error', message: askingAboutEdit(last.words), left: true, asking: true });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const over = new Promise<false>(resolve => {
      timer = setTimeout(() => resolve(false), ASK_AGAIN_LIMIT_MS);
    });
    let unsure = true;
    try {
      if (await Promise.race([api.edit(record, last.text), over])) return setNote(null);
    } catch (error) {
      unsure = !isTooLate(error);
    } finally {
      clearTimeout(timer);
    }
    if (!newWordsBack()) return setNote(null);
    setNote({
      kind: 'edit',
      result: 'error',
      left: true,
      ...(unsure ? { message: UNSURE_WHILE_EDITED_COPY, unsure: true } : { message: LEFT_WHILE_EDITED_COPY }),
    });
  };

  const saveEdit = async (): Promise<void> => {
    const text = draft.trim();
    if (queueApi === null || edit === undefined || text.length === 0 || actionHeld.current) return;
    const whole = edit.saved(text);
    tried.current = { words: text, text: whole };
    setBusy('edit');
    setNote(null);
    try {
      const done = await runResendOnce(actionHeld, () => savingLate(() => queueApi.edit(record, whole), newWordsBack));
      if (done !== undefined) setNote({ kind: 'edit', result: done ? 'done' : 'error' });
      if (done === true) setEditing(false);
    } catch (error) {
      // Typed in the meantime, or gone: this row is stale, and the refresh it triggered fixes it. Anything else (no answer, a
      // passkey not given, any other refusal) changed nothing: the box stays open, with the new words in it.
      const late = isTooLate(error);
      if (late) setEditing(false);
      setNote({ kind: 'edit', result: 'error', message: refusal(error), ...(late ? { left: true } : {}) });
    } finally {
      setBusy(null);
    }
  };

  const copy = (): void => {
    void write(body).then(
      () => setCopied('copied'),
      () => setCopied('failed'),
    );
  };

  useEffect(() => {
    if (copied !== 'copied') return;
    const timer = setTimeout(() => setCopied('idle'), COPIED_NOTICE_MS);
    return () => clearTimeout(timer);
  }, [copied]);

  // The warning is a new place to be, so focus goes to its safe button: a stray Enter keeps waiting.
  useEffect(() => {
    if (confirming) keepRef.current?.focus();
  }, [confirming]);

  // An action that leaves the row in place hands focus back to the button that opened the menu, so a
  // keyboard reader is never dropped at the top of the page. One that removes the row has nowhere to hand it.
  const stay = (run: () => void) => (): void => {
    triggerRef.current?.focus();
    run();
  };

  const items: ContextMenuItem[] = [];
  if (enabled && !settling) {
    if (typed && onSubmit !== undefined)
      items.push({
        key: 'enter',
        label: 'Press Enter',
        hint: 'Submit it in the agent’s composer',
        icon: <CornerDownLeft aria-hidden="true" size={16} />,
        onSelect: stay(() => void act('enter', () => onSubmit(record))),
      });
    if (retryOnce)
      items.push({
        key: 'retry',
        label: 'Retry',
        hint: 'It never arrived, so this cannot send it twice',
        icon: <RotateCw aria-hidden="true" size={16} />,
        onSelect: stay(() => void retry(false)),
      });
    if (resendable)
      items.push({
        key: 'send-again',
        label: 'Send again',
        hint: 'May make a second copy',
        icon: <RotateCw aria-hidden="true" size={16} />,
        onSelect: () => setConfirming(true),
      });
    // Several messages in one have no Edit: no single box can hold their words.
    if (edit !== undefined)
      items.push({
        key: 'edit',
        label: 'Edit',
        hint: 'Change the words before they are typed in',
        icon: <Pencil aria-hidden="true" size={16} />,
        onSelect: () => {
          opened.current = edit.words;
          tried.current = null;
          setDraft(edit.words);
          setEditing(true);
        },
      });
    if (queueEditable)
      items.push({
        key: 'cancel',
        label: 'Cancel',
        hint: 'Take it back before it is typed in',
        icon: <Ban aria-hidden="true" size={16} />,
        onSelect: stay(() => void act('cancel', () => queueApi.cancel(record))),
      });
    if (actionable && onCancel !== undefined)
      items.push({
        key: 'cancel',
        label: 'Cancel',
        hint: queuedCancel ? QUEUED_CANCEL_COPY : 'Take it back',
        icon: <Ban aria-hidden="true" size={16} />,
        onSelect: stay(() => void act('cancel', () => onCancel(record))),
      });
    if (showCopy)
      items.push({
        key: 'copy',
        label: 'Copy text',
        icon: <Copy aria-hidden="true" size={16} />,
        onSelect: stay(copy),
      });
    if (onCollapse !== undefined && !delivered)
      items.push({
        key: 'hide',
        label: 'Hide',
        hint: 'Fold it back to one line',
        icon: <ChevronUp aria-hidden="true" size={16} />,
        separatorBefore: items.length > 0,
        onSelect: () => onCollapse(record, false),
      });
    if (onDismiss !== undefined && !delivered && !stillGoes && !reply)
      items.push({
        key: 'dismiss',
        label: 'Dismiss',
        hint: 'Put it away on this device',
        icon: <X aria-hidden="true" size={16} />,
        separatorBefore: items.length > 0 && onCollapse === undefined,
        onSelect: () => onDismiss(record),
      });
  }

  const trigger =
    items.length === 0 ? null : (
      <LedgerMoreMenu busy={busy !== null} items={items} onOpenChange={setMenuOpen} triggerRef={triggerRef} />
    );

  const again = queueApi?.sendAgain;
  const failure =
    note?.asking === true ? (
      <div className="mx-panel mb-2 whitespace-pre-wrap break-words text-[11px] text-muted" role="status">
        {note.message}
      </div>
    ) : note?.result === 'error' ? (
      <div className="mx-panel mb-2 text-[11px] text-err" role="alert">
        {note.unsure === true
          ? ''
          : note.kind === 'cancel'
            ? 'Cancel did not go through — '
            : note.kind === 'edit'
              ? 'The edit was not saved — '
              : 'Enter was not pressed — '}
        {note.message ?? 'check this row before trying again.'}
      </div>
    ) : null;
  const panels = !enabled ? (
    note?.left === true ? (
      failure
    ) : null
  ) : (
    <>
      {again !== undefined && queueApi !== null && record.outbox?.refused === true && !reply ? (
        <KeptHerePanel
          onDrop={async () => await queueApi.cancel(record)}
          onSendAgain={async () => await again(record)}
          reason={record.outbox.reason}
        />
      ) : null}
      {onRetry !== undefined && isNotSent(record) ? (
        <NotSentPanel onSendAgain={async () => await onRetry(record, false)} record={record} />
      ) : null}
      {resendable && confirming ? (
        <div
          className="mx-panel mb-2 rounded-control border border-warn-border bg-warn-bg px-2 py-1.5 text-[11px] text-warn"
          data-ledger-retry-confirm=""
        >
          <p>{openRetry ? OPEN_RESEND_RISK_COPY : RESEND_RISK_COPY}</p>
          <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
            <Button
              busy={busy === 'retry'}
              busyLabel="Sending…"
              icon={<RotateCw size={16} aria-hidden="true" />}
              className="kt-btn kt-btn--sm shrink-0"
              data-variant="danger"
              disabled={busy !== null}
              onClick={() => void retry(true)}
              type="button"
            >
              Send again anyway
            </Button>
            <button className="kt-btn kt-btn--sm shrink-0" onClick={closeConfirm} ref={keepRef} type="button">
              {openRetry ? 'Keep waiting' : 'Not now'}
            </button>
          </div>
        </div>
      ) : null}
      {unbound ? (
        <p
          className="mx-panel mb-2 mt-0 border-t border-border-soft pt-1.5 text-[11px] text-muted"
          data-send-unbound=""
        >
          {UNBOUND_SEND_COPY}
        </p>
      ) : null}
      {editing && edit !== undefined ? (
        <div className="mx-panel mb-2" data-ledger-edit="">
          <Textarea
            aria-label="Edit message"
            className="w-full"
            onChange={event => setDraft(event.target.value)}
            readOnly={busy === 'edit'}
            rows={3}
            value={draft}
          />
          <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
            <Button
              busy={busy === 'edit'}
              busyLabel="Saving…"
              className="kt-btn kt-btn--sm shrink-0"
              data-ledger-edit-save=""
              disabled={busy !== null || draft.trim().length === 0}
              onClick={() => void saveEdit()}
              type="button"
            >
              Save
            </Button>
            <button className="kt-btn kt-btn--sm shrink-0" onClick={() => setEditing(false)} type="button">
              Keep as it was
            </button>
          </div>
        </div>
      ) : null}
      {busy !== null ? (
        <div className="mx-panel mb-2 text-[11px] text-muted" data-ledger-busy="" role="status">
          {BUSY_COPY[busy]}
        </div>
      ) : null}
      {copied === 'copied' ? (
        <div className="mx-panel mb-2 text-[11px] text-muted" role="status">
          Copied
        </div>
      ) : null}
      {copied === 'failed' ? (
        <div className="mx-panel mb-2 text-[11px] text-warn" role="status">
          Copy was blocked — select the text instead
        </div>
      ) : null}
      {result === 'accepted' ? (
        <div className="mx-panel mb-2 text-[11px] text-muted" role="status">
          Sending again — this row updates when the agent has it.
        </div>
      ) : null}
      {result === 'error' ? (
        <div className="mx-panel mb-2 text-[11px] text-err" role="alert">
          The retry did not go through — {outcome?.message ?? 'check this row before trying again.'}
        </div>
      ) : null}
      {note?.result === 'done' ? (
        <div className="mx-panel mb-2 text-[11px] text-muted" role="status">
          {note.kind === 'cancel'
            ? 'Cancel sent — this row updates once the agent’s screen has been checked.'
            : note.kind === 'edit'
              ? 'Saved — it waits with its new words.'
              : 'Enter pressed — this row updates when the agent has it.'}
        </div>
      ) : null}
      {failure}
    </>
  );

  return { trigger, panels };
}
