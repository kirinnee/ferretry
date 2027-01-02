import { pressIsElsewhere } from '../chat/press-elsewhere.ts';
import { type AutomaticSource, splitFerretryNotice } from '@ferretry/core-mailbox/contract';
import {
  Activity,
  ArrowRightLeft,
  BookOpen,
  Bot,
  ClipboardList,
  Cog,
  type LucideIcon,
  RotateCw,
  Send,
  ShieldCheck,
  SquareKanban,
} from 'lucide-react';
import { type ReactNode, useId, useState } from 'react';
import { linkNudgePullRequests } from './board-nudge.ts';
import { displayCallsign } from '@ferretry/core-ferrets/contract';
import { useTaskPullRequests } from './task-pull-requests.tsx';
import { ferretryLine } from '../composer/ferretry-sender.ts';
import type { InstructionsUpdate } from './instructions-update.ts';
import { clockOfInstant } from '@ferretry/app';
import { automaticLabel } from '../chat/automatic-source.ts';
import type { LedgerActions } from '../chat/ledger-message.tsx';
import { ferretryChip, stripFraming } from '../chat/message-framing.ts';
import type { PeerFrom } from '../chat/peer-message.ts';
import { HandoffFiles, useHandoffSource, useOwnMessageFiles } from '../chat/handoff-message.tsx';
import type { ResolvedAgent } from '@ferretry/app';
import type { TranscriptEntry } from '../chat/transcript-entries.ts';
import { LetterWords } from '../hypermedia/letter-words.tsx';
import { Markdown } from '@ferretry/app';
import { type ReferenceSurface, useReferenceSurface, WrittenBy } from '@ferretry/app';
import { MessageFooter } from '../chat/send-receipt.tsx';

/**
 * The two transcript rows that arrive on the user channel but are NOT the person speaking.
 *
 * A PEER MESSAGE reads as a message FROM that ferret, never as a "You" bubble: a task on the left with
 * the sender's monogram, the sender as a `:name` reference (docs/reference-standard.md) through the one
 * renderer so it proves and opens like any other, what kind of message it is, and the message itself as
 * Durian Markdown (`letter-words.tsx`). Nothing the daemon wrote for the RECEIVING agent is shown — not the banner, not the session
 * id, not the reply command — because the person reading is not who it was addressed to. The foot is
 * ONE row: "Show more" and the sender's own conversation at the left, the time and ticks at the right.
 *
 * A FERRETRY NOTICE — a message this machine typed into the session itself, such as a send that did
 * not arrive — is a compact system line, never a "You" bubble the person would not recognise.
 */

type Rhythm = Record<string, string | undefined>;

/** What a peer message says about itself, beside the sender's name. A plain note says nothing. */
const KIND_LABEL: Readonly<Record<PeerFrom['kind'], string | undefined>> = {
  message: undefined,
  question: 'waits for a reply',
  reply: 'replied',
};

/**
 * The sender, when this session can PROVE it: by its session id when the message names one — the
 * stable identity — and by its name otherwise. Unproved, it is a name and nothing to click.
 */
const provedPeer = (surface: ReferenceSurface, peer: Pick<PeerFrom, 'name' | 'sessionId'>): ResolvedAgent | null => {
  const resolve = surface.agentReferenceResolver;
  if (resolve === undefined) return null;
  const answer = peer.sessionId === undefined ? resolve({ name: peer.name }) : resolve({ sessionId: peer.sessionId });
  return answer ?? null;
};

/**
 * The sender's name: a proved `:name` reference that opens it, or the plain name. Read through the
 * shared renderer by the PROVED name, so the link names the same session the proof found.
 */
export function PeerName({
  peer,
  surface,
}: {
  readonly peer: Pick<PeerFrom, 'name' | 'sessionId'>;
  readonly surface: ReferenceSurface;
}) {
  const agent = provedPeer(surface, peer);
  if (agent === null) return <span className="fy-peer-name">{displayCallsign(peer.name)}</span>;
  return <Markdown className="fy-peer-reference" text={`:${agent.name}`} {...surface} />;
}

/**
 * A ferret's message at rest: TWO LINES of its words (CSS clamp, nothing measured). A press on the words opens the rest and a second
 * press closes it, unless the press is a link's or ends a selection. The toggle stays in the page for the keyboard and a screen
 * reader, out of sight until it has focus. It owns the open state's `detailId`.
 */
