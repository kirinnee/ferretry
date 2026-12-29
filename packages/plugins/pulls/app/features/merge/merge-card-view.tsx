/**
 * THE MERGE CARD, DRAWN: what the daemon read of one pull request, one button that merges it, and why there is none when it cannot be
 * merged. It decides nothing (`merge-card.ts`), so the same facts look the same in the chat, on the agenda and on every device.
 * A title, a branch and a login are strangers' words: plain text, never Markdown and never a link. A sign nobody sees stands by its number, and
 * each is held in its own direction (`bdi`), so none turns a word of ours round.
 */
import { Button, RouteLink, Spinner } from '@ferretry/app/ui';
import { everySignSeen } from '@ferretry/std';
import { Check, GitMerge, GitPullRequest, TriangleAlert } from 'lucide-react';
import type { MouseEvent, ReactNode } from 'react';
import { CARD_WORDS, type CardStand, type MergeCard, type MergeMethod } from '../../../contract/index.ts';
import type { CiStatus } from '../../../contract/wire.ts';
import { StatusIcon } from '../ci-run/ci-status.tsx';

/** What the press has come to. `moved`: the facts changed under the reader, who looks again before anything can be pressed. */
export type CardPress =
  | { readonly status: 'idle' | 'moved' | 'sending' | 'unknown' }
  | { readonly status: 'failed'; readonly message: string };

/** How it merges, said beside the account under the button. */
const CARD_METHOD: Readonly<Record<MergeMethod, string>> = {
  merge: 'With a merge commit',
  squash: 'Squashed into one commit',
  rebase: 'Rebased, commit by commit',
};
/** Checks that run or failed are said ON the button, which then does nothing. */
const HELD_BUTTON: Partial<Record<CardStand, string>> = {
  'checks-running': 'Checks running',
  'checks-failed': 'Checks failed',
  conflicts: 'Conflicts',
};
export const UNREVIEWED_WORDS = "The ferrets' review of this version is not finished.";
const FAILED_WORDS = 'GitHub lets it be merged all the same.';
export const MOVED_WORDS = 'It changed since you looked.';
/** A press that did not count, because the box had only just come up or moved under the finger. */
export const TOO_SOON_WORDS = 'That press came too soon. Press again.';
export const NOT_THIS_DEVICE = 'This device may not merge. Merge on another one, or at the computer.';
const CARD_UNKNOWN_WORDS = 'GitHub did not answer, so it is not known whether this merged.';

/** A stranger's words as they are, with nothing unseen in them. */
function Theirs({ children }: { readonly children: string }) {
  return <bdi>{everySignSeen(children.replaceAll(/\s+/gu, ' '))}</bdi>;
}

const counted = (count: number, one: string): string => `${count} ${one}${count === 1 ? '' : 's'}`;

/** The checks in one line. None is said as none: a repository without checks has not passed any. */
function checksLine(checks: MergeCard['checks']): {
  readonly words: string;
  readonly status: CiStatus;
} {
  if (checks === undefined) return { words: 'The checks could not be read', status: 'queued' };
  const { total, failed, waiting } = checks;
  if (total === 0) return { words: 'No checks ran', status: 'skipped' };
  if (failed > 0) return { words: `${failed} of ${counted(total, 'check')} failed`, status: 'failed' };
  if (waiting > 0) return { words: `${waiting} of ${counted(total, 'check')} still running`, status: 'running' };
  return { words: total === 1 ? '1 check passed' : `All ${total} checks passed`, status: 'passed' };
}

/** The box's one button: what it says, what a press does, and whether something holds it. */
export interface CardAct {
  readonly does: 'merge' | 'look';
  readonly label: string;
  readonly held: boolean;
}

/** The one button the box offers as it stands, or none. */
export function actOf({
  card,
  press,
  refused,
  rereading,
}: {
  readonly card: MergeCard;
  readonly press: CardPress;
  readonly refused: boolean;
  readonly rereading: boolean;
}): CardAct | undefined {
  if (press.status === 'moved') return { does: 'look', label: 'Show the new version', held: false };
  if (press.status === 'unknown') return { does: 'look', label: 'Look again', held: false };
  if (card.stand === 'merged' || card.stand === 'closed' || card.stand === 'switched-off' || refused) return undefined;
  const sending = press.status === 'sending';
  return {
    does: 'merge',
    label: sending ? 'Merging…' : (HELD_BUTTON[card.stand] ?? (press.status === 'failed' ? 'Try again' : 'Merge')),
    held: sending || rereading || card.stand !== 'ready',
  };
}

export interface MergeCardViewProps {
  readonly card: MergeCard;
  readonly press: CardPress;
  /** The daemon has said that this device may not merge: no button, and one line instead of how and as whom. */
  readonly refused?: boolean;
  /** It is being read again after a press: nothing can be pressed until it has been. */
  readonly rereading?: boolean;
  /** The last press did not count: it came right after the box came up or moved. */
  readonly tooSoon?: boolean;
  /** The page around it draws the button (`onAct`), so the box draws none. */
  readonly actElsewhere?: boolean;
  readonly onMerge: () => void;
  readonly onLookAgain: () => void;
  /** The pull request's own page, at its files. */
  readonly to: string | undefined;
  readonly onOpen?: (event: MouseEvent<HTMLAnchorElement>) => void;
}

