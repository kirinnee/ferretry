import { splitFerretryNotice } from '@ferretry/core-mailbox/contract';
import {
  Activity,
  ArrowRightLeft,
  BookOpen,
  ClipboardList,
  Cog,
  type LucideIcon,
  RotateCw,
  Send,
  ShieldCheck,
  SquareKanban,
} from 'lucide-react';
import { type MouseEvent, type ReactNode, useId, useState } from 'react';
import { linkNudgePullRequests } from './board-nudge.ts';
import { displayCallsign } from '@ferretry/core-ferrets/contract';
import { useTaskPullRequests } from './task-pull-requests.tsx';
import { ferretryLine } from '../composer/ferretry-sender.ts';
import type { InstructionsUpdate } from './instructions-update.ts';
import { clockOfInstant, useScreenHref } from '@ferretry/app';
import { ferretryChip, stripFraming } from '../chat/message-framing.ts';
import type { PeerFrom } from '../chat/peer-message.ts';
import { peerPreview } from '../chat/peer-preview.ts';
import { HandoffFiles, useHandoffSource, useOwnMessageFiles } from '../chat/handoff-message.tsx';
import type { ResolvedAgent } from '@ferretry/app';
import type { TranscriptEntry } from '../chat/transcript-entries.ts';
import { Markdown } from '@ferretry/app';
import { type ReferenceSurface, useReferenceSurface } from '@ferretry/app';
import { MessageFooter } from '../chat/send-receipt.tsx';

/**
 * The two transcript rows that arrive on the user channel but are NOT the person speaking.
 *
 * A PEER MESSAGE reads as a message FROM that ferret, never as a "You" bubble: a task on the left with
 * the sender's monogram, the sender as a `:name` reference (docs/reference-standard.md) through the one
 * renderer so it proves and opens like any other, what kind of message it is, and the message itself as
 * Markdown. Nothing the daemon wrote for the RECEIVING agent is shown — not the banner, not the session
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
  question: 'waiting for a reply',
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
 * "Open conversation with tomi" — a real link, so a modifier-click still opens a new tab. The row says
 * only "Open chat ›" — the words the Inbox already uses for the same move, and short enough that the
 * label is never cut to fit the foot's one line (a control's words are never truncated). The sender's
 * name is already the header of the task this foots, and the name is still spoken — the link's
 * accessible name keeps it, screen-reader-only.
 */
function OpenConversation({ agent, surface }: { readonly agent: ResolvedAgent; readonly surface: ReferenceSurface }) {
  const navigate = surface.onNavigate;
  const to = useScreenHref()(agent.daemonId, 'conversation', 'chat', { ferret: agent.sessionId });
  if (navigate === undefined || to === undefined) return null;
  const open = (event: MouseEvent<HTMLAnchorElement>): void => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
    event.preventDefault();
    navigate(to);
  };
  return (
    <a className="fy-peer-open" href={to} onClick={open}>
      Open chat
      <span aria-hidden="true"> ›</span>
      <span className="sr-only"> with {displayCallsign(agent.name)}</span>
    </a>
  );
}

/**
 * A ferret's message at rest: the sender chip above and the first line (about 120 characters) here, with
 * "Show more" for the rest. A message that fits in its preview has nothing to open, so no control shows.
 * The control itself lives on the foot (`PeerMessageRow`), which owns the open state and `detailId` —
 * the id of the text the control opens — because the two must name the same text from two places.
 */
function PeerBody({
  children,
  detailId,
  open,
  preview,
  truncated,
}: {
  readonly children: ReactNode;
  readonly detailId: string;
  readonly open: boolean;
  readonly preview: string;
  readonly truncated: boolean;
}) {
  if (!truncated) return <>{children}</>;
  return open ? (
    <div id={detailId}>{children}</div>
  ) : (
    <p className="fy-peer-preview" data-peer-preview="" id={detailId}>
      {preview}
    </p>
  );
}