function PeerBody({
  children,
  detailId,
  open,
  onToggle,
}: {
  readonly children: ReactNode;
  readonly detailId: string;
  readonly open: boolean;
  readonly onToggle: () => void;
}) {
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions lint/a11y/useKeyWithClickEvents: the keyboard and a screen reader have the toggle button
    <div
      className="fy-peer-text"
      data-open={open ? '' : undefined}
      id={detailId}
      onClick={event => {
        if (!pressIsElsewhere(event, open)) onToggle();
      }}
    >
      {children}
    </div>
  );
}

export function PeerMessageRow({
  entry,
  peer,
  rhythm,
  body,
}: {
  readonly entry: TranscriptEntry;
  readonly peer: PeerFrom;
  readonly rhythm: Rhythm;
  /** What the message holds, when it is not `entry.text` — a hand-off's document and its files. */
  readonly body?: ReactNode;
  /** The words of a hand-off's `body`, once read; absent while the document is still being read. */
  readonly text?: string;
}) {
  const surface = useReferenceSurface();
  const name = displayCallsign(peer.name);
  const kind = KIND_LABEL[peer.kind];
  return (
    <article
      className="fy-message fy-message-peer"
      data-peer={peer.name}
      data-peer-kind={peer.kind}
      data-transcript-kind="user"
      {...rhythm}
    >
      {/* THE HEAD LINE: the name (it opens that ferret's chat), one quiet word, the time and ticks at the end. No round letter, no word
          "ferret" (a screen reader still hears it), no foot. */}
      <header>
        <span className="sr-only">Message from ferret {name}</span>
        <PeerName peer={peer} surface={surface} />
        {kind === undefined ? null : (
          <span className="fy-peer-kind" data-peer-kind={peer.kind}>
            {kind}
          </span>
        )}
        {peer.label !== 'blocker' ? null : (
          <span className="fy-peer-label" data-peer-label={peer.label}>
            {peer.label}
          </span>
        )}
        <MessageFooter clock={clockOfInstant(entry.at)} record={entry.send} side="other" />
      </header>
      <FoldedWords>
        <WrittenBy ferret={peer.sessionId}>{body ?? <MessageWords by="ferret" entry={entry} />}</WrittenBy>
      </FoldedWords>
    </article>
  );
}