function Said({ tone, children }: { readonly tone: 'warn' | 'err' | 'ok'; readonly children: ReactNode }) {
  const Icon = tone === 'ok' ? Check : TriangleAlert;
  const colour = tone === 'ok' ? 'text-ok' : tone === 'err' ? 'text-err' : 'text-warn';
  return (
    <span className={`flex items-start gap-xs text-ui ${colour}`} role="status">
      <Icon aria-hidden="true" className="mt-0.5 shrink-0" size={14} />
      <span className="min-w-0 break-words">{children}</span>
    </span>
  );
}

export function MergeCardView({
  card,
  press,
  refused = false,
  rereading = false,
  tooSoon = false,
  actElsewhere = false,
  onMerge,
  onLookAgain,
  to,
  onOpen,
}: MergeCardViewProps) {
  const checks = checksLine(card.checks);
  const where = `${card.repo.owner}/${card.repo.name} #${card.number}`;
  const sending = press.status === 'sending';
  const over = card.stand === 'merged' || card.stand === 'closed';
  const held = HELD_BUTTON[card.stand];
  const act = actElsewhere ? undefined : actOf({ card, press, refused, rereading });
  // GitHub holds no merge for them, so they are said and do not take the button away.
  const failedChecks = card.stand === 'ready' && (card.checks?.failed ?? 0) > 0;
  const warned = card.unreviewed === true || card.fork !== undefined || failedChecks;
  const said = card.stand === 'ready' || held !== undefined ? undefined : (card.words ?? CARD_WORDS[card.stand]);
  return (
    // biome-ignore lint/a11y/useSemanticElements: a fieldset is no phrasing element, and the card stands in a line of a text.
    <span
      aria-label={`Merge ${where}`}
      role="group"
      className="kt-panel grid w-full max-w-2xl gap-sm p-panel"
      data-merge-card={card.stand}
      data-merge-card-press={press.status}
    >
      <span className="grid min-w-0 gap-1">
        <span className="flex min-w-0 items-center gap-xs text-meta text-muted">
          <GitPullRequest aria-hidden="true" className="shrink-0" size={14} />
          <span className="min-w-0 truncate">{where}</span>
        </span>
        <span className="block min-w-0 break-words font-medium text-body text-fg">
          <Theirs>{card.title}</Theirs>
        </span>
        <span className="block min-w-0 break-words text-meta text-muted" data-merge-card-into="">
          <Theirs>{card.headRef}</Theirs> into{' '}
          <strong className="font-medium text-fg">
            <Theirs>{card.baseRef}</Theirs>
          </strong>{' '}
          by @<Theirs>{card.author.login}</Theirs>
        </span>
        {card.fork === undefined ? null : (
          <span className="block text-meta text-warn" data-merge-card-fork="">
            From a fork of @<Theirs>{card.fork}</Theirs>
          </span>
        )}
      </span>
      <span className="flex min-w-0 flex-wrap items-center gap-x-md gap-y-1 text-meta text-muted">
        <span>
          {counted(card.changedFiles, 'file')} <span className="text-ok">+{card.additions}</span>{' '}
          <span className="text-err">−{card.deletions}</span>
        </span>
        {failedChecks ? null : (
          <span className="inline-flex items-center gap-1" data-merge-card-checks={checks.status}>
            <StatusIcon size={14} status={checks.status} />
            {checks.words}
          </span>
        )}
      </span>
      {failedChecks ? (
        <Said tone="warn">
          {checks.words}. {FAILED_WORDS}
        </Said>
      ) : null}
      {press.status === 'moved' ? (
        <Said tone="warn">{MOVED_WORDS}</Said>
      ) : press.status === 'unknown' ? (
        <Said tone="warn">{CARD_UNKNOWN_WORDS}</Said>
      ) : press.status === 'failed' ? (
        <Said tone="err">{everySignSeen(press.message)}</Said>
      ) : said === undefined ? null : (
        <Said tone={card.stand === 'merged' ? 'ok' : 'warn'}>{said}</Said>
      )}
      {card.unreviewed === true && !over ? (
        <span className="block text-meta text-warn" data-merge-card-unreviewed="">
          {UNREVIEWED_WORDS}
        </span>
      ) : null}
      <span className="flex flex-wrap items-center gap-sm">
        {act === undefined ? null : act.does === 'look' ? (
          <Button className="min-h-control" onClick={onLookAgain}>
            {act.label}
          </Button>
        ) : (
          <Button
            className="min-h-control"
            data-merge-card-button=""
            disabled={act.held}
            onClick={onMerge}
            // A warning stands above it: the plain button, so the eye stops there first.
            variant={warned ? 'secondary' : 'primary'}
          >
            {sending ? <Spinner size={14} /> : <GitMerge aria-hidden="true" size={14} />}
            {act.label}
          </Button>
        )}
        {to === undefined ? null : (
          <RouteLink
            className="kt-btn min-h-control no-underline"
            {...(onOpen === undefined ? {} : { onClick: onOpen })}
            to={to}
          >
            Open the changes
          </RouteLink>
        )}
      </span>
      {refused && !over && card.stand !== 'switched-off' ? (
        <span className="block text-meta text-muted" data-merge-card-refused="">
          {NOT_THIS_DEVICE}
        </span>
      ) : tooSoon && card.stand === 'ready' && (press.status === 'idle' || press.status === 'failed') ? (
        <span className="block text-meta text-warn" data-merge-card-too-soon="" role="status">
          {TOO_SOON_WORDS}
        </span>
      ) : card.stand === 'ready' && (press.status === 'idle' || press.status === 'failed' || sending) ? (
        <span className="block text-meta text-muted">
          {CARD_METHOD[card.method]}, as @{card.account.login} on GitHub.
        </span>
      ) : null}
    </span>
  );
}
