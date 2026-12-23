import {
  applyFormat,
  asLocationError,
  ComposerDraftProvider,
  type ComposerEnterKeyPreference,
  composerEnterAction,
  ContextRing,
  continueList,
  daemonOfClient,
  type DraftEdit,
  findReferences,
  type FormatCommand,
  formatLocationBlock,
  formatShortcut,
  insideCodeBlock,
  LiveMarkdownEditor,
  type LocationDraft,
  Markdown,
  PanelSlot,
  useSlotHasPanels,
  type ReferenceSurface,
  registerComposerQuoteTarget,
  type FilesFirst,
  shiftedComposerEnterAction,
  useLocationShareHost,
  useMdComposePref,
  useReferenceSurface,
} from '@ferretry/app';
import {
  Button,
  escapeCloses,
  ImageViewer,
  readInputModality,
  Spinner,
  useInputModality,
  useKeyboardOpen,
  type ViewerImage,
} from '@ferretry/app/ui';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { ArrowUp, Plus, Zap } from 'lucide-react';
import { type ReactNode, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { type ComposerAccount, type ComposerToolsProps, transformTextIndex } from '../../contract/index.ts';
import { useOptionalConversationClient } from '../client.ts';
import { useAppDraftNote } from './app-draft-note.tsx';
import { uploadAttachment as uploadFerretAttachment } from './attachment-upload.ts';
import { formatAttachmentSize } from './attachments.ts';
import { type ComposerApi, composerApi } from './composer-api.ts';
import { addMenuActions, ComposerAddMenu } from './composer-add-menu.tsx';
import { isEndPanel, isStatusPanel } from './composer-status-panels.ts';
import { type ComposerAttachmentUploader, useComposerAttachments } from './composer-attachments.ts';
import { ComposerAttachContext } from './composer-attach.tsx';
import {
  type ComposerField,
  type ComposerFieldKeyEvent,
  type ComposerSuggestionSwitches,
  DEFAULT_COMPOSER_SUGGESTIONS,
  useComposerAutocomplete,
} from './composer-autocomplete.ts';
import { ComposerLocationChip } from './composer-location-chip.tsx';
import { ComposerAutocompletePopover } from './composer-autocomplete-popover.tsx';
import { type ComposerHarnessFact, createComposerAutocompleteProviders } from './composer-autocomplete-providers.ts';
import { useComposerDockLayout } from './composer-dock-layout.ts';
import { ComposerFormatToolbar } from './composer-format-toolbar.tsx';
import { useComposerHostWarmup } from './composer-host-warmup.ts';
import { type ComposerReferenceCatalogs, HOSTED_REFERENCE_PREFIXES } from './composer-reference-catalogs.ts';
import { useSharedComposerItems } from './composer-shared-items.ts';
import { initialVimState, normalVimState, type VimState, vimReduce } from './composer-vim.ts';
import { type DaemonDraftStore, documentDraftStore } from './drafts.ts';
import { OccupiedComposerNotice } from './occupied-composer-notice.tsx';
import { draftResolved, draftStuckLine, occupiedDraftOf } from './occupied-draft.ts';
import { type PendingAttachment, PendingAttachmentStrip } from './pending-attachments.tsx';
import {
  canSubmitComposer,
  carrierDelivery,
  type DaemonConnection,
  daemonConnection,
  type DaemonFerretScope,
  daemonFerretKey,
  DaemonCallError,
  daemonFerretScope,
  type FerretContext,
  REINSERT_TRANSCRIPTION_EVENT,
  referencesOf,
  reinsertTranscriptionText,
} from './seam.ts';
import type { WorkSearchPort } from '../search/work-search.ts';
import {
  giveWordsBack,
  holdWords,
  recoverHeldWords,
  type SendEnd,
  startSend,
  waitingMessages,
} from './instant-send.ts';
import type { OutboxFile } from './send-outbox.ts';
import { useSendOutbox } from './send-outbox-wiring.ts';
import { useSavedDraft } from './use-saved-draft.ts';
import { useShownBox } from './use-shown-box.ts';
import { STILL_UNCONFIRMED_LINE, type UnconfirmedAction, unconfirmedSendOf } from './unconfirmed-send.ts';
import { UnconfirmedSendNotice } from './unconfirmed-send-notice.tsx';
import { type SharedDraftSendMark, sharedDraftTypingHint, useSharedDraft } from './use-shared-draft.ts';

/** The batch of files an answer sends first, frozen when first tried and kept for the item until the machine has answered it for good. */
interface FilesFirstBatch {
  readonly id: string;
  readonly message: string;
  readonly attachmentIds: readonly string[];
  readonly localIds: readonly string[];
  readonly files: readonly OutboxFile[];
}
const pendingFilesFirst = new Map<string, FilesFirstBatch>();
const FILES_FIRST_STORE = 'fy.files-first.v1';
/** The record of a batch survives a reload: only its id and the ready files are kept (the device outbox holds the rest under the same id). */
const readFilesFirst = (key: string): FilesFirstBatch | undefined => {
  try {
    const all = JSON.parse(globalThis.localStorage?.getItem(FILES_FIRST_STORE) ?? '{}') as Record<string, unknown>;
    const row = all[key] as { id?: unknown; message?: unknown; attachmentIds?: unknown } | undefined;
    if (typeof row?.id !== 'string' || typeof row.message !== 'string' || !Array.isArray(row.attachmentIds))
      return undefined;
    return {
      id: row.id,
      message: row.message,
      attachmentIds: row.attachmentIds.filter((entry): entry is string => typeof entry === 'string'),
      localIds: [],
      files: [],
    };
  } catch {
    return undefined;
  }
};
const writeFilesFirst = (key: string, batch: FilesFirstBatch | undefined): void => {
  try {
    const all = JSON.parse(globalThis.localStorage?.getItem(FILES_FIRST_STORE) ?? '{}') as Record<string, unknown>;
    if (batch === undefined) delete all[key];
    else all[key] = { id: batch.id, message: batch.message, attachmentIds: batch.attachmentIds };
    globalThis.localStorage?.setItem(FILES_FIRST_STORE, JSON.stringify(all));
  } catch {
    // This device keeps no record: the batch lives in this tab only.
  }
};
/** Whether a batch of this daemon+ferret is unresolved (any item): in this tab, or recorded on this device. */
const holdsFilesFirst = (scopeKey: string): boolean => {
  for (const key of pendingFilesFirst.keys()) if (key.startsWith(`${scopeKey}\u0000`)) return true;
  try {
    const all = JSON.parse(globalThis.localStorage?.getItem(FILES_FIRST_STORE) ?? '{}') as Record<string, unknown>;
    return Object.keys(all).some(key => key.startsWith(`${scopeKey}\u0000`));
  } catch {
    return false;
  }
};
/** The owner's own override: every record of this daemon+ferret goes, held or not. */
const releaseFilesFirst = (scopeKey: string): void => {
  for (const key of [...pendingFilesFirst.keys()]) if (key.startsWith(`${scopeKey}\u0000`)) forgetFilesFirst(key);
  try {
    const all = JSON.parse(globalThis.localStorage?.getItem(FILES_FIRST_STORE) ?? '{}') as Record<string, unknown>;
    for (const key of Object.keys(all)) if (key.startsWith(`${scopeKey}\u0000`)) forgetFilesFirst(key);
  } catch {
    // Nothing readable: nothing to release.
  }
};
const forgetFilesFirst = (key: string): void => {
  pendingFilesFirst.delete(key);
  writeFilesFirst(key, undefined);
};

interface SendFailure {
  readonly text: string;
  /** A carrier outage: the line changes once the machine answers again. */
  readonly outage: boolean;
  /**
   * What the line says once the machine answers again; absent means it goes away.
   *
   * A send whose fate is unknown keeps a line after recovery ON PURPOSE. Reconnecting takes well under a
   * second now, so a warning that vanished on recovery left the draft in the box, Send enabled and
   * nothing said, beside a message the daemon may already have — one press from a duplicate (#507).
   */
  readonly recovered?: string;
}

/**
 * What a failed send says. A carrier outage never shows the walk's long sentence, and it says "send it
 * again" ONLY when nothing of the request provably left this browser: a send that died after leaving may
 * already be with the daemon, and a resend under a new id would apply it twice — the transcript's send
 * row settles that one, retrying under the original id only what it proves absent.
 */
const sendFailure = (cause: unknown): SendFailure => {
  const delivery = carrierDelivery(cause);
  if (delivery === 'unsent')
    return { text: 'Not sent — the connection dropped. Your message is still here; send it again.', outage: true };
  if (delivery === 'unknown')
    return {
      text: 'Connection dropped while sending — checking whether it arrived. Don’t send it again; it will show in the transcript.',
      outage: true,
      recovered: 'Back online — check the transcript before sending again; this message may already be there.',
    };
  return { text: cause instanceof Error ? cause.message : 'Message could not be sent', outage: false };
};

/**
 * The client of a composer drawn outside a Conversation surface (a suite that hands it its calls): every call it would
 * make is refused in words, so nothing it draws needs a daemon to exist.
 */
const UNCONNECTED: PluginClient = {
  call: async route => {
    throw new Error(`This composer is not connected to a daemon (${route}).`);
  },
  subscribe: () => () => undefined,
};

/** What a finished send tells its host: the owner's words, the queue id it went under, and what the transport did. */
export interface ComposerSent {
  readonly words: string;
  readonly sendId?: string | undefined;
  readonly disposition?: string | undefined;
}

export interface ComposerProps {
  /** The ferret this composer writes to. */
  readonly ferretId: string;
  /**
   * The daemon the ferret is on. Absent is the daemon the half's client was built for (`useConversationDaemon`), which
   * is every production composer; a suite gives one.
   */
  readonly daemon?: DaemonConnection;
  /**
   * The composer's calls. Absent is {@link composerApi} over the half's client. A host hands in its own to change what
   * a send carries (the "re:" chips of an Agenda reply, `withReferencePrefix`), or a suite a fake; `resolveComposerDraft`
   * lets a person send or clear text stuck in the agent's own box, and `submitSend`, `cancelSend` and `retrySend`
   * finish a message the agent never showed as typed.
   */
  readonly api?: ComposerApi;
  readonly busy?: boolean;
  readonly disabled?: boolean;
  /** Send is allowed with an empty box: the host's send needs no words (a form card whose fields carry the answer). */
  readonly allowEmptySend?: boolean;
  /**
   * Send answers a FORM CARD, not the chat: the press runs this, from that press and no later, and nothing is sent as a
   * message (no outbox entry, no wait on the shared draft), so it can never be replayed as chat or reach another item. It
   * may throw the one sentence the box shows. The host empties the box itself when the answer goes.
   */
  readonly onFormSend?: (() => void) | undefined;
  /** A count the host bumps when the thing an error was about changed: the error line goes away with it. */
  readonly clearErrorOn?: number;
  readonly placeholder?: string;
  readonly draftStore?: DaemonDraftStore;
  /**
   * The agenda item whose own draft this composer holds (an Inbox card). Absent is the ferret's chat: the same words
   * on that ferret's chat box on every device, never under a card.
   */
  readonly draftSlot?: string;
  /** Told when a send went: what the owner wrote and what the transport made of it (see {@link ComposerSent}). */
  readonly onSent?: (sent: ComposerSent) => void;
  /**
   * Told the moment a send STARTS — the press has been accepted, nothing has been awaited yet. A host that
   * must tell "the reply to this message" from earlier turns (Auto-read replies) needs this instant, not
   * the one `onSent` reports after the request has come back.
   */
  readonly onSending?: () => void;
  /** Told when a send that `onSending` announced did not go (its request failed): nothing is waiting on a reply to it. */
  readonly onSendFailed?: () => void;
  /**
   * Words to put back in the box, once: a reply the owner took back (Inbox Undo). They go in front of anything
   * already there, unless the box already holds them. `onRestored` fires when they are in, so the host can stop
   * offering them.
   */
  readonly restore?: string | undefined;
  readonly onRestored?: (() => void) | undefined;
  /** Escape in the composer, when no completion list or Vim mode used it: set while an agenda item is open, to go back. */
  readonly onEscape?: () => void;
  /** Told the draft's text whenever it changes — the agenda sends it along as the note of an option picked outside the composer. */
  readonly onDraftChange?: (text: string) => void;
  /** A new value empties the draft: the text was used by an answer sent from outside the composer. */
  readonly clearSignal?: number;
  /**
   * The machine answers right now (its connection health reads `connected`). A send that failed on an
   * outage stops saying so the moment this turns true.
   */
  readonly connectionLive?: boolean;
  /** Phone chrome. The host already knows its presentation; the composer does
   * not re-derive it, it only picks the growth ceiling from it. */
  readonly compact?: boolean;
  /** Whether "+" offers "Take photo". Defaults to touch-first devices, the ones with a camera hand-off. */
  readonly offerCamera?: boolean | undefined;
  /** Browser-local bare Enter behaviour. null uses this device’s default. */
  readonly enterKeyPreference?: ComposerEnterKeyPreference | null;
  /** Browser-local return-key behaviour on a phone or other touch-first device. null = new line. */
  readonly phoneEnterKeyPreference?: ComposerEnterKeyPreference | null;
  /**
   * The conversation on screen, oldest first: handed to the `composer.tools` panels (Voice's dictation clean-up reads
   * it for names and terms).
   */
  readonly readConversation?: () => readonly string[];
  /**
   * The ferret's reference catalogs as the host already reads them (`useComposerReferenceCatalogs`: the `&`, `!`, `/`
   * and `$` prefixes, shared with the transcript's reference proof). Absent, the menus read the catalogs themselves.
   */
  readonly referenceCatalogs?: ComposerReferenceCatalogs & { readonly settled: () => Promise<void> | undefined };
  /**
   * The ferret's harness, read from the ferret itself: how a picked skill is invoked (`/name` on Claude, `$name` on
   * Codex) and which built-in commands the `/` menu offers. Absent, a menu offers what every harness accepts.
   */
  readonly harness?: ComposerHarnessFact;
  /** The daemon's work search; absent on a machine that cannot search, which keeps both menus local-only. */
  readonly autocompleteWorkSearch?: WorkSearchPort;
  /** Project id to name for the cards that search finds. */
  readonly autocompleteProjectNames?: ReadonlyMap<string, string>;
  /** Which suggestion families this reader still wants offered. Absent means all
   *  of them. Suppression is menus only — every reference still parses here. */
  readonly suggestions?: ComposerSuggestionSwitches;
  /** Modal editing over the native textarea. Off is the default and the whole
   *  arbitration below collapses to today's behaviour when it is off. */
  readonly vimMode?: boolean;
  /** Uploads one attached file to this ferret. Absent means the composer uploads through the half's client. */
  readonly uploadAttachment?: ComposerAttachmentUploader;
  /** Readouts the host draws at the start of the status line. */
  readonly statusSlot?: ReactNode;
  /** How much of the context window the ferret has used; absent while the window or the size is unknown. */
  readonly context?: FerretContext;
  /** Whether the harness is compacting right now: the ring shows that instead of a size about to be wrong. */
  readonly compacting?: boolean;
  /** Where a tap on the context ring goes (Info › Usage). */
  readonly onOpenContext?: () => void;
  /**
   * This composer belongs to no chat: a host takes its words (the send-back box under a card). It keeps the
   * chat composer's whole editing surface, and none of what is the chat's alone: no draft shared with the
   * owner's other devices, no device outbox, no quote target, no `composer.tools` panels. Its send is the host's own,
   * so a failed one throws the sentence the box shows, and its draft is the host's `draftStore`.
   */
  readonly detached?: DetachedComposer;
  /** The account this ferret runs on, handed to the `composer.tools` panels (Usage reads its quota from it). */
  readonly account?: ComposerAccount;
  /** Focus the field when the composer first appears: a box opened by a press is there to be typed in. */
  readonly autoFocus?: boolean;
}

/** What a host says about a detached composer. */
interface DetachedComposer {
  /** What the send button says and does: "Send back", where the chat says "Send". */
  readonly sendLabel: string;
  /** Whether files may be added (the plus, a drop, a paste); the host's `uploadAttachment` takes them. */
  readonly attachable: boolean;
  /** How many files one send takes; more are left out when they are added. */
  readonly maxAttachments?: number;
}

/**
 * AUTO-GROW CEILINGS, ported from kteam `ui/src/components/Composer.tsx`.
 *
 * A composer that does not grow is a composer that hides what you typed: the
 * shipped box was one 44px row with `overflow` on the textarea, so line two of
 * a draft was sliced by the actions row at both viewports (measured 2026-08-04).
 * Growth is capped for the opposite reason — a pasted essay must not swallow
 * the conversation it is about.
 *
 * THE PHONE COMPOSER'S BUTTONS ARE LAID OUT AS THE READER CHOSE (Settings › Composer › Button
 * layout, `lib/composer-dock-layout.ts`): stacked in a column on each side by default, so nothing
 * moves on focus or as typing starts (owner, 2026-11-02, !A237); one row on each side; or auto,
 * a row while empty and stacked once there is a draft. The field takes the width between —
 * `[data-composer-layout='phone']` in session-screens.css.
 * It grows as the owner types, to ten lines at rest, and while the keyboard is up its
 * ceiling drops to six: with ~430px of visible viewport the turn being answered has to stay
 * readable above the box (the status line also steps aside then; see
 * `.fy-composer-status-chrome`).
 */
/** A chosen document, read in the browser's own tab from the local file — it has not been fetched from anywhere. */
const openLocalFile = (file: File): void => {
  const url = URL.createObjectURL(file);
  window.open(url, '_blank', 'noopener,noreferrer');
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
};

const MAX_TEXTAREA_PX = 148;
const COMPACT_MAX_TEXTAREA_PX = 240;
const COMPACT_KEYBOARD_MAX_TEXTAREA_PX = 144;
/** ONE LINE at rest, the same 22px `.fy-composer textarea` declares — stated here so the two cannot
 *  drift. The touch target is the row around it (36px controls plus its padding, 44px tall), not the
 *  bare line, which is what lets an idle composer be a single compact line. */
const MIN_TEXTAREA_PX = 22;

/**
 * The compact reference strip — every reference-shaped token in the draft, in
 * the order it was typed, each one rendered through the SHARED renderer.
 *
 * The shared Markdown renderer has no compact mode, so this is the safe reading
 * of "compact inline references": the caret-aligned paint layer is untouched
 * (it is lossless by contract and must stay that way), and the compaction lives
 * beside the editor instead of inside it.
 *
 * Each chip is `<Markdown>` over exactly the token's own bytes, which is why
 * there is no second grammar and no second resolver here: whether a chip is a
 * link or plain text IS the proof gate's answer, decided by the same code that
 * decides it in the transcript. An unproved token therefore reads as prose in
 * the strip too, which is the honest state rather than a broken chip.
 *
 * DUPLICATES ARE KEPT, deliberately. Two `@src/api.ts` tokens are two things a
 * reader may want to remove separately, and collapsing them would make the
 * remove button ambiguous about which bytes it deletes.
 */
function ComposerReferenceStrip({
  draft,
  onRemove,
  surface,
}: {
  readonly draft: string;
  readonly onRemove: (start: number, end: number) => void;
  readonly surface: ReferenceSurface;
}) {
  const references = useMemo(() => findReferences(draft), [draft]);
  if (references.length === 0) return null;
  return (
    <fieldset
      aria-label="References in this message"
      className="m-0 mb-1 flex min-w-0 flex-wrap items-center gap-1 border-0 p-0"
      data-composer-reference-strip=""
    >
      {references.map(reference => (
        <div
          className="inline-flex min-h-[44px] max-w-full items-center gap-1 rounded-badge border border-border-soft bg-surface-2 py-px pl-2 pr-px text-2xs"
          data-composer-reference={reference.raw}
          key={`${reference.start}:${reference.raw}`}
        >
          {/* A div, not a span: the shared renderer emits block content, and a
              paragraph inside an inline element is markup the browser repairs
              by moving it somewhere the reader did not put it. */}
          <div className="mono min-w-0 truncate [&_p]:m-0 [&_p]:inline">
            <Markdown text={reference.raw} {...surface} />
          </div>
          <button
            aria-label={`Remove ${reference.raw} from this message`}
            // A REAL 44px box, not an overflowing pseudo-element. The first
            // version expanded the hit area with `-inset-[11px]`, which reached
            // 11px into the neighbouring chip: two adjacent removals then
            // shared a strip of pixels, and which one a thumb got was decided by
            // paint order rather than by aim. The glyph stays 22px; the box that
            // owns the touch is its own.
            className="flex h-[44px] w-[44px] shrink-0 items-center justify-center rounded-badge text-base text-faint hover:bg-surface hover:text-fg"
            onClick={() => onRemove(reference.start, reference.end)}
            title={`Remove ${reference.raw}`}
            type="button"
          >
            ×
          </button>
        </div>
      ))}
    </fieldset>
  );
}

/** The daemon's words for a message that waits behind the running turn rather than arriving now. */
const isQueuedDisposition = (disposition: unknown): boolean =>
  disposition === 'queued' || disposition === 'queued-for-revive';

/** Does a drag or a drop carry files, rather than text or a link? */
const hasFiles = (transfer: Pick<DataTransfer, 'types'> | null): boolean =>
  transfer !== null && Array.from(transfer.types).includes('Files');

/** The selection half of the field: a textarea has it, and so does the live editor's handle. */
interface ComposerFieldSelection {
  readonly selectionStart: number;
  readonly selectionEnd: number;
  focus(): void;
}

/** A key on the field, from the textarea or the live editor: the slice the arbitration reads. */
interface ComposerKeyEvent extends ComposerFieldKeyEvent {
  readonly code?: string;
  readonly shiftKey: boolean;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
  readonly altKey: boolean;
  readonly currentTarget?: ComposerFieldSelection;
}

/** How this platform spells the shortcut modifier in a tooltip. */
const shortcutModifier = (): string => (/Mac|iPhone|iPad/u.test(globalThis.navigator?.platform ?? '') ? '⌘' : 'Ctrl+');

/** The composer's own name for a Vim mode, in words rather than in colour. */
const VIM_MODE_LABEL: Record<VimState['mode'], string> = { insert: 'Insert', normal: 'Normal' };

/** Why Send is held by the files on the tray, in the person's words; null when nothing holds it. */
export function attachmentHoldNotice(
  uploading: boolean,
  failed: readonly PendingAttachment[],
): { readonly failed: boolean; readonly text: string } | null {
  if (failed.length > 0) {
    const which = failed.length === 1 ? (failed[0]?.file.name ?? 'A file') : `${failed.length} files`;
    const them = failed.length === 1 ? 'it' : 'them';
    return {
      failed: true,
      text: `${which} did not upload, so this message is not sent yet. Retry or remove ${them} first.`,
    };
  }
  return uploading
    ? { failed: false, text: 'Waiting for your files to finish uploading — Send is ready once they have.' }
    : null;
}

/**
 * A single composer surface. Draft persistence is scoped by the daemon the half's client is for and the ferret, and
 * every call goes through that client: no bundled origin, token, or singleton daemon exists here.
 */
export function Composer({
  daemon: daemonProp,
  ferretId,
  api: apiProp,
  busy = false,
  disabled = false,
  allowEmptySend = false,
  onFormSend,
  clearErrorOn,
  placeholder: placeholderProp,
  draftStore = documentDraftStore,
  draftSlot,
  account,
  onSent,
  onSending,
  onSendFailed,
  restore,
  onRestored,
  onEscape,
  onDraftChange,
  clearSignal = 0,
  connectionLive = false,
  compact = false,
  offerCamera,
  enterKeyPreference = null,
  phoneEnterKeyPreference = null,
  readConversation,
  referenceCatalogs,
  harness,
  autocompleteWorkSearch,
  autocompleteProjectNames,
  suggestions,
  vimMode = false,
  uploadAttachment,
  statusSlot,
  context,
  compacting,
  onOpenContext,
  detached,
  autoFocus = false,
}: ComposerProps) {
  const client = useOptionalConversationClient() ?? UNCONNECTED;
  const clientDaemon = daemonOfClient(client);
  // A daemon is its id, not the object that names it: the chat page builds a fresh `daemonConnection(...)` every render,
  // and a scope rebuilt from it each time forgot every send and reloaded the sent words.
  const daemonId = daemonProp?.daemonId ?? clientDaemon ?? '';
  const daemon = useMemo(() => daemonConnection(daemonId), [daemonId]);
  const ownApi = useMemo(() => composerApi(client), [client]);
  const api = apiProp ?? ownApi;
  const isDetached = detached !== undefined;
  const canAttach = detached?.attachable ?? true;
  const scope = useMemo(() => daemonFerretScope(daemon, ferretId, draftSlot), [daemon, ferretId, draftSlot]);
  const uploader = useMemo<ComposerAttachmentUploader>(
    () => uploadAttachment ?? (file => uploadFerretAttachment(client, scope, file)),
    [client, scope, uploadAttachment],
  );
  const deviceOutbox = useSendOutbox();
  // A detached send is the host's own: parked in the device outbox it would be sent again later as a chat message.
  const outbox = isDetached ? null : deviceOutbox;
  // Beside a device outbox a file can wait for the connection: it goes up with the message, later.
  const attachments = useComposerAttachments(uploader, daemonFerretKey(scope), undefined, outbox !== null);
  // A detached composer that takes no files ignores a paste, a drop and a picked file alike.
  const addFiles = (files: readonly File[]): void => {
    if (!canAttach) return;
    const room = Math.max(0, (detached?.maxAttachments ?? Number.POSITIVE_INFINITY) - attachments.entries.length);
    attachments.add(files.slice(0, room));
  };
  const fileInput = useRef<HTMLInputElement | null>(null);
  const photoInput = useRef<HTMLInputElement | null>(null);
  const [dropping, setDropping] = useState(false);
  const locationHost = useLocationShareHost();
  const [location, setLocation] = useState<LocationDraft | null>(null);
  const [plusOpen, setPlusOpen] = useState(false);
  const plusButton = useRef<HTMLButtonElement | null>(null);
  const cameraInput = useRef<HTMLInputElement | null>(null);
  /** The tray chip whose picture is open full screen, by its local id. */
  const [viewing, setViewing] = useState<string | null>(null);
  const locating = useRef(0);
  /**
   * The draft is TAGGED with the session it belongs to, and read back through
   * that tag.
   *
   * State cannot be reset from an effect without the render in between: the
   * effect that reloads a draft on a scope change runs AFTER the commit, so a
   * plain `useState` paints one frame of the previous session's words in the
   * new session's textarea. Deriving the value from the tag makes that frame
   * unrepresentable — a mismatched tag reads this scope's own stored draft —
   * and the effect below then settles the state for every render after it.
   */
  const scopeKey = daemonFerretKey(scope);
  /** The session showing now — what a send finishing after a switch is checked against. */
  const scopeKeyNow = useRef(scopeKey);
  scopeKeyNow.current = scopeKey;
  /** The words the last press took out of the box, until the box has emptied: a second press on them sends nothing. */
  const sentFrom = useRef<string | null>(null);
  const [draftState, setDraftState] = useState(() => ({ key: scopeKey, text: draftStore.load(scope) }));
  const draft = draftState.key === scopeKey ? draftState.text : draftStore.load(scope);
  if (sentFrom.current !== null && sentFrom.current !== draft) sentFrom.current = null;
  const setDraft = useCallback((text: string) => setDraftState({ key: daemonFerretKey(scope), text }), [scope]);
  const [sending, setSending] = useState(false);
  /** A press that ended a composition, waiting for the render that holds the word it read (`submit`). */
  const [resubmit, setResubmit] = useState<{ readonly interrupt: boolean } | null>(null);
  const [error, setError] = useState<SendFailure | null>(null);
  /** The person's own unsent text the agent's box held when this send was refused, and the last tap's fate. */
  const [occupied, setOccupied] = useState<{
    readonly draft: string;
    readonly busy: boolean;
    readonly failure?: string;
  } | null>(null);
  /** This composer's send that was typed into the agent's box and never shown there, and the last tap's fate. */
  const [unconfirmed, setUnconfirmed] = useState<{
    readonly sendId: string;
    readonly busy: boolean;
    readonly failure?: string;
  } | null>(null);
  // Once the machine answers again an outage line is cleared — or, for a send that may already have
  // arrived, replaced by one that points at the transcript, whose send row settles it under the original id.
  useEffect(() => {
    if (!connectionLive || error?.outage !== true) return;
    setError(error.recovered === undefined ? null : { text: error.recovered, outage: false });
  }, [connectionLive, error]);
  const submitLock = useRef(false);
  /** The scope whose held files message the last blocked Send already named: the next press goes anyway. */
  const fenceWarned = useRef<string | null>(null);
  const fieldId = useId();
  // A reader preference, not daemon data: it changes only how this browser
  // edits a draft, so a daemon switch must not change the editor chrome.
  const editorStyle = useMdComposePref();
  /** How the phone composer lays out its buttons (Settings › Composer › Button layout). */
  const dockLayout = useComposerDockLayout();
  /** Markdown (Notion-style) and Rich text both edit through the live editor; Plain is a textarea. */
  const formatting = editorStyle !== 'off';
  const rich = editorStyle === 'rich';
  const references = useReferenceSurface();
  /** The field every editing path reads and writes: the textarea, or the live editor's handle. */
  const inputRef = useRef<(ComposerField & ComposerFieldSelection) | null>(null);
  /** The Plain textarea itself, whose height the composer measures. */
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  /** The editable element, for the dictation shortcut's focus check. */
  const elementRef = useRef<HTMLElement | null>(null);
  const setField = useCallback((field: (ComposerField & ComposerFieldSelection) | null) => {
    inputRef.current = field;
  }, []);
  // Read as four booleans rather than as one object BECAUSE providers are
  // rebuilt from these: a host that passed a fresh literal every render would
  // otherwise abort and re-issue the open list's request on every keystroke.
  // Absent is the shipped default — the `@` ladder — exactly as the stored preference is.
  const { mentionSuggestions, ladderSuggestions, directReferenceSuggestions, skillSuggestions } =
    suggestions ?? DEFAULT_COMPOSER_SUGGESTIONS;
  // A host that reads the reference catalogs itself (the chat page, which proves the transcript's references from the
  // same arrays) owns those prefixes; a host that does not is a standalone composer whose providers read them.
  const hosted = referenceCatalogs !== undefined;
  // "Include agent tasks" in the `&` menu: a menu-only choice, off at rest, read live by the providers.
  const [includeAgentTasks, setIncludeAgentTasks] = useState(false);
  const includeAgentTasksRef = useRef(includeAgentTasks);
  includeAgentTasksRef.current = includeAgentTasks;
  const hostRef = useRef({
    catalogs: referenceCatalogs,
    workSearch: autocompleteWorkSearch,
    projectNames: autocompleteProjectNames,
  });
  hostRef.current = {
    catalogs: referenceCatalogs,
    workSearch: autocompleteWorkSearch,
    projectNames: autocompleteProjectNames,
  };
  /**
   * THE COMMIT HANDSHAKE, owned by `useComposerHostWarmup`.
   *
   * A host answer is only readable one commit after its promise settles, so the
   * providers below wait for a COMMIT rather than for a microtask. The reason
   * that matters, and the unmount fence that keeps the wait total, are in that
   * module.
   */
  const { warmup: hostWarmup } = useComposerHostWarmup(() => hostRef.current.catalogs?.settled);
  const autocompleteProviders = useMemo(
    () =>
      createComposerAutocompleteProviders({
        daemon,
        scope,
        client,
        suggestions: { mentionSuggestions, ladderSuggestions, directReferenceSuggestions, skillSuggestions },
        ...(harness === undefined ? {} : { harness }),
        // THE GETTERS READ THE LIVE PROP through a ref rather than closing over one render's value: the first menu
        // of every ferret opens while the page's one read is still in flight, and a getter installed only "once the
        // value arrived" would offer an invented empty list there.
        ...(hosted
          ? {
              getCatalog: prefix => hostRef.current.catalogs?.entries[prefix],
              waitForCatalog: hostWarmup,
              hostedPrefixes: HOSTED_REFERENCE_PREFIXES,
            }
          : {}),
        getIncludeAgentTasks: () => includeAgentTasksRef.current,
        getWorkSearch: () => hostRef.current.workSearch,
        getProjectNames: () => hostRef.current.projectNames,
      }),
    // The host VALUES are deliberately absent from this list: they are read
    // through the ref above, so a settled catalog publishes itself through the
    // providers' own `snapshotKey` instead of rebuilding every provider and
    // aborting an open list mid-request. Only identity and policy rebuild.
    [
      client,
      daemon,
      directReferenceSuggestions,
      harness,
      hostWarmup,
      hosted,
      ladderSuggestions,
      mentionSuggestions,
      scope,
      skillSuggestions,
    ],
  );
  const autocomplete = useComposerAutocomplete({
    value: draft,
    onValueChange: setDraft,
    inputRef,
    providers: autocompleteProviders,
    disabled: disabled || sending,
  });
  const [vim, setVim] = useState<VimState>(initialVimState);
  // A composition is a STATE, not a key. `isComposing` on the event covers the
  // keystrokes the IME reports, and this covers the window between them, which
  // is where a menu would otherwise open over the candidate list.
  const composing = useRef(false);
  const pendingSelection = useRef<{ readonly value: string; readonly start: number; readonly end: number } | null>(
    null,
  );
  /**
   * The same draft on every one of the owner's devices with this session open (`hooks/use-shared-draft.ts`).
   * Another device's edit moves this caret the way the edit moved the text, so typing here is never
   * thrown to the end by somebody typing there.
   */
  const shared = useSharedDraft({
    client,
    scope,
    // A detached draft is the host's own: nothing of it may reach the ferret's draft on any device.
    enabled: !isDetached,
    text: draft,
    setText: setDraft,
    onRemote: (op, next) => {
      const input = inputRef.current;
      if (input === null) return;
      pendingSelection.current = {
        value: next,
        start: transformTextIndex(input.selectionStart, op),
        end: transformTextIndex(input.selectionEnd, op),
      };
    },
  });
  const typingHint = sharedDraftTypingHint(shared.typing);
  /** The files and place, shared the same way: this device's, the others', and their uploads in progress. */
  const sharedItems = useSharedComposerItems({ client, scope, shared, attachments, location, setLocation });
  const keyboardOpen = useKeyboardOpen();
  const inputModality = useInputModality();
  const bareEnterAction = composerEnterAction(
    inputModality.enterSends ? enterKeyPreference : phoneEnterKeyPreference,
    inputModality.enterSends,
  );
  const maxTextareaPx = !compact
    ? MAX_TEXTAREA_PX
    : keyboardOpen
      ? COMPACT_KEYBOARD_MAX_TEXTAREA_PX
      : COMPACT_MAX_TEXTAREA_PX;

  // Measured BEFORE paint, so the box never flashes at the wrong height, and
  // reset to `auto` first because `scrollHeight` of an already-tall textarea
  // reports the height it was given rather than the height it needs — without
  // the reset the box can only ever grow.
  //
  // The ceiling is a dependency, not a constant read once: opening the keyboard
  // has to re-run this, or a draft that grew to four lines at rest keeps its
  // 160px through a 430px viewport. `overflowY` is only turned on AT the cap, so
  // a draft that fits never shows a scrollbar it does not need — which is the
  // whole difference between growing and clipping.
  //
  // Only the Plain textarea is measured: the live editor is a block that grows with its own content
  // up to the same ceiling, given as its `maxHeight`.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `formatting` is a re-measure trigger -- switching back to Plain mounts a fresh textarea
  useLayoutEffect(() => {
    const input = textareaRef.current;
    if (input === null) return;
    input.style.height = 'auto';
    const next = Math.min(maxTextareaPx, Math.max(MIN_TEXTAREA_PX, input.scrollHeight));
    input.style.height = `${next}px`;
    input.style.overflowY = input.scrollHeight > maxTextareaPx ? 'auto' : 'hidden';
  }, [draft, formatting, maxTextareaPx]);

  // The draft is read through a ref so registration survives every keystroke:
  // re-registering on each character would churn the quote registry for nothing.
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const holdsMore = useRef(false);
  const discardFilesNow = useRef<(item: string, force?: boolean) => Promise<'discarded' | 'unknown'>>(
    async () => 'discarded',
  );
  const sendFilesNow = useRef<(message: string, item: string) => Promise<FilesFirst>>(async () => ({ kind: 'none' }));
  // Every file the box shows, the ones another of the owner's devices put in it included.
  holdsMore.current = sharedItems.entries.length > 0 || location !== null;

  const appNote = useAppDraftNote(draft, setDraft);

  // Publish this composer as the quote target for its own (daemon, session).
  // Transcript quoting addresses a scope, never "whatever textarea is visible" —
  // two panes can belong to different daemons.
  useEffect(
    () =>
      isDetached
        ? undefined
        : registerComposerQuoteTarget({
            ...scope,
            draft: () => draftRef.current,
            holdsMore: () => holdsMore.current,
            sendFiles: (message, item) => sendFilesNow.current(message, item),
            discardFiles: (item, force) => discardFilesNow.current(item, force),
            replaceDraft: appNote.around(next => {
              // A quote or an "Add to chat" delivery is a reader who is about to
              // TYPE. Landing them in normal mode would answer their next letter
              // with a command, so every programmatic draft delivery returns to
              // insert — the same rule dictation follows below.
              setVim(initialVimState);
              // THE CARET GOES AFTER THE RENDER, as for every other programmatic edit.
              // Placed now it would land in the OLD draft: the live editor (Markdown and
              // Rich text) clamps it to the old text and keeps it there through the
              // repaint, so the reader's next word went in FRONT of the delivered
              // reference and welded onto it. A draft that does not change has no render
              // to wait for, so its caret goes now.
              const changed = next !== draftRef.current;
              if (changed) {
                pendingSelection.current = { value: next, start: next.length, end: next.length };
                setDraft(next);
              }
              const input = inputRef.current;
              if (input === null) return;
              input.focus();
              if (changed) return;
              // A detached or hidden textarea can refuse a selection; the draft is
              // unchanged either way, so the caret is a nicety rather than the contract.
              try {
                input.setSelectionRange(next.length, next.length);
              } catch {
                // Intentionally ignored — see above.
              }
            }),
          }),
    [scope, setDraft, isDetached, appNote.around],
  );

  useEffect(() => {
    if (autoFocus) inputRef.current?.focus();
  }, [autoFocus]);

  useEffect(() => {
    if (clearErrorOn !== undefined) setError(null);
  }, [clearErrorOn]);

  // `scope` already carries the daemon identity, so it changes whenever the daemon does; listing
  // daemon.daemonId as well only re-ran this redundantly.
  useEffect(() => {
    setDraft(draftStore.load(scope));
    setError(null);
    setOccupied(null);
    setUnconfirmed(null);
    // A mode is a property of an editing session, not of the browser tab: the
    // reader who arrives at another session has not asked for normal mode there.
    setVim(initialVimState);
  }, [draftStore, scope, setDraft]);

  // Words a closed tab held while their copy on this device was not yet safe come back into the box, once.
  useEffect(() => {
    let here = true;
    void waitingMessages(outbox, scope).then(waiting => {
      const recovered = here ? recoverHeldWords(draftStore, scope, waiting) : null;
      if (recovered !== null) setDraft(recovered);
    });
    return () => {
      here = false;
    };
  }, [draftStore, outbox, scope, setDraft]);

  // Turning the preference off must not leave a reader stranded in a mode whose
  // exit key is the one they no longer have.
  useEffect(() => {
    if (!vimMode) setVim(initialVimState);
  }, [vimMode]);

  // The caret half of a programmatic edit (Vim, list continuation, a removed chip,
  // an Add to chat or quote delivery), applied after the controlled value that
  // carries it has actually rendered. Setting it before that would place it in
  // the OLD text and the browser would clamp it somewhere else entirely.
  useLayoutEffect(() => {
    const pending = pendingSelection.current;
    const input = inputRef.current;
    if (pending === null || input === null || pending.value !== draft || input.value !== draft) return;
    pendingSelection.current = null;
    try {
      input.setSelectionRange(pending.start, pending.end);
    } catch {
      // A detached textarea can refuse a selection; the text still landed.
    }
    syncAutocompleteSelection.current({ start: pending.start, end: pending.end });
  }, [draft]);

  // Words put back from the transcription log land at the end of THIS composer's draft, when it is the visible one.
  const draftNow = useRef(draft);
  draftNow.current = draft;
  useShownBox(scope, draftNow, setDraft);
  useEffect(() => {
    const onReinsert = (event: Event): void => {
      const element = elementRef.current;
      if (element === null || element.closest('[aria-hidden="true"], [inert]') !== null || event.defaultPrevented)
        return;
      const text = reinsertTranscriptionText(event);
      if (text === undefined) return;
      const current = draftNow.current;
      setDraft(current === '' || /\s$/u.test(current) ? `${current}${text}` : `${current} ${text}`);
      event.preventDefault();
    };
    window.addEventListener(REINSERT_TRANSCRIPTION_EVENT, onReinsert);
    return () => window.removeEventListener(REINSERT_TRANSCRIPTION_EVENT, onReinsert);
  }, [setDraft]);

  const draftChange = useRef(onDraftChange);
  draftChange.current = onDraftChange;
  useEffect(() => {
    draftChange.current?.(draft);
  }, [draft]);
  const clearedAt = useRef(clearSignal);
  useEffect(() => {
    if (clearSignal === clearedAt.current) return;
    clearedAt.current = clearSignal;
    setDraft('');
    draftStore.clear(scope);
  }, [clearSignal, draftStore, scope, setDraft]);

  // Declared after the scope-change load above, so on a fresh mount the restored words land on top of the stored draft.
  useEffect(() => {
    if (restore === undefined || restore === '') return;
    const base = draftStore.load(scope);
    setDraft(base.includes(restore) ? base : base.trim() === '' ? restore : `${restore}\n\n${base}`);
    onRestored?.();
  }, [restore, draftStore, scope, setDraft, onRestored]);

  useSavedDraft(draftStore, scope, draft);

  // Every device's files, not only this one's: a send names what every screen shows.
  const attachmentIds = sharedItems.attachmentIds;
  const attachmentHold = attachmentHoldNotice(attachments.uploading, attachments.failed);
  // Files alone are a message: the send still carries a sentence, because the route requires one and
  // the agent should be told why a list of paths arrived.
  // A file still going up, or one that failed, holds the send: either way the message would leave without
  // a file the person attached, and "see the attached" would reach the agent with nothing attached.
  const canSubmit =
    !attachments.uploading &&
    attachments.failed.length === 0 &&
    (canSubmitComposer(draft, disabled, sending) ||
      (allowEmptySend && !disabled && !sending) ||
      (!isDetached &&
        (attachmentIds.length > 0 || attachments.deferred.length > 0 || location?.kind === 'ready') &&
        !disabled &&
        !sending));
  // `interrupt` (⌘/Ctrl+⇧+↵) is the ONLY way a send asks for `now` (it presses Escape on the agent's pane); never derived from the page's guess.
  /**
   * The words of a send leave the box as soon as the press is taken (see `holdWords` for the copy kept meanwhile). The
   * composer may show ANOTHER session by then: only the sent session's saved draft is let go. Otherwise exactly the sent
   * words leave the draft — on every device — and anything typed since stays.
   */
  const emptyBox = (mark: SharedDraftSendMark, sentScope: DaemonFerretScope, requestId?: string): void => {
    const left = shared.sent(mark, requestId);
    if (left === null || daemonFerretKey(sentScope) !== scopeKeyNow.current) {
      draftStore.clear(sentScope);
      return;
    }
    setRecalled(false);
    for (const provider of autocompleteProviders) provider.reset?.();
    attachments.clear();
    sharedItems.sent();
    locating.current += 1;
    setLocation(null);
    setDraft(left);
    // The next message starts as text, not as commands.
    setVim(initialVimState);
    if (left === '') draftStore.clear(sentScope);
  };

  /**
   * THE FILES OF THE BOX AS ONE ORDINARY MESSAGE, for the answer that has them with it: the same send as any message (so the ferret reads
   * the same "Attached files" lines), its words the caller's, the draft untouched. ONE lock for the whole act (the one an ordinary Send
   * takes). The batch is FROZEN the moment it is first tried — which files, which words, one bounded request id — and kept for the item
   * until the machine has given a definite answer: waiting for the connection, or typed but not yet shown, is a stop; the next press
   * (also after the page was closed and opened again, and also when the person took every chip out of the box) resumes THAT batch under
   * the SAME id before anything else, so the machine never hears it twice. Only the files of that batch leave the box, only from the box
   * they were sent from; files added meanwhile are theirs to send next.
   */
  /** The owner's own "Discard": the held message is cancelled under its id and the record goes; only then may an answer go. */
  discardFilesNow.current = async (item: string, force = false): Promise<'discarded' | 'unknown'> => {
    const key = `${daemonFerretKey(scope)}\u0000${item}`;
    const held = pendingFilesFirst.get(key) ?? readFilesFirst(key);
    if (held === undefined) return 'discarded';
    // "Send without waiting": the owner lets the record go though the machine cannot say; the files may then arrive twice.
    if (force) {
      await outbox?.cancel(held.id).catch(() => undefined);
      forgetFilesFirst(key);
      return 'discarded';
    }
    // Only a CONFIRMED cancel lets the record go: taken back before it left this device, or cancelled by the machine under that id. Anything
    // else (it left, and the machine will not or cannot say) keeps the record, and with it the block on answering.
    if ((await outbox?.cancel(held.id)) === 'cancelled') {
      forgetFilesFirst(key);
      return 'discarded';
    }
    try {
      if (api?.cancelSend === undefined) return 'unknown';
      await api.cancelSend(ferretId, held.id);
      forgetFilesFirst(key);
      return 'discarded';
    } catch {
      return 'unknown';
    }
  };

  sendFilesNow.current = async (message: string, item: string): Promise<FilesFirst> => {
    if (isDetached) return { kind: 'none' };
    const key = `${daemonFerretKey(scope)}\u0000${item}`;
    const pending = pendingFilesFirst.get(key) ?? readFilesFirst(key);
    if (pending === undefined) {
      if (location !== null || (attachmentIds.length === 0 && attachments.deferred.length === 0))
        return { kind: 'none' };
    }
    if (submitLock.current)
      return { kind: 'refused', words: 'Your message is on its way, so nothing was answered. Try again in a moment.' };
    if (pending === undefined && attachments.uploading)
      return {
        kind: 'refused',
        words: 'The files are still going up, so nothing was answered. Wait a moment, then answer.',
      };
    if (pending === undefined && attachments.failed.length > 0)
      return {
        kind: 'refused',
        words: 'A file did not go up, so nothing was answered. Take it out of the box or try it again, then answer.',
      };
    submitLock.current = true;
    const startedIn = scopeKeyNow.current;
    try {
      let batch = pending;
      if (batch !== undefined && pendingFilesFirst.get(key) === undefined) {
        // A record from before a reload: it is settled only through the device outbox, which holds the whole frozen body under that id.
        // Never rebuilt from the id alone: with no entry and no proof, it stays unresolved and no answer goes.
        await outbox?.load();
        if (outbox === null || !outbox.has(batch.id)) {
          // No entry on this device any more: the machine is asked under that id. "I know no such send" (404), or a cancel it confirms, ends the
          // record by itself; anything else leaves it unresolved, with the owner's way out (Discard, or "Send without waiting").
          try {
            if (api?.cancelSend !== undefined) await api.cancelSend(ferretId, batch.id);
            else throw new Error('the machine cannot be asked');
            forgetFilesFirst(key);
            return {
              kind: 'refused',
              words: 'The earlier files message was taken back. Press your answer again to send the files.',
            };
          } catch (cause) {
            if (cause instanceof DaemonCallError && cause.status === 404) {
              forgetFilesFirst(key);
              return {
                kind: 'refused',
                words: 'The machine knows no such files message. Press your answer again to send the files.',
              };
            }
          }
          return {
            kind: 'refused',
            held: true,
            words:
              'A files message from before cannot be confirmed any more, so nothing was answered. Discard it (the files stay in the box), send without waiting, or check the ferret first.',
          };
        }
        pendingFilesFirst.set(key, batch);
      }
      if (batch === undefined) {
        const held = attachments.deferred;
        batch = {
          id: `ff-${crypto.randomUUID()}`,
          message,
          attachmentIds: [...attachmentIds],
          localIds: held.map(entry => entry.localId),
          files: held.map(entry => ({ name: entry.file.name, type: entry.file.type, blob: entry.file })),
        };
        pendingFilesFirst.set(key, batch);
        writeFilesFirst(key, batch);
      }
      const started = startSend(
        { outbox, api, daemonId: daemon.daemonId, ferretId },
        {
          id: batch.id,
          message: batch.message,
          attachmentIds: batch.attachmentIds,
          files: batch.files,
          interrupt: false,
          references: referencesOf(api),
          clear: undefined,
        },
      );
      const end = await started.end;
      if (!end.ok) {
        // A definite refusal from the machine means nothing was sent, so the batch is let go; anything else (typed but not shown, a dropped
        // link) may have arrived, so it is KEPT and the next press asks for the same id again.
        const maybe =
          unconfirmedSendOf(end.cause) !== undefined ||
          !(end.cause instanceof DaemonCallError) ||
          end.cause.status >= 500;
        if (!maybe) forgetFilesFirst(key);
        return {
          kind: 'refused',
          held: maybe,
          words: `${maybe ? 'The files may already be with your ferret, so nothing was answered yet.' : 'The files did not go, so nothing was answered.'} ${sendFailure(end.cause).text}`,
        };
      }
      if (end.waiting === true) return { kind: 'waiting' };
      forgetFilesFirst(key);
      if (startedIn === scopeKeyNow.current) {
        if (batch.attachmentIds.length > 0) shared.changeItems({ remove: batch.attachmentIds });
        for (const entry of attachments.entries)
          if (
            (entry.view !== undefined && batch.attachmentIds.includes(entry.view.id)) ||
            batch.localIds.includes(entry.localId)
          )
            attachments.remove(entry);
      }
      const others =
        attachmentIds.some(id => !batch.attachmentIds.includes(id)) ||
        attachments.deferred.some(entry => !batch.localIds.includes(entry.localId));
      if (others)
        return {
          kind: 'refused',
          words: 'Those files went, but more files are in the box. Press again to send them first, then the answer.',
        };
      return { kind: 'sent' };
    } finally {
      submitLock.current = false;
    }
  };

  const submit = async (interrupt = false) => {
    if (!canSubmit || submitLock.current || sentFrom.current === draft) return;
    // A files message that may not have arrived is still this box's: an ordinary Send never sends its chips a second time.
    if (holdsFilesFirst(daemonFerretKey(scope))) {
      // The first press says why and what a second press does; the second goes anyway (the owner is never locked out of the box).
      if (fenceWarned.current !== daemonFerretKey(scope)) {
        fenceWarned.current = daemonFerretKey(scope);
        setError({
          text: 'A files message for an answer may not have arrived yet. Press Send again to send this message anyway: the files of that message may then arrive twice.',
          outage: false,
        });
        return;
      }
      fenceWarned.current = null;
      releaseFilesFirst(daemonFerretKey(scope));
    }
    // The word a phone keyboard is still composing is part of the message: the composition ends here,
    // and when that changed the text this press goes once the composer holds it (the effect below).
    if (inputRef.current?.endComposition?.() === true) {
      setResubmit({ interrupt });
      return;
    }
    // A form card's Send is the form's answer: it runs now, bound to this press's item, outside the chat's send path.
    if (onFormSend !== undefined) {
      setError(null);
      try {
        onFormSend();
      } catch (cause) {
        setError(sendFailure(cause));
      }
      return;
    }
    submitLock.current = true;
    onSending?.();
    // What this press sends, remembered against everything typed before it lands.
    const mark = shared.markSend();
    const sentScope = scope;
    setError(null);
    setOccupied(null);
    setUnconfirmed(null);
    const typed = draft.trim();
    // The location block is plain text in the message: how an agent receives it, and how the sent row redraws it as a chip.
    const message = isDetached
      ? typed
      : location?.kind === 'ready'
        ? `${typed === '' ? 'Here is where I am.' : typed}\n\n${formatLocationBlock(location.fix)}`
        : typed || 'See the attached files.';
    const started = startSend(
      { outbox, api, daemonId: daemon.daemonId, ferretId },
      {
        message,
        attachmentIds,
        // Files that waited for the connection: the outbox uploads them before it sends.
        files: attachments.deferred.map(entry => ({ name: entry.file.name, type: entry.file.type, blob: entry.file })),
        interrupt,
        references: referencesOf(api),
        // The clear the send carries, once this device's last keystroke is answered — a second at most, and nothing
        // at all (the send still goes) if it is not. The row is on screen before it is known.
        clear: shared.sendClear(mark),
      },
    );
    const instant = started.requestId !== undefined;
    const finish = (end: SendEnd): void => {
      if (end.ok) {
        // Remembered only while it waits in the agent's queue: ↑ in an empty box brings it back.
        lastQueued.current = isQueuedDisposition(end.disposition) ? { key: scopeKey, text: message } : null;
        if (!instant) emptyBox(mark, sentScope, end.requestId);
        onSent?.({ words: typed, sendId: end.sendId, disposition: end.disposition });
        return;
      }
      shared.abandonSend(mark);
      onSendFailed?.();
      // The words go back in front of whatever was typed since: into the box on screen for that scope, else the saved draft.
      if (instant) giveWordsBack(draftStore, sentScope, typed);
      const held = occupiedDraftOf(end.cause);
      const unconfirmedId = unconfirmedSendOf(end.cause);
      // Typed but never shown: the person's text, files and location stay exactly as they were, so the
      // notice's taps — or an edit — start from what they wrote.
      if (unconfirmedId !== undefined) setUnconfirmed({ sendId: unconfirmedId, busy: false });
      else if (held === undefined) setError(sendFailure(end.cause));
      else setOccupied({ draft: held, busy: false });
    };
    if (instant) {
      // The row is drawn and the words are in the outbox: the box empties NOW. The lock holds until it has emptied, so a
      // second press on the same words is no second message.
      sentFrom.current = draft;
      const finished = started.end.then(finish);
      holdWords(draftStore, sentScope, draft, { ...started, finished });
      emptyBox(mark, sentScope, started.requestId);
      submitLock.current = false;
      return;
    }
    setSending(true);
    try {
      finish(await started.end);
    } finally {
      submitLock.current = false;
      setSending(false);
    }
  };

  // The press again, now that the draft (and the shared draft's copy of it) holds the composed word.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `submit` is this render's, which is the point
  useEffect(() => {
    if (resubmit === null) return;
    setResubmit(null);
    void submit(resubmit.interrupt);
  }, [resubmit]);

  const resolvingLock = useRef(false);
  /**
   * "Send it" or "Clear it" on the text stuck in the agent's box, then this message again.
   *
   * The daemon acts only while the box still holds exactly that text; whatever it finds, a freed box
   * re-sends the person's message under a fresh request, which meets the box as it now is.
   */
  const resolveOccupied = async (action: 'submit' | 'clear'): Promise<void> => {
    const held = occupied;
    const resolve = api.resolveComposerDraft;
    // A ref, not the state: a second tap in the same frame reads the state from before the first.
    if (held === null || resolve === undefined || resolvingLock.current) return;
    resolvingLock.current = true;
    setOccupied({ draft: held.draft, busy: true });
    try {
      const result = await resolve.call(api, ferretId, { action, draft: held.draft });
      if (!draftResolved(result.outcome)) {
        setOccupied({ draft: held.draft, busy: false, failure: draftStuckLine(result.outcome) });
        return;
      }
      setOccupied(null);
      await submit();
    } catch (cause) {
      setOccupied({ draft: held.draft, busy: false, failure: sendFailure(cause).text });
    } finally {
      resolvingLock.current = false;
    }
  };

  /** The taps this composer can make on an unconfirmed send: only the ones its client can perform. */
  const unconfirmedActions: readonly UnconfirmedAction[] = [
    ...(api.submitSend === undefined ? [] : (['submit'] as const)),
    ...(api.cancelSend === undefined ? [] : (['clear'] as const)),
    ...(api.retrySend === undefined ? [] : (['retry'] as const)),
  ];
  const unconfirmedLock = useRef(false);
  /**
   * "Send it", "Clear it" or "Retry" on the send the agent never showed as typed — each on that send's
   * own id, so the daemon acts only on that message. Send it and a retry that went through finish the
   * send here as any delivered one does; Clear it takes it out of the agent's box and leaves the
   * person's text in the composer to edit or send again.
   */
  const actOnUnconfirmed = async (action: UnconfirmedAction): Promise<void> => {
    const pending = unconfirmed;
    if (pending === null || unconfirmedLock.current) return;
    unconfirmedLock.current = true;
    setUnconfirmed({ sendId: pending.sendId, busy: true });
    // The words in the box are this send's: what they are at the tap is what leaves the draft.
    const mark = shared.markSend();
    const sentScope = scope;
    try {
      if (action === 'clear') {
        await api.cancelSend?.(ferretId, pending.sendId);
        setUnconfirmed(null);
        return;
      }
      if (action === 'submit') await api.submitSend?.(ferretId, pending.sendId);
      else await api.retrySend?.(ferretId, pending.sendId, true);
      lastQueued.current = null;
      setUnconfirmed(null);
      emptyBox(mark, sentScope);
      onSent?.({ words: draft.trim(), sendId: pending.sendId, disposition: 'delivered' });
    } catch (cause) {
      shared.abandonSend(mark);
      const again = unconfirmedSendOf(cause) !== undefined;
      setUnconfirmed({
        sendId: pending.sendId,
        busy: false,
        failure: again ? STILL_UNCONFIRMED_LINE : sendFailure(cause).text,
      });
    } finally {
      unconfirmedLock.current = false;
    }
  };

  const insertNewline = (): void => {
    const input = inputRef.current;
    const start = input?.selectionStart ?? draft.length;
    const end = input?.selectionEnd ?? start;
    const next = `${draft.slice(0, start)}\n${draft.slice(end)}`;
    setDraft(next);
    requestAnimationFrame(() => {
      const current = inputRef.current;
      if (current === null) return;
      current.focus();
      current.setSelectionRange(start + 1, start + 1);
      autocomplete.syncSelection({ start: start + 1, end: start + 1 });
    });
  };

  // The autocomplete controller caches the selection it was last told about, so
  // it is read through a ref here: the dictation callback below must stay stable
  // across renders, and the controller object is rebuilt on every one.
  const syncAutocompleteSelection = useRef(autocomplete.syncSelection);
  syncAutocompleteSelection.current = autocomplete.syncSelection;

  const applyDictation = useCallback(
    (result: { readonly text: string; readonly caret: number }): void => {
      // BEFORE the text lands, not after: spoken words are inserted at the caret,
      // and a normal-mode caret sits ON a character rather than between two.
      setVim(initialVimState);
      setDraft(result.text);
      requestAnimationFrame(() => {
        const input = inputRef.current;
        if (input === null) return;
        // DELIBERATELY NOT `focus()`, unlike `insertNewline` and `replaceDraft`
        // above: dictation is the one path a phone reader takes to AVOID the
        // on-screen keyboard, and focusing the textarea summons it straight over
        // the words they just spoke. The caret still moves, so typing after a tap
        // continues from the transcript rather than from a stale position.
        try {
          input.setSelectionRange(result.caret, result.caret);
        } catch {
          // The draft still landed; a detached textarea can refuse selection.
        }
        // Told separately BECAUSE there is no focus and therefore no `select`
        // event: without this the controller keeps the caret from before the
        // transcript, and a reference the dictated text ended on stays unoffered
        // until the next keystroke.
        syncAutocompleteSelection.current({ start: result.caret, end: result.caret });
      });
    },
    [setDraft],
  );

  /**
   * ↑ IN AN EMPTY BOX BRINGS BACK THE LAST QUEUED MESSAGE — this browser's last send to this session
   * that the daemon reported as queued behind a running turn.
   *
   * The harness already holds the original in its own queue, and no daemon route can take a typed
   * message back out of it, so this is an edit of a COPY: the box says so, and that the original will
   * still arrive unless the turn is interrupted. Recalling never sends and never withdraws anything.
   */
  const lastQueued = useRef<{ readonly key: string; readonly text: string } | null>(null);
  const [recalled, setRecalled] = useState(false);
  const recallQueued = (): boolean => {
    const queued = lastQueued.current;
    if (queued === null || queued.key !== scopeKey || draft !== '') return false;
    setDraft(queued.text);
    setRecalled(true);
    return true;
  };

  /** Does this Enter send? ⌘/Ctrl always does; otherwise this device's send key, reversed by Shift. */
  const sendsOnEnter = (event: {
    readonly shiftKey: boolean;
    readonly metaKey: boolean;
    readonly ctrlKey: boolean;
  }) => {
    if (event.metaKey || event.ctrlKey) return true;
    const enterSends = readInputModality().enterSends;
    const action = composerEnterAction(enterSends ? enterKeyPreference : phoneEnterKeyPreference, enterSends);
    return event.shiftKey ? shiftedComposerEnterAction(action) === 'send' : action === 'send';
  };

  /** An editing rule's result, written through the controlled draft with its caret placed after render. */
  const applyEdit = (edit: DraftEdit): void => {
    pendingSelection.current = { value: edit.value, start: edit.caret, end: edit.caret };
    setDraft(edit.value);
  };

  /** Write a Vim outcome back through the controlled draft, never into the DOM. */
  const applyVim = (outcome: { readonly value: string; readonly selectionStart: number; readonly state: VimState }) => {
    setVim(outcome.state);
    if (outcome.value === draft) {
      // A pure movement: there is no new value to wait for, so the caret can go
      // now — and going now is what keeps `j` responsive.
      const input = inputRef.current;
      try {
        input?.setSelectionRange(outcome.selectionStart, outcome.selectionStart);
      } catch {
        // A detached textarea can refuse a selection.
      }
      syncAutocompleteSelection.current({ start: outcome.selectionStart, end: outcome.selectionStart });
      return;
    }
    pendingSelection.current = { value: outcome.value, start: outcome.selectionStart, end: outcome.selectionStart };
    setDraft(outcome.value);
  };

  /** A toolbar or shortcut format, applied to the draft at the field's selection. */
  const format = (command: FormatCommand, field: ComposerFieldSelection | null = inputRef.current): void => {
    const start = field?.selectionStart ?? draft.length;
    const end = field?.selectionEnd ?? start;
    applyEdit(applyFormat(draft, start, end, command));
  };

  /**
   * ONE KEY ARBITRATION for every editor style — the textarea and the live editor hand it the same
   * textarea-shaped event — and every step of its order is load-bearing.
   *
   * 0. A composing key belongs to the input method and to nobody else. It must not accept a
   *    candidate, must not send, and must never reach the Vim engine, which would read a Japanese,
   *    Chinese or Korean composition as commands.
   * 1. A visible, SELECTED completion gets Enter/Tab; an empty, loading or refused list cannot consume
   *    either key, and neither can a direct-sigil list nobody has chosen a row in.
   * 2. Escape and the arrows belong to the open list first — which is why the FIRST Escape closes it
   *    and stays in insert mode.
   * 3. Vim, when the reader asked for it. A second Escape reaches it because the list is now closed,
   *    and in normal mode Enter is a motion — it never sends.
   * 4. The formatting shortcuts, list continuation and the reader's configured send key, last.
   */
  const onFieldKeyDown = (event: ComposerKeyEvent): void => {
    if (composing.current || event.nativeEvent.isComposing) return;
    const completionKey = event.key === 'Enter' || event.key === 'Tab';
    const hasAcceptableCompletion = autocomplete.open && autocomplete.activeIndex >= 0;
    if (completionKey) {
      if (hasAcceptableCompletion && autocomplete.handleKeyDown(event)) return;
    } else if (autocomplete.handleKeyDown(event)) return;
    // A synthetic key event may carry no target; the caret then reads as the end of the draft.
    const field = event.currentTarget;
    const selectionStart = field?.selectionStart ?? draft.length;
    const selectionEnd = field?.selectionEnd ?? selectionStart;
    if (vimMode) {
      const outcome = vimReduce(
        vim,
        { key: event.key, ctrlKey: event.ctrlKey, metaKey: event.metaKey, altKey: event.altKey },
        { value: draft, selectionStart, selectionEnd },
      );
      // `handled` is the EVIDENCE for preventDefault, never a request: an unclaimed key keeps its
      // browser and system meaning.
      if (outcome.handled) {
        event.preventDefault();
        applyVim(outcome);
        return;
      }
    }
    const modified = event.metaKey || event.ctrlKey;
    if (formatting && modified) {
      const command = formatShortcut(event);
      if (command !== null) {
        event.preventDefault();
        format(command, field ?? null);
        return;
      }
    }
    if (event.key === 'ArrowUp' && !modified && !event.shiftKey && recallQueued()) {
      event.preventDefault();
      return;
    }
    if (event.key !== 'Enter') return;
    // ⌘/Ctrl+Enter sends in every mode, on every device; with Shift it is the one explicit
    // "send now", which interrupts the running turn.
    if (modified) {
      event.preventDefault();
      void submit(event.shiftKey);
      return;
    }
    if (formatting && !event.shiftKey) {
      if (insideCodeBlock(draft, selectionStart)) return;
      const continued = continueList(draft, selectionStart);
      if (continued !== null) {
        event.preventDefault();
        applyEdit(continued);
        return;
      }
    }
    if (!sendsOnEnter(event)) return;
    event.preventDefault();
    void submit();
  };

  /** What the field's editing events share, whichever editor style is drawing it. */
  const fieldEvents = {
    onChange: (event: { readonly currentTarget: ComposerFieldSelection & { readonly value: string } }) => {
      const input = event.currentTarget;
      setDraft(input.value);
      autocomplete.syncSelection({ start: input.selectionStart, end: input.selectionEnd });
    },
    onCompositionEnd: (event: { readonly currentTarget: ComposerFieldSelection }) => {
      composing.current = false;
      const input = event.currentTarget;
      // Re-read the trigger only now: the bytes are finally the reader's, so a reference the
      // composition ended on is offered immediately rather than after one more keystroke.
      autocomplete.endComposition({ start: input.selectionStart, end: input.selectionEnd });
    },
    onCompositionStart: () => {
      composing.current = true;
      autocomplete.startComposition();
    },
    onSelect: (event: { readonly currentTarget: ComposerFieldSelection }) => {
      const input = event.currentTarget;
      autocomplete.syncSelection({ start: input.selectionStart, end: input.selectionEnd });
    },
    onPaste: (event: { readonly clipboardData: DataTransfer | null; preventDefault(): void }) => {
      // A pasted screenshot is an attachment; pasted text stays the editor's to insert.
      const files = Array.from(event.clipboardData?.files ?? []);
      if (files.length === 0 || !canAttach) return;
      event.preventDefault();
      addFiles(files);
    },
  };

  /** One reading per tap. A stale answer (the chip was removed, or asked again) is dropped. */
  const shareLocation = (): void => {
    if (locationHost === null) return;
    locating.current += 1;
    const ticket = locating.current;
    setLocation({ kind: 'locating' });
    // Started in the tap itself: the browser's location prompt rides the gesture.
    void locationHost.locate().then(
      fix => {
        if (locating.current === ticket) setLocation({ kind: 'ready', fix });
      },
      (reason: unknown) => {
        if (locating.current === ticket) setLocation({ kind: 'failed', error: asLocationError(reason) });
      },
    );
  };
  const removeLocation = (): void => {
    locating.current += 1;
    setLocation(null);
  };

  const viewerImages = sharedItems.entries.flatMap((entry): ViewerImage[] =>
    entry.objectUrl
      ? [
          {
            key: entry.localId,
            src: entry.objectUrl,
            failed: false,
            alt: entry.file.name,
            filename: entry.file.name,
            meta: formatAttachmentSize(entry.size ?? entry.file.size),
          },
        ]
      : [],
  );
  const viewerAt = viewing === null ? -1 : viewerImages.findIndex(image => image.key === viewing);
  const modifierLabel = shortcutModifier();
  const sendKeyLabel = bareEnterAction === 'send' ? '↵' : '⇧↵';
  const sendLabel = sending ? 'Sending…' : (detached?.sendLabel ?? 'Send');
  const placeholder = placeholderProp ?? (busy ? 'Add to the queue' : 'Message this ferret');
  const sendTitle = busy
    ? `Send — queued for the agent's next turn (${sendKeyLabel} or ${modifierLabel}↵)`
    : `Send (${sendKeyLabel} or ${modifierLabel}↵)`;
  const interruptTitle = `Interrupt & send — stops the agent's turn and sends now (${modifierLabel}⇧↵)`;
  const fieldDisabled = disabled || sending;
  const newLineChip = inputModality.touchAffected && bareEnterAction === 'send';
  // A detached composer has no session readouts: its status row is drawn only when it holds a control, so the box
  // ends at the field instead of keeping an empty band under it.
  const hasStatusRow = !isDetached || vimMode || newLineChip;

  // ONE attach control, placed by layout: before the field on a desktop, at the top of the phone's
  // left-hand column.
  // Pictures and other files are two rows, so a phone opens its photo picker and not a file browser.
  // The camera row exists only where a camera hand-off does: a touch device.
  const addActions = addMenuActions({
    photos: () => photoInput.current?.click(),
    files: () => fileInput.current?.click(),
    camera: (offerCamera ?? inputModality.touchAffected) ? () => cameraInput.current?.click() : undefined,
    location: locationHost === null || isDetached ? undefined : shareLocation,
  });
  const attachButton = canAttach ? (
    <button
      aria-expanded={plusOpen}
      aria-haspopup="dialog"
      aria-label="Add a photo, file or location"
      className="fy-composer-icon"
      data-composer-attach=""
      disabled={fieldDisabled}
      onClick={() => {
        if (plusOpen) {
          setPlusOpen(false);
          return;
        }
        // The phone keyboard would cover a bottom sheet, so it goes down first; the sheet is built to
        // stay put through the resize that causes.
        const active = document.activeElement;
        if (compact && active instanceof HTMLElement && active !== plusButton.current) active.blur();
        setPlusOpen(true);
      }}
      ref={plusButton}
      title="Attach an image, audio or a file — or drop or paste one here"
      type="button"
    >
      <Plus aria-hidden="true" size={18} />
    </button>
  ) : null;

  /**
   * THE `composer.tools` SLOT (§5.2): the panels other plugins put in the composer — Voice's dictation, Runtimes'
   * picker — and Conversation's own attach entry (`panels.attachments`), each handed this ferret and, through
   * {@link ComposerDraftProvider}, the live draft to write into. A detached box, or a composer outside the shell (a
   * suite), has no slot and draws its attach button where the slot would be.
   */
  const slotted = useSlotHasPanels('composer.tools') && !isDetached;
  const draftBinding = useMemo(
    () => ({
      draft,
      selectionRef: inputRef,
      onDraftChange: applyDictation,
      ...(readConversation === undefined ? {} : { readConversation }),
      ferretId,
      composerRef: elementRef,
      disabled: fieldDisabled,
    }),
    [applyDictation, draft, ferretId, fieldDisabled, readConversation],
  );
  const slotProps = account === undefined ? {} : { props: { account } satisfies ComposerToolsProps };
  const placeTools = (include: (panel: { readonly plugin: string; readonly id: string }) => boolean) => (
    <ComposerDraftProvider binding={draftBinding}>
      <ComposerAttachContext.Provider value={attachButton}>
        <PanelSlot daemon={daemon.daemonId} include={include} slot="composer.tools" subject={ferretId} {...slotProps} />
      </ComposerAttachContext.Provider>
    </ComposerDraftProvider>
  );
  // ONE SLOT, THREE PLACES: controls at the start of the row, Talk beside Send, readouts on the status line (composer-status-panels.ts).
  const tools = slotted ? placeTools(panel => !isStatusPanel(panel) && !isEndPanel(panel)) : attachButton;
  // Talk is the whole conversation's: under an open ask (`draftSlot`) the box answers that ask, so it is not offered there.
  const endTools = slotted && draftSlot === undefined ? placeTools(isEndPanel) : null;
  const statusTools = slotted ? placeTools(isStatusPanel) : null;

  return (
    <form
      aria-busy={sending ? true : undefined}
      className="fy-composer"
      data-composer-dropping={dropping ? '' : undefined}
      data-composer-empty={draft.trim() === '' ? '' : undefined}
      data-composer-layout={compact ? 'phone' : undefined}
      data-composer-dock-layout={compact ? dockLayout : undefined}
      data-composer-style={editorStyle}
      onDragLeave={() => setDropping(false)}
      onDragOver={event => {
        // Only a drag that carries files is ours; dragged text keeps the browser's own behaviour.
        if (!hasFiles(event.dataTransfer)) return;
        event.preventDefault();
        setDropping(true);
      }}
      onKeyDown={onEscape === undefined ? undefined : escapeCloses(onEscape)}
      onDrop={event => {
        setDropping(false);
        if (!hasFiles(event.dataTransfer)) return;
        event.preventDefault();
        addFiles(Array.from(event.dataTransfer.files));
      }}
      onSubmit={event => {
        event.preventDefault();
        void submit();
      }}
    >
      <label className="sr-only" htmlFor={`${fieldId}-input`}>
        Message
      </label>
      {appNote.element}
      {typingHint === null ? null : (
        <p className="fy-composer-presence" data-composer-presence="" role="status">
          <span aria-hidden="true" className="fy-composer-presence__dot" />
          {typingHint}
        </p>
      )}
      {shared.conflict === null ? null : (
        <div className="fy-composer-conflict" data-composer-conflict="" role="status">
          <span>Some words typed here could not be merged with your other device's.</span>
          <button className="fy-composer-chip" type="button" onClick={shared.restoreConflict}>
            Restore them
          </button>
          <button className="fy-composer-chip" type="button" onClick={shared.dismissConflict}>
            Dismiss
          </button>
        </div>
      )}
      {location === null ? null : (
        <ComposerLocationChip
          daemon={daemonId}
          disabled={sending}
          draft={location}
          onPlace={place =>
            setLocation(current =>
              current?.kind === 'ready' ? { kind: 'ready', fix: { ...current.fix, place } } : current,
            )
          }
          onRemove={removeLocation}
          onRetry={shareLocation}
        />
      )}
      {sharedItems.entries.length === 0 ? null : (
        <PendingAttachmentStrip
          entries={sharedItems.entries}
          onOpen={entry => {
            if (entry.objectUrl) setViewing(entry.localId);
            else sharedItems.open(entry, openLocalFile);
          }}
          onRemove={sharedItems.remove}
          onRetry={attachments.retry}
        />
      )}
      {viewerAt < 0 ? null : (
        <ImageViewer
          images={viewerImages}
          index={viewerAt}
          onClose={() => setViewing(null)}
          onIndexChange={next => setViewing(viewerImages[next]?.key ?? null)}
        />
      )}
      <ComposerReferenceStrip
        draft={draft}
        onRemove={(start, end) => {
          // Exactly the token's own bytes, and nothing either side of them: the
          // offsets come from the shared parser that found it.
          const next = `${draft.slice(0, start)}${draft.slice(end)}`;
          pendingSelection.current = { value: next, start, end: start };
          setDraft(next);
          inputRef.current?.focus();
        }}
        surface={references}
      />
      {rich ? (
        <ComposerFormatToolbar
          disabled={fieldDisabled}
          modifier={modifierLabel}
          onFormat={command => {
            format(command);
            inputRef.current?.focus();
          }}
        />
      ) : null}
      <div className="fy-composer-row">
        {/* THE PHONE ROW: the composer tools (attach, the mic) on the LEFT, Interrupt & send and Send on the RIGHT, the field
            between them — laid out as Settings › Composer › Button layout says (`data-composer-dock-layout`).
            The interrupt's slot is held empty while the agent is idle, so the field never resizes when a
            turn starts or ends. A desktop keeps its one inline row. */}
        {compact ? (
          <div className="fy-composer-dock" data-composer-dock="start">
            {tools}
          </div>
        ) : (
          tools
        )}
        <input
          accept="image/*"
          aria-hidden="true"
          capture="environment"
          className="hidden"
          onChange={event => {
            const input = event.currentTarget as unknown as HTMLInputElement;
            addFiles(Array.from(input.files ?? []));
            input.value = '';
          }}
          ref={cameraInput}
          tabIndex={-1}
          type="file"
        />
        <input
          accept="image/*"
          aria-hidden="true"
          className="hidden"
          multiple
          onChange={event => {
            const input = event.currentTarget as unknown as HTMLInputElement;
            addFiles(Array.from(input.files ?? []));
            input.value = '';
          }}
          ref={photoInput}
          tabIndex={-1}
          type="file"
        />
        <input
          aria-hidden="true"
          className="hidden"
          multiple
          onChange={event => {
            const input = event.currentTarget as unknown as HTMLInputElement;
            addFiles(Array.from(input.files ?? []));
            // Cleared so choosing the same file again is still a change.
            input.value = '';
          }}
          ref={fileInput}
          tabIndex={-1}
          type="file"
        />
        <div className="fy-composer-input-layer" data-vim={vimMode ? vim.mode : undefined}>
          {formatting ? (
            <LiveMarkdownEditor
              {...autocomplete.textareaAria}
              {...fieldEvents}
              disabled={fieldDisabled}
              elementRef={elementRef}
              fieldRef={setField}
              id={`${fieldId}-input`}
              markers={rich ? 'hidden' : 'faint'}
              maxHeight={maxTextareaPx}
              onKeyDown={onFieldKeyDown}
              placeholder={placeholder}
              value={draft}
              {...(vimMode ? { vimMode: vim.mode } : {})}
            />
          ) : (
            <textarea
              {...fieldEvents}
              disabled={fieldDisabled}
              id={`${fieldId}-input`}
              onKeyDown={onFieldKeyDown}
              placeholder={placeholder}
              ref={node => {
                textareaRef.current = node;
                elementRef.current = node;
                setField(node);
              }}
              rows={1}
              value={draft}
              {...autocomplete.textareaAria}
            />
          )}
          {/* Anchored to the input layer, opening UPWARD: the composer sits at the
              bottom of the session, so a downward list would land off-screen and
              under the on-screen keyboard. */}
          <ComposerAutocompletePopover
            agentTasks={
              hosted
                ? { included: includeAgentTasks, onToggle: () => setIncludeAgentTasks(current => !current) }
                : undefined
            }
            surface={autocomplete}
          />
        </div>
        {/* Interrupt & send, then Send: inline on desktop, docked on a phone. */}
        <div className="fy-composer-dock" data-composer-dock="">
          {endTools}
          {busy ? (
            <Button
              busy={sending}
              icon={<Zap aria-hidden="true" size={17} strokeWidth={2.25} />}
              aria-label="Interrupt & send"
              className="fy-composer-interrupt"
              data-composer-interrupt=""
              disabled={!canSubmit}
              onClick={() => void submit(true)}
              title={interruptTitle}
              type="button"
            ></Button>
          ) : compact ? (
            // Hold the interrupt slot while idle so Send stays in place.
            <span aria-hidden="true" className="fy-composer-slot" data-composer-interrupt-slot="" />
          ) : null}
          <button
            aria-busy={sending ? true : undefined}
            aria-label={sendLabel}
            className="fy-composer-send"
            data-composer-send=""
            data-sending={sending ? '' : undefined}
            disabled={!canSubmit}
            title={sendTitle}
            type="submit"
          >
            {sending ? (
              <Spinner className="fy-spinner--on-accent" size={18} />
            ) : (
              <ArrowUp aria-hidden="true" size={18} strokeWidth={2.5} />
            )}
          </button>
        </div>
      </div>
      {hasStatusRow ? (
        <div className="fy-composer-actions" data-composer-status="">
          {/* The session's readouts. On a phone with the keyboard up they step aside (CSS, never an
            unmount, so an open chip keeps its state), leaving the transcript the room. */}
          <span className="fy-composer-status-chrome" data-composer-status-chrome="">
            {statusSlot}
            {statusTools}
            {context === undefined ? null : (
              <ContextRing
                context={context}
                {...(compacting === undefined ? {} : { compacting })}
                {...(onOpenContext === undefined ? {} : { onOpen: onOpenContext })}
              />
            )}
          </span>
          <span className="fy-composer-spacer" />
          {vimMode ? (
            <>
              {/* One transition, one polite announcement. The word itself is the
                state — a colour alone would say nothing to half the readers who
                need this most, and Escape is not reachable on a phone at all,
                which is why the indicator is also the toggle. */}
              <span aria-atomic="true" aria-live="polite" className="sr-only">
                {`${VIM_MODE_LABEL[vim.mode]} mode`}
              </span>
              <button
                aria-label={`Vim ${VIM_MODE_LABEL[vim.mode]} mode. Switch to ${
                  vim.mode === 'insert' ? VIM_MODE_LABEL.normal : VIM_MODE_LABEL.insert
                } mode`}
                className="fy-composer-vim"
                data-composer-vim-mode={vim.mode}
                disabled={fieldDisabled}
                onClick={() => {
                  setVim(vim.mode === 'insert' ? normalVimState(vim) : { ...vim, mode: 'insert', operator: null });
                  inputRef.current?.focus();
                }}
                title={vim.mode === 'insert' ? 'Insert mode — Esc for normal mode' : 'Normal mode — i, a or o to type'}
                type="button"
              >
                {`-- ${VIM_MODE_LABEL[vim.mode].toUpperCase()} --`}
              </button>
            </>
          ) : null}
          {newLineChip ? (
            <button className="fy-composer-chip" type="button" onClick={insertNewline} disabled={fieldDisabled}>
              New line
            </button>
          ) : null}
        </div>
      ) : null}
      {recalled && draft !== '' ? (
        <p className="fy-composer-recalled" data-composer-recalled="" role="status">
          Editing a copy of your queued message. The original is still in the agent’s queue and will arrive too unless
          you interrupt the turn.
        </p>
      ) : null}
      {attachmentHold === null ? null : (
        <p
          className={attachmentHold.failed ? 'fy-composer-error' : 'fy-composer-recalled'}
          data-composer-attachments-hold=""
          role={attachmentHold.failed ? 'alert' : 'status'}
        >
          {attachmentHold.text}
        </p>
      )}
      {error ? (
        <p className="fy-composer-error" role="alert">
          {error.text}
        </p>
      ) : null}
      {/* Outside the row: the row's own icon-button rules would otherwise size the menu's rows. */}
      <ComposerAddMenu
        actions={addActions}
        anchorRef={plusButton}
        onClose={() => setPlusOpen(false)}
        open={plusOpen}
        variant={compact ? 'sheet' : 'popover'}
      />
      {unconfirmed === null ? null : (
        <UnconfirmedSendNotice
          actions={unconfirmedActions}
          busy={unconfirmed.busy || sending}
          failure={unconfirmed.failure}
          onAct={action => void actOnUnconfirmed(action)}
        />
      )}
      {occupied === null ? null : (
        <OccupiedComposerNotice
          busy={occupied.busy || sending}
          draft={occupied.draft}
          failure={occupied.failure}
          onResolve={api.resolveComposerDraft === undefined ? undefined : action => void resolveOccupied(action)}
        />
      )}
    </form>
  );
}
