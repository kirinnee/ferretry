/**
 * The reader's own message when it reached the agent THROUGH A FILE.
 *
 * A long, multi-line or attached message is written to a turn document and the agent is typed one line
 * that points at it, so the transcript records "Read the file …/turn-008.md now, then carefully follow
 * every instruction inside it" where the person's words belong. Shown verbatim that reads exactly like
 * an injected instruction. This row shows what the person actually sent instead — the document's text as
 * Markdown and its attachments as thumbnails and chips — read through the daemon's hand-off route, and
 * says in one line, behind a small "via turn file" control, why it travelled that way.
 *
 * WHEN THE FILE CANNOT BE READ, the pointer is shown faded with that same explanation always visible: the
 * reader is told what the line is rather than shown a bare instruction, and nothing is invented.
 *
 * The source comes from context for the reason the reference surface does (`reference-surface.tsx`): a
 * transcript row sits under a virtualised list, and the session page is where the daemon connection and
 * the session live. Outside a session there is no source, and the row degrades to the faded pointer.
 */

import type { DeliveredAttachment, HandoffPointer, HandoffDocument } from '@ferretry/core-mailbox/contract';
import { FileText, Info } from 'lucide-react';
import { createContext, type ReactNode, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type { StoredTranscriptAttachment } from '../composer/attachments.ts';
import type { DaemonConnection } from '../composer/seam.ts';
import { RowBodySlot } from './row-slots.tsx';
import { TranscriptAttachmentGallery } from '../composer/attachment-gallery.tsx';
import { TapToLoad } from '../features/tap-to-load/tap-to-load.tsx';
import { Markdown, type ReferenceSurface, useReferenceSurface } from '@ferretry/app';
import { OwnText } from '../hypermedia/own-text.tsx';
import { stripFraming } from './message-framing.ts';
import { readOwnMessageFiles, showsStoredPicture } from './own-message-files.ts';
import type { LedgerSendRecord } from './send-ledger.ts';
import type { OutboxFile } from '../composer/send-outbox.ts';
import { NumberPill } from '../composer/number-pill.tsx';
import { plainName } from '../composer/picture-numbers.ts';

/** The one line that says why a message travelled as a file. */
export const TURN_FILE_EXPLANATION =
  "Long or attached messages are handed to the agent as a file so the terminal can't mangle them.";

/** Where a session's hand-off documents are read from. */
export interface HandoffSource {
  readonly daemon: DaemonConnection;
  readonly sessionId: string;
  readonly read: (name: string) => Promise<HandoffDocument>;
}

interface HandoffReader {
  readonly source: HandoffSource;
  /** Every document this session has read, by name. A document is written once, so a read is kept. */
  readonly read: (name: string) => Promise<HandoffDocument>;
  /** The daemon and session the cache belongs to. */
  readonly scope: string;
}

const HandoffContext = createContext<HandoffReader | null>(null);

export function HandoffSourceProvider({
  source,
  children,
}: {
  readonly source: HandoffSource;
  readonly children: ReactNode;
}) {
  // One cache per daemon and session: a row scrolled away and back, or re-rendered by a poll, asks once.
  // A failed read is forgotten, so a daemon that answers later is asked again. Keyed on the daemon and
  // the session rather than on the object, because a page re-render builds a new source for the same one.
  const latest = useRef(source);
  latest.current = source;
  const daemonId = source.daemon.daemonId;
  const sessionId = source.sessionId;
  const reader = useMemo((): HandoffReader => {
    const cache = new Map<string, Promise<HandoffDocument>>();
    return {
      get source() {
        return latest.current;
      },
      read: name => {
        const held = cache.get(name);
        if (held !== undefined) return held;
        const reading = latest.current.read(name);
        cache.set(name, reading);
        reading.catch(() => cache.delete(name));
        return reading;
      },
      scope: `${daemonId}\u0000${sessionId}`,
    };
  }, [daemonId, sessionId]);
  return <HandoffContext.Provider value={reader}>{children}</HandoffContext.Provider>;
}

/** The daemon and session this part of the page reads from, or null outside a session workspace. */
export function useHandoffSource(): HandoffSource | null {
  return useContext(HandoffContext)?.source ?? null;
}

export type HandoffReading =
  | { readonly state: 'reading' }
  | { readonly state: 'read'; readonly handoff: HandoffDocument }
  | { readonly state: 'gone' };

const GONE: HandoffReading = { state: 'gone' };
const READING: HandoffReading = { state: 'reading' };

/**
 * The reading of ONE named document, held against the reader and the name it was read for. A row that
 * starts reading a document later — the reader's own message the moment it lands as a hand-off — is
 * therefore `reading` from its first render, never a frame of a previous answer or of `gone`.
 * No name reads nothing.
 */
function useHandoff(reader: HandoffReader | null, name: string | undefined): HandoffReading {
  const [held, setHeld] = useState<{
    readonly reader: HandoffReader;
    readonly name: string;
    readonly reading: HandoffReading;
  } | null>(null);
  useEffect(() => {
    if (reader === null || name === undefined) return;
    let live = true;
    reader.read(name).then(
      handoff => live && setHeld({ reader, name, reading: { state: 'read', handoff } }),
      () => live && setHeld({ reader, name, reading: GONE }),
    );
    return () => {
      live = false;
    };
  }, [reader, name]);
  if (reader === null) return GONE;
  return held !== null && held.reader === reader && held.name === name ? held.reading : READING;
}

/**
 * One hand-off document, read once for the row that shows it. The row decides whose message it is from
 * what the document holds — a ferret's message carries its banner — so the read is lifted out of the
 * renderer and handed to whichever row that turns out to be.
 */
export function useHandoffReading(name: string | undefined): {
  readonly reading: HandoffReading;
  readonly source: HandoffSource | null;
} {
  const reader = useContext(HandoffContext);
  const reading = useHandoff(reader, name);
  return { reading, source: reader === null ? null : reader.source };
}

/**
 * What the reader's own send put in its document, known before the document is read: the send IS the
 * document's message. Drawn while the document is being read so a message handed over through a file
 * reads the same from the moment it is sent, instead of flashing an "Opening…" line as it lands.
 */
export interface HandoffDraft {
  readonly message: string;
  readonly files: readonly DeliveredAttachment[];
}

/** A hand-off as its reading stands: the message, an "Opening…" line, or the faded pointer. */
export function HandoffView({
  pointer,
  pointerText,
  reading,
  source,
  draft,
  peer = false,
}: {
  /** Absent for a send not handed over yet: there is no pointer, only the message on its way. */
  readonly pointer?: HandoffPointer | undefined;
  /** The line the agent was typed, shown faded only when the document cannot be read. */
  readonly pointerText: string;
  readonly reading: HandoffReading;
  readonly source: HandoffSource | null;
  /** The message as its send knows it, drawn until the document has been read. */
  readonly draft?: HandoffDraft | undefined;
  /** Another ferret's message: its words are Markdown, never offered to the panels that draw the OWNER's words as a card. */
  readonly peer?: boolean;
}) {
  return (
    <div className="fy-handoff" data-handoff={pointer?.name} data-handoff-state={reading.state}>
      {reading.state === 'read' && source !== null ? (
        <HandoffBody handoff={reading.handoff} peer={peer} source={source} />
      ) : reading.state === 'reading' && draft !== undefined ? (
        <HandoffDraftBody draft={draft} />
      ) : reading.state === 'reading' ? (
        <p aria-busy="true" className="fy-handoff-pending">
          Opening the message…
        </p>
      ) : (
        <p className="fy-handoff-pointer">{pointerText}</p>
      )}
      {reading.state === 'gone' ? <HandoffGoneNote /> : null}
    </div>
  );
}

/** What a file list needs of a session to fetch from it: the daemon and the ferret. */
export type HandoffFileSource = Pick<HandoffSource, 'daemon' | 'sessionId'>;

/** One listed file of a message: fetchable when it has an `attachmentId`, a named chip otherwise. */
interface ListedFile {
  readonly attachmentId?: string | undefined;
  readonly filename: string;
  readonly mime: string;
}

export function HandoffBody({
  handoff,
  source,
  peer = false,
  own,
}: {
  readonly handoff: { readonly message: string; readonly attachments: readonly ListedFile[] };
  /** Null: no daemon to read from, so every file keeps its name as a chip. */
  readonly source: HandoffFileSource | null;
  /** Another ferret's message: plain Markdown, never offered to the owner's-words slot (see {@link HandoffView}). */
  readonly peer?: boolean;
  /** The reader's own typed message: its words stay literal, named for their row, and are offered to the panels as that row. */
  readonly own?: { readonly id: string; readonly onItsWay: boolean };
}) {
  return (
    <>
      {handoff.message.trim() === '' ? null : <HandoffText own={own} peer={peer} text={handoff.message} />}
      <HandoffFiles attachments={handoff.attachments} source={source} />
    </>
  );
}

/** The files of a message: a thumbnail or card for each the daemon can serve, a quiet chip with the name for the rest. */
export function HandoffFiles({
  attachments,
  source,
}: {
  readonly attachments: readonly ListedFile[];
  readonly source: HandoffFileSource | null;
}) {
  const stored = useMemo(
    () =>
      attachments.flatMap((attachment): StoredTranscriptAttachment[] =>
        attachment.attachmentId === undefined || source === null
          ? []
          : [
              {
                kind: 'attachment',
                ferretId: source.sessionId,
                attachmentId: attachment.attachmentId,
                filename: attachment.filename,
                mime: attachment.mime,
              },
            ],
      ),
    [attachments, source],
  );
  // A listed file that is not one of this session's stored attachments cannot be fetched, so it keeps
  // its name as a plain chip rather than becoming a thumbnail that would ask for somebody else's file.
  const named = attachments.filter(attachment => attachment.attachmentId === undefined || source === null);
  return (
    <>
      {stored.length === 0 || source === null ? null : (
        <TapToLoad what="attachment">
          <TranscriptAttachmentGallery className="fy-handoff-files" daemon={source.daemon} images={stored} />
        </TapToLoad>
      )}
      {named.length === 0 ? null : (
        <ul className="fy-handoff-chips">
          {named.map(file => (
            <li className="fy-handoff-chip" key={`${file.filename}\u0000${file.mime}`} title={file.mime}>
              <FileText aria-hidden="true" size={14} />
              <NumberPill filename={file.filename} />
              <span>{plainName(file.filename)}</span>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

/**
 * One message cut out of a turn that went through a file: its own words, and its own files. There is no document of its
 * own to read; a file is one of this session's when its folder is an id the send names (`…/<id>/<name>`). A list that names
 * any other file is words the person wrote, and stays words.
 */
export function HandoffPart({
  draft,
  text,
  attachmentIds,
  source,
}: {
  readonly draft: HandoffDraft;
  readonly text: string;
  readonly attachmentIds: readonly string[];
  readonly source: HandoffSource;
}) {
  const handoff = useMemo(() => {
    const attachments = draft.files.flatMap(({ path, mime }) => {
      const [filename = path, folder] = path.split(/[\\/]/u).toReversed();
      const attachmentId = attachmentIds.find(id => id === folder);
      return attachmentId === undefined ? [] : [{ filename, mime, attachmentId }];
    });
    return attachments.length === draft.files.length
      ? { message: draft.message, attachments }
      : { message: text, attachments: [] };
  }, [draft.message, draft.files, text, attachmentIds]);
  return (
    <div className="fy-handoff" data-handoff-state="read">
      <HandoffBody handoff={handoff} source={source} />
    </div>
  );
}

/**
 * The send's own copy of the message, drawn exactly as `HandoffBody` draws the document: the same
 * Markdown, and each file it names as a chip. A file the daemon can serve becomes a thumbnail once the
 * document is read; until then its name is all this browser knows.
 */
function HandoffDraftBody({ draft }: { readonly draft: HandoffDraft }) {
  return (
    <>
      {draft.message.trim() === '' ? null : <HandoffText onItsWay text={draft.message} />}
      {draft.files.length === 0 ? null : (
        <ul className="fy-handoff-chips">
          {draft.files.map(file => {
            const filename = file.path.split(/[\\/]/u).at(-1) || file.path;
            return (
              <li className="fy-handoff-chip" key={`${file.path}\u0000${file.mime}`} title={file.mime}>
                <FileText aria-hidden="true" size={14} />
                <NumberPill filename={filename} />
                <span>{plainName(filename)}</span>
              </li>
            );
          })}
        </ul>
      )}
    </>
  );
}

/** Of the links this chat can draw, a person's own words get the pull request's: a quote they sent leads to its lines (`own-text.tsx`). */
const pullsOnly = ({
  pullReferenceResolver,
  pullHref,
  onPullOpen,
  referenceAnswers,
}: ReferenceSurface): ReferenceSurface => ({ pullReferenceResolver, pullHref, onPullOpen, referenceAnswers });

/**
 * A handed-over message's words: Markdown, or what the panels of `conversation.row-body` draw for them (the agenda
 * cards a burst of answers reads as) — a batch is several paragraphs, so it travels as a file. A hand-over belongs to
 * no row of its own, so it names none (`handoff`).
 */
function HandoffText({
  text,
  onItsWay = false,
  peer = false,
  own,
}: {
  readonly text: string;
  readonly onItsWay?: boolean;
  readonly peer?: boolean;
  readonly own?: { readonly id: string; readonly onItsWay: boolean } | undefined;
}) {
  const surface = useReferenceSurface();
  // The slot draws what the OWNER said (a pick, a reply on an item) as a card: another ferret's words are never offered to it.
  if (peer) return <Markdown className="fy-handoff-text" text={text} />;
  // A typed message keeps the literal words it has without a file, and is offered to the panels as its own row.
  if (own !== undefined)
    return (
      <RowBodySlot
        fallback={<OwnText body={stripFraming(text).body} />}
        id={own.id}
        onItsWay={own.onItsWay}
        text={text}
      />
    );
  return (
    <RowBodySlot
      fallback={<Markdown className="fy-handoff-text" text={text} {...pullsOnly(surface)} />}
      id="handoff"
      onItsWay={onItsWay}
      text={text}
    />
  );
}

/** When the file is gone the line is simply shown, because then it is the only thing explaining the faded pointer above it. */
function HandoffGoneNote() {
  return (
    <p className="fy-handoff-note" data-handoff-note="gone">
      <Info aria-hidden="true" size={12} />
      <span>The file this message was handed over in can no longer be read. {TURN_FILE_EXPLANATION}</span>
    </p>
  );
}

/**
 * "via turn file", drawn as the ⓘ icon alone (owner L262): the words are the button's accessible label, a hover
 * tooltip on a desktop, and a tap or keypress that reads the line out on a phone (which has no
 * hover) — the same contract the message foot's time follows. It is NOT drawn by the hand-off itself: the
 * bubble hands it to its foot (`MessageFooter`'s `lead`) so it shares the line the time and ticks are on.
 */
export function HandoffVia({ open, onToggle }: { readonly open: boolean; readonly onToggle: () => void }) {
  return (
    <button
      aria-expanded={open}
      aria-label={`Sent via turn file. ${TURN_FILE_EXPLANATION}`}
      className="fy-handoff-via-button"
      onClick={onToggle}
      title={TURN_FILE_EXPLANATION}
      type="button"
    >
      <Info aria-hidden="true" size={12} />
    </button>
  );
}

/** What "via turn file" says when it is opened, drawn under the foot. */
export function HandoffViaDetail() {
  return (
    <p className="fy-receipt-detail" data-handoff-note="explained" data-side="own">
      {TURN_FILE_EXPLANATION}
    </p>
  );
}

/**
 * THE READER'S OWN MESSAGE THAT IS NOT A TURN FILE — typed or pasted, on its way or landed, with a send record or
 * (an old chat) without one. The daemon's delivered copy of each attachment is named in the text under the words;
 * this is the one place that reads that list, so a picture in a message is a picture and never a path. The words are
 * the words WITHOUT the list, offered to the panels of `conversation.row-body` as that row; the files are drawn by
 * {@link HandoffBody}. A message that names no file of its own stays its words, whole (`children`).
 *
 * One component whether the send travels or has landed, so the bubble does not jump when it lands.
 */
export function OwnMessageBody({
  id,
  text,
  record,
  onItsWay,
  logImages,
  children,
}: {
  readonly id: string;
  /** The words as the log (or the send, while it travels) holds them. */
  readonly text: string;
  readonly record?: LedgerSendRecord | undefined;
  readonly onItsWay: boolean;
  /**
   * The pictures the agent's own log recorded for this message. They stand under the words, unless this message
   * already draws its stored picture (a path the person typed and a copy the log kept are ONE picture, never two).
   */
  readonly logImages?: ReactNode;
  /** What is drawn when the text names no file that is ours to show. */
  readonly children: ReactNode;
}) {
  const source = useHandoffSource();
  const listed = useOwnMessageFiles(text, record);
  // The first moment, before anything is uploaded: the pictures this device still holds are drawn from their own bytes.
  const local = record?.outbox?.local;
  const hasLocal = local !== undefined && local.some(file => file.type.startsWith('image/'));
  const files = listed ?? (hasLocal ? { message: text, attachments: [], list: '' } : null);
  if (files === null) return <>{children}</>;
  return (
    <div className="fy-handoff" data-handoff-state="read" data-own-files="">
      <HandoffBody handoff={files} own={{ id, onItsWay }} source={source} />
      {hasLocal && local !== undefined ? <LocalPictures files={local} source={source} /> : null}
      {source !== null && showsStoredPicture(files) ? null : logImages}
    </div>
  );
}

/** The files an own message names that are ours to draw (see {@link readOwnMessageFiles}), or null when it names none. */
export function useOwnMessageFiles(
  text: string,
  record: LedgerSendRecord | undefined,
): ReturnType<typeof readOwnMessageFiles> {
  const ferretId = useHandoffSource()?.sessionId;
  const attachmentIds = record?.attachmentIds;
  // The first moment: only this device holds the message, so the files come from the ids its outbox uploaded.
  const uploaded = record?.outbox?.uploaded;
  return useMemo(
    () => readOwnMessageFiles(text, { ferretId, attachmentIds, uploaded }),
    [text, ferretId, attachmentIds, uploaded],
  );
}

/** The words of an own message WITHOUT the file list: what is copied or quoted from it. */
export function useOwnWords(text: string, record: LedgerSendRecord | undefined): string {
  return useOwnMessageFiles(text, record)?.message ?? text;
}

/**
 * The pictures a message carries that only THIS device holds yet (not uploaded): drawn from their own bytes from the first
 * moment, so a slow upload never shows the words alone. The object URLs are made after the first paint and let go with the row;
 * the row's identity is the files' names and sizes, so a poll that hands over the same files again changes nothing.
 */
export function LocalPictures({
  files,
  source,
}: {
  readonly files: readonly Pick<OutboxFile, 'name' | 'type' | 'blob'>[];
  readonly source: HandoffFileSource | null;
}) {
  const key = files.map(file => `${file.name}\u0000${file.type}\u0000${file.blob.size}`).join('\u0001');
  const held = useRef(files);
  held.current = files;
  const [images, setImages] = useState<
    readonly { readonly kind: 'inline'; readonly src: string; readonly alt: string }[]
  >([]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `key` IS the files' identity; the ref carries the files themselves.
  useEffect(() => {
    if (typeof URL.createObjectURL !== 'function') return;
    const made = held.current
      .filter(file => file.type.startsWith('image/'))
      .map(file => ({ kind: 'inline' as const, src: URL.createObjectURL(file.blob), alt: file.name }));
    setImages(made);
    return () => {
      for (const image of made) URL.revokeObjectURL(image.src);
    };
  }, [key]);
  if (source === null || images.length === 0) return null;
  return <TranscriptAttachmentGallery className="fy-handoff-files" daemon={source.daemon} images={images} />;
}