/** What another sender's message holds at rest and opened (`PeerBody`), with the toggle the keyboard has. */
function FoldedWords({ children }: { readonly children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const detailId = useId();
  const toggle = (): void => setOpen(current => !current);
  return (
    <>
      <PeerBody detailId={detailId} onToggle={toggle} open={open}>
        {children}
      </PeerBody>
      <button
        aria-controls={detailId}
        aria-expanded={open}
        className="fy-peer-more"
        data-peer-more=""
        onClick={toggle}
        type="button"
      >
        {open ? 'Show less' : 'Show more'}
      </button>
    </>
  );
}

/**
 * The words of a message that is not the person's. A short one with files names them in a list under the words (the delivered copies): the words
 * and the files, never the path. They are Markdown, and are never offered to the panels that draw the OWNER's words.
 */
function MessageWords({ entry, by }: { readonly entry: TranscriptEntry; readonly by?: 'ferret' }) {
  const framed = stripFraming(entry.text).body;
  const files = useOwnMessageFiles(framed, entry.send);
  const filesSource = useHandoffSource();
  if (files === null) return <LetterWords by={by} className="fy-peer-body" text={framed} />;
  return (
    <>
      {files.message.trim() === '' ? null : <LetterWords by={by} className="fy-peer-body" text={files.message} />}
      <HandoffFiles attachments={files.attachments} source={filesSource} />
    </>
  );
}

/**
 * A MESSAGE NOBODY TYPED: a script sent it, in the owner's name until its record said so. It stands where another ferret's does, never in the owner's
 * bubble, and its head says so with a sign and plain words ("Automatic · script of Nova"); the line its ferret reads is not shown a second time. On
 * its way, or not arrived, it keeps what any such message offers (`actions`).
 */
export function AutomaticMessageRow({
  entry,
  source,
  rhythm,
  body,
  actions,
}: {
  readonly entry: TranscriptEntry;
  readonly source: AutomaticSource;
  readonly rhythm: Rhythm;
  /** What the message holds, when it is not `entry.text`: a hand-off's document and its files. */
  readonly body?: ReactNode;
  readonly actions?: LedgerActions | undefined;
}) {
  const record = entry.kind === 'ledger' ? entry.ledger : entry.send;
  return (
    <article
      className="fy-message fy-message-peer"
      data-automatic={source.kind}
      data-transcript-kind={entry.kind}
      {...rhythm}
    >
      <header>
        <Bot aria-hidden="true" className="fy-system-icon" size={12} />
        <span className="fy-peer-kind" data-sender-chip>
          {automaticLabel(source)}
        </span>
        <MessageFooter
          clock={clockOfInstant(record?.acceptedAt ?? entry.at)}
          record={record}
          side="other"
          trailing={actions?.trigger}
        />
      </header>
      <FoldedWords>
        <WrittenBy ferret={undefined}>{body ?? <MessageWords entry={entry} />}</WrittenBy>
      </FoldedWords>
      {actions?.panels}
    </article>
  );
}

export function SystemNoticeRow({
  entry,
  rhythm,
  folds = false,
}: {
  readonly entry: TranscriptEntry;
  readonly rhythm: Rhythm;
  /** Ferretry's own notice: what follows the first paragraph is for the agent. Left out, all of it stands there. */
  readonly folds?: boolean;
}) {
  const framed = stripFraming(entry.text);
  const [open, setOpen] = useState(false);
  const detailId = useId();
  // As for a notice that came through a file: the first paragraph is what a person reads, what follows a blank line is for the agent.
  const { headline, details } = folds ? splitFerretryNotice(framed.body) : { headline: framed.body, details: null };
  return (
    <div
      className="fy-message fy-message-system fy-message-chrome"
      data-transcript-kind="system"
      role="note"
      {...rhythm}
    >
      <span className="fy-system-label" data-sender-chip>
        {ferretryChip(framed)}
      </span>
      <WrittenBy ferret={undefined}>
        <LetterWords className="fy-system-text" text={details === null ? framed.body : headline} />
      </WrittenBy>
      {details === null ? null : (
        <button
          aria-controls={detailId}
          aria-expanded={open}
          className="fy-system-details"
          onClick={() => setOpen(current => !current)}
          type="button"
        >
          {open ? 'Hide' : 'Show'}
        </button>
      )}
      <MessageFooter clock={clockOfInstant(entry.at)} side="other" />
      {open && details !== null ? (
        <div className="fy-system-detail" data-system-detail="" id={detailId}>
          <p>{details}</p>
        </div>
      ) : null}
    </div>
  );
}

/**
 * "Ferretry changed part of your instructions": one gear line naming the sections, folded. Opening it
 * shows the changed sections whole — never the lead-in, which is addressed to the agent.
 */
export function InstructionsUpdateRow({
  entry,
  rhythm,
  update,
}: {
  readonly entry: TranscriptEntry;
  readonly rhythm: Rhythm;
  readonly update: InstructionsUpdate;
}) {
  const [open, setOpen] = useState(false);
  const detailId = useId();
  return (
    <div
      className="fy-message fy-message-system fy-message-chrome"
      data-instructions-update=""
      data-transcript-kind="system"
      role="note"
      {...rhythm}
    >
      <Cog aria-hidden="true" className="fy-system-icon" size={12} />
      <span className="fy-system-text" data-system-more={update.sections.length === 0 ? undefined : ''}>
        <span className="sr-only">Ferretry: </span>
        {update.headline}
        {update.sections.length === 0 ? null : (
          <>
            <span aria-hidden="true"> · </span>
            <button
              aria-controls={detailId}
              aria-expanded={open}
              className="fy-system-details"
              onClick={() => setOpen(current => !current)}
              type="button"
            >
              {open ? 'Hide' : 'Show'}
            </button>
          </>
        )}
      </span>
      <MessageFooter clock={clockOfInstant(entry.at)} side="other" />
      {open ? (
        <div className="fy-system-detail" data-system-detail="" id={detailId}>
          {update.sections.map(section => (
            <p key={section.label}>{section.text}</p>
          ))}
        </div>
      ) : null}
    </div>
  );
}

/**
 * A Ferretry notice that reached the agent THROUGH A FILE, such as the one a restart sends when it
 * interrupted work: a gear and its one-line headline, with what was written for the agent behind a
 * "details" control. It is never an owner bubble — the owner did not type it.
 */
export function HandoffNoticeRow({
  entry,
  notice,
  rhythm,
}: {
  readonly entry: TranscriptEntry;
  readonly notice: string;
  readonly rhythm: Rhythm;
}) {
  const [open, setOpen] = useState(false);
  const { headline, details } = splitFerretryNotice(notice);
  return (
    <div
      className="fy-message fy-message-system fy-message-chrome"
      data-system-notice=""
      data-transcript-kind="system"
      role="note"
      {...rhythm}
    >
      <Cog aria-hidden="true" className="fy-system-icon" size={12} />
      <span className="fy-system-text" data-system-more={details === null ? undefined : ''}>
        <span className="sr-only">Ferretry: </span>
        {headline}
        {details === null ? null : (
          <>
            <span aria-hidden="true"> · </span>
            <button
              aria-expanded={open}
              className="fy-system-details"
              onClick={() => setOpen(current => !current)}
              type="button"
            >
              details
            </button>
          </>
        )}
      </span>
      <MessageFooter clock={clockOfInstant(entry.at)} side="other" />
      {open && details !== null ? (
        <p className="fy-system-detail" data-system-detail="">
          {details}
        </p>
      ) : null}
    </div>
  );
}

/**
 * The board's own automatic message to a ferret — "&F209 PR #1087 CI is red. Fix it…" — as one compact
 * system line: a board mark, "Board" as the sender, the sentence, and the task and PR it names as links.
 * It is never an owner bubble: the owner did not type it.
 */
export function BoardNudgeRow({
  entry,
  rhythm,
  text,
}: {
  readonly entry: TranscriptEntry;
  readonly rhythm: Rhythm;
  readonly text: string;
}) {
  const tasks = useTaskPullRequests();
  return (
    <div
      className="fy-message fy-message-system fy-message-chrome"
      data-board-nudge=""
      data-transcript-kind="system"
      role="note"
      {...rhythm}
    >
      <SquareKanban aria-hidden="true" className="fy-system-icon" size={12} />
      <span className="fy-system-label" data-sender-chip>
        Board
      </span>
      <WrittenBy ferret={undefined}>
        <LetterWords className="fy-system-text" text={linkNudgePullRequests(stripFraming(text).body, tasks)} />
      </WrittenBy>
      <MessageFooter clock={clockOfInstant(entry.at)} side="other" />
    </div>
  );
}

const FEATURE_ICONS: Readonly<Record<string, LucideIcon>> = {
  Warden: ShieldCheck,
  Agenda: ClipboardList,
  Monitor: Activity,
  Lessons: BookOpen,
  Move: ArrowRightLeft,
  Restart: RotateCw,
  Delivery: Send,
};

/** What a watch wakes its ferret with (`wakeMessage` of the watches). */
const WATCH_WAKE = /^Watch &?[A-Za-z]+\d+: /u;
/** One plugin sends the words of loops and of watches; a person reads which of the two spoke. */
const partOf = (feature: string, body: string): string =>
  feature === 'Loops' && WATCH_WAKE.test(body) ? 'Watches' : feature;

/**
 * Any message Ferretry itself typed into a ferret's chat — a Warden nudge, an agenda reminder, a delivery
 * notice — as one compact system row: the part of Ferretry's icon, its name, its sentences whole, on as many lines as they take, and what
 * is no sentence behind "Show". One that only tells the ferret what to do has one short sentence (`ferretryLine`). Who sent it is the sender metadata, never a tag in the words; never an owner bubble.
 */
export function FerretryMessageRow({
  entry,
  feature,
  rhythm,
  text,
}: {
  readonly entry: TranscriptEntry;
  readonly feature: string;
  readonly rhythm: Rhythm;
  readonly text: string;
}) {
  const [open, setOpen] = useState(false);
  const detailId = useId();
  const Icon = FEATURE_ICONS[feature] ?? Cog;
  const { body } = stripFraming(text);
  const { line, more, quiet } = ferretryLine(body);
  return (
    <div
      className="fy-message fy-message-system fy-message-chrome"
      data-ferretry-message={feature}
      data-transcript-kind="system"
      role="note"
      {...rhythm}
    >
      <Icon aria-hidden="true" className="fy-system-icon" size={12} />
      <span className="fy-system-text">
        <span className="fy-system-label" data-sender-chip>
          {quiet === true ? <span className="sr-only">Ferretry: </span> : 'Ferretry · '}
          {partOf(feature, body)}
        </span>
        <span aria-hidden="true"> · </span>
        <span className="fy-system-line">{line}</span>
        {more === undefined ? null : (
          <>
            <span aria-hidden="true"> · </span>
            <button
              aria-controls={detailId}
              aria-expanded={open}
              className="fy-system-details"
              onClick={() => setOpen(current => !current)}
              type="button"
            >
              {open ? 'Hide' : 'Show'}
            </button>
          </>
        )}
      </span>
      <MessageFooter clock={clockOfInstant(entry.at)} side="other" />
      {open && more !== undefined ? (
        <div className="fy-system-detail" data-ferretry-detail="" data-system-detail="" id={detailId}>
          <p>{more}</p>
        </div>
      ) : null}
    </div>
  );
}