export function PeerMessageRow({
  entry,
  peer,
  rhythm,
  body,
  text,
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
  const framed = body === undefined ? stripFraming(entry.text).body : '';
  // A short message with files names them in a list under the words (the delivered copies): the words and the files, never the path.
  // A ferret's words are Markdown and are never offered to the panels that draw the OWNER's words.
  const files = useOwnMessageFiles(framed, entry.send);
  const filesSource = useHandoffSource();
  const words = body === undefined ? (files?.message ?? framed) : text;
  const name = displayCallsign(peer.name);
  const agent = provedPeer(surface, peer);
  const kind = KIND_LABEL[peer.kind];
  // The message's two quiet controls — "Show more" for a bulky one, the sender's own conversation —
  // and where this send is, as the same small receipt mark the reader's own bubbles wear.
  const [open, setOpen] = useState(false);
  const detailId = useId();
  const { preview, truncated } = peerPreview(words ?? '');
  return (
    <article
      className="fy-message fy-message-peer"
      data-peer={peer.name}
      data-peer-kind={peer.kind}
      data-transcript-kind="user"
      {...rhythm}
    >
      <header>
        <span aria-hidden="true" className="fy-peer-avatar">
          {name.charAt(0)}
        </span>
        <span className="sr-only">Message from ferret</span>
        <PeerName peer={peer} surface={surface} />
        <span className="fy-peer-role">ferret</span>
        {kind === undefined ? null : (
          <span className="fy-peer-kind" data-peer-kind={peer.kind}>
            {kind}
          </span>
        )}
        {peer.label === undefined ? null : (
          <span className="fy-peer-label" data-peer-label={peer.label}>
            {peer.label}
          </span>
        )}
      </header>
      <PeerBody detailId={detailId} open={open} preview={preview} truncated={truncated}>
        {body ??
          (files === null ? (
            <Markdown className="fy-peer-body" text={framed} {...surface} />
          ) : (
            <>
              {files.message.trim() === '' ? null : (
                <Markdown className="fy-peer-body" text={files.message} {...surface} />
              )}
              <HandoffFiles attachments={files.attachments} source={filesSource} />
            </>
          ))}
      </PeerBody>
      {/* The whole foot is ONE row — the controls at the left, the time and ticks pushed to the right
          (`MessageFooter`'s `lead`, the handoff's "via turn file" move) — where each used to take a
          row of its own under the message. */}
      <MessageFooter
        clock={clockOfInstant(entry.at)}
        lead={
          truncated || agent !== null ? (
            <span className="fy-peer-controls">
              {truncated ? (
                <button
                  aria-controls={detailId}
                  aria-expanded={open}
                  className="fy-peer-more"
                  data-peer-more=""
                  onClick={() => setOpen(current => !current)}
                  type="button"
                >
                  {open ? 'Show less' : 'Show more'}
                </button>
              ) : null}
              {truncated && agent !== null ? (
                <span aria-hidden="true" className="fy-peer-sep">
                  ·
                </span>
              ) : null}
              {agent === null ? null : <OpenConversation agent={agent} surface={surface} />}
            </span>
          ) : undefined
        }
        record={entry.send}
        side="other"
      />
    </article>
  );
}

export function SystemNoticeRow({ entry, rhythm }: { readonly entry: TranscriptEntry; readonly rhythm: Rhythm }) {
  const framed = stripFraming(entry.text);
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
      <Markdown className="fy-system-text" text={framed.body} />
      <MessageFooter clock={clockOfInstant(entry.at)} side="other" />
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
      <span className="fy-system-text">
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
      <span className="fy-system-text">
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
  const surface = useReferenceSurface();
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
      <Markdown className="fy-system-text" text={linkNudgePullRequests(stripFraming(text).body, tasks)} {...surface} />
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

/**
 * Any message Ferretry itself typed into a ferret's chat — a Warden nudge, an agenda reminder, a delivery
 * notice — as one compact system line: the part of Ferretry's icon, its name, one line of what it said, and
 * the rest behind "Show". Who sent it is the sender metadata, never a tag in the words; never an owner bubble.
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
  const { line, long } = ferretryLine(stripFraming(text).body);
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
          Ferretry · {feature}
        </span>
        <span aria-hidden="true"> · </span>
        <span className="fy-system-line">{line}</span>
        {long ? (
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
        ) : null}
      </span>
      <MessageFooter clock={clockOfInstant(entry.at)} side="other" />
      {open ? (
        <div className="fy-system-detail" data-ferretry-detail="" data-system-detail="" id={detailId}>
          <p>{stripFraming(text).body}</p>
        </div>
      ) : null}
    </div>
  );
}
