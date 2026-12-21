import { join } from 'node:path';
import type { FerretId, FerretPrompt, FerretsApi, WorktreeLiveState } from '@ferretry/core-ferrets/contract';
import { applyEvent, NO_FACTS } from '@ferretry/plugin-board/contract';
import type { ConversationApi } from '@ferretry/plugin-conversation/contract';
import type { PullsApi } from '@ferretry/plugin-pulls/contract';
import type {
  DoneCheckPorts,
  DoneFerret,
  DoneReport,
  DoneTask,
  WardenFocusTask,
  WardenSessionView,
} from './lib/index.ts';
import { instantMs } from './lib/time.ts';
import { isTerminalStatus } from './lib/types.ts';
import { readSends } from './stuck-ports.ts';

/** What the facts read needs from the rest of the Warden. */
export interface DoneFactsDeps {
  readonly ferrets: Pick<
    FerretsApi,
    'get' | 'prompt' | 'handle' | 'harness' | 'workFolder' | 'managedWorktrees' | 'repoWorktrees'
  >;
  readonly conversation: Pick<ConversationApi, 'queue' | 'sends' | 'passiveRead'>;
  /** The ferret's focus task with its lanes; `undefined` when Board is off, it has none or it could not be read. */
  focusTask(sessionId: string): Promise<WardenFocusTask | undefined>;
  /** Why a person's hands are on it, or `undefined` (the stuck ladder's own check: a check that cannot be made answers a reason). */
  held(sessionId: string): Promise<string | undefined>;
  /** Pulls, when it is on: GitHub's own answer for a PR's branch, asked afresh. Off: no reviewer is ever stopped. */
  readonly pulls?: () => Pick<PullsApi, 'branchPulls'> | undefined;
}

/**
 * Whether Git's live state of a checkout shows its work pushed: it has an upstream, nothing ahead of it, nothing staged, unstaged,
 * untracked or conflicted, no dirty submodule, a status that fit the read budget, and not one fact it could not establish.
 */
export function livePushed(live: WorktreeLiveState): boolean {
  const { status } = live;
  return (
    status !== undefined &&
    !status.truncated &&
    !status.staged &&
    !status.unstaged &&
    !status.untracked &&
    !status.conflicted &&
    !status.dirtySubmodule &&
    live.undetermined.length === 0 &&
    live.upstream !== undefined &&
    live.ahead === 0
  );
}

/**
 * Where the ferret's own work stands, read live from Ferrets: its work folder names one checkout of the managed registry (none
 * named: it has no checkout of its own), then Git is read for that repository and the row must list THIS ferret standing in
 * it. Two registry rows, a listing cut short, a row that is missing, not this ferret's or not clean and level with its
 * upstream, or any read that throws or answers nothing is `unproven`: unknown is never "pushed".
 */
export async function workOf(
  deps: Pick<DoneFactsDeps, 'ferrets'>,
  id: FerretId,
): Promise<Pick<DoneFerret, 'work' | 'workHead'>> {
  const unproven = { work: 'unproven' } as const;
  try {
    const { managedWorktrees, repoWorktrees } = deps.ferrets;
    if (managedWorktrees === undefined) return unproven;
    const folder = (await deps.ferrets.workFolder(id))?.folder;
    if (folder === undefined) return unproven;
    // The ferret may stand BELOW its checkout's root (the fork keeps where it was taken from): Ferrets matches it the same way.
    const owned = (await managedWorktrees.call(deps.ferrets)).filter(
      row => (row.path === folder || join(row.path, row.relativeCwd) === folder) && row.removedAt === undefined,
    );
    const [own] = owned;
    if (own === undefined) return { work: 'none' };
    if (owned.length !== 1 || repoWorktrees === undefined) return unproven;
    const listing = await repoWorktrees.call(deps.ferrets, own.commonDirectory);
    if (listing.truncated) return unproven;
    const rows = listing.worktrees.filter(row => row.path === own.path);
    const [row] = rows;
    return rows.length === 1 &&
      row !== undefined &&
      row.ferrets?.some(ferret => ferret.id === id) === true &&
      livePushed(row.live)
      ? { work: 'pushed', workHead: row.live.head }
      : unproven;
  } catch {
    return unproven;
  }
}

/**
 * Whether the ferret's composer is provably empty RIGHT NOW: one fresh read of its pane (Ferrets' `observe`) at a ready prompt,
 * not mid-work, behind no dialog, with nothing typed and nobody typing. A refused, missing or throwing read is `false`.
 */
export async function composerEmptyOf(deps: Pick<DoneFactsDeps, 'ferrets'>, id: FerretId): Promise<boolean> {
  try {
    const seen = await (await deps.ferrets.harness?.(id))?.observe?.();
    if (seen?.ok !== true) return false;
    const pane = seen.value;
    return (
      pane.alive &&
      !pane.dead &&
      pane.promptReady &&
      !pane.activeWork &&
      pane.startupParked !== true &&
      pane.blockingPrompt === undefined &&
      (pane.draft === undefined || pane.draft === '') &&
      pane.typing !== true
    );
  } catch {
    return false;
  }
}

/**
 * The instant Mailbox DELIVERED a send (ms): the transcript record that proves it, as the ledger cites it (the record's own
 * instant, else the one it was observed). Never the acceptance, and never the instant the fate was written. `undefined` when
 * the send is not delivered or cites no instant.
 */
const deliveredAtOf = (send: Awaited<ReturnType<typeof readSends>>[number]): number | undefined =>
  send.fate !== 'delivered' ? undefined : instantMs(send.evidence?.originatedAt ?? send.evidence?.observedAt);

/**
 * What the ferret sent its lead that Mailbox delivered, read from the LEAD's own ledger (a send names its sender session),
 * whole: its words and when each was accepted and delivered. A ferret with no lead, a ledger that cannot be read in full, or a
 * delivered message that cites no delivery instant is `undefined`.
 */
export async function reportsOf(
  conversation: DoneFactsDeps['conversation'],
  id: string,
  lead: string | undefined,
): Promise<readonly DoneReport[] | undefined> {
  if (lead === undefined) return undefined;
  try {
    const sends = await readSends(conversation as ConversationApi, lead as FerretId, true);
    const reports: DoneReport[] = [];
    for (const send of sends) {
      if (send.from !== id || send.senderKind !== 'agent' || send.fate !== 'delivered') continue;
      const acceptedAtMs = instantMs(send.acceptedAt);
      const deliveredAtMs = deliveredAtOf(send);
      if (acceptedAtMs === undefined || deliveredAtMs === undefined) return undefined;
      reports.push({ text: send.message, acceptedAtMs, deliveredAtMs });
    }
    return reports;
  } catch {
    return undefined;
  }
}

/** Every send the ferret was sent, whole; `undefined` when its ledger could not be read in full. */
type Ledger = Awaited<ReturnType<typeof readSends>> | undefined;

/**
 * When the ferret's current turn began (ms), as far as its ledger shows: the later of its launch and the last message a person
 * or a ferret had DELIVERED to it (the Warden's own notices start no turn of theirs and do not count). A turn a person starts
 * by typing in its pane leaves no send and is not seen. `undefined` when its launch or its ledger could not be read in full.
 */
export function turnStartOf(sends: Ledger, launchedAt: string | undefined): number | undefined {
  const launched = instantMs(launchedAt);
  if (launched === undefined || sends === undefined) return undefined;
  const delivered = sends
    .filter(send => send.senderKind === 'agent' || send.senderKind === 'human')
    .map(deliveredAtOf)
    .filter((at): at is number => at !== undefined);
  return Math.max(launched, ...delivered);
}

/**
 * Its one open PR as GitHub says it right now, asked of Pulls for the PR's own branch (Pulls reads through its one client, with
 * its budget): the latest PR of that branch must be this very PR. A task with other than one open PR, a missing project,
 * repository or branch, Pulls off, a refusal, `unknown`, `none` or another PR is `undefined`: unknown is never "open".
 */
export async function pullOf(pulls: DoneFactsDeps['pulls'], task: DoneTask): Promise<DoneFerret['pull']> {
  const open = task.prs.filter(pr => pr.state === 'open');
  const [pr] = open;
  if (open.length !== 1 || pr === undefined || task.projectId === undefined) return undefined;
  const [owner, name, ...rest] = (pr.repo ?? '').split('/');
  if (owner === undefined || owner === '' || name === undefined || name === '' || rest.length > 0) return undefined;
  if (pr.branch === undefined) return undefined;
  try {
    const api = pulls?.();
    if (api === undefined) return undefined;
    const answers = await api.branchPulls(task.projectId, { owner, name }, [pr.branch]);
    const [answer] = answers;
    if (answers.length !== 1 || answer?.outcome !== 'pull' || answer.branch !== pr.branch) return undefined;
    const { pull } = answer;
    return { number: pull.number, state: pull.state, headSha: pull.headSha, draft: pull.draft, ci: pull.ci };
  } catch {
    return undefined;
  }
}

/** Live ferrets started under `id`, however deep (a loop in the records ends the walk). */
export function liveHelpersOf(id: string, fleet: readonly WardenSessionView[]): number {
  const seen = new Set<string>([id]);
  let frontier = [id];
  let live = 0;
  while (frontier.length > 0) {
    const next: string[] = [];
    for (const session of fleet) {
      const parent = session.config.parent;
      if (parent === undefined || !frontier.includes(parent) || seen.has(session.config.id)) continue;
      seen.add(session.config.id);
      next.push(session.config.id);
      if (!isTerminalStatus(session.state.status)) live += 1;
    }
    frontier = next;
  }
  return live;
}

/**
 * The task as the rule reads it. Board's view carries no `facts`, and a history window holds the structural events beside the
 * newest few; so "sent back" is folded from the window with Board's own `applyEvent`, and only when the window opens at the
 * task's `created` event. A window that does not, or a lane the board has no name for, is an incomplete reading: it refuses.
 */
export function doneTaskOf(focus: WardenFocusTask): DoneTask {
  const { task, laneSet } = focus;
  const category = laneSet?.lanes.find(lane => lane.id === task.laneId)?.category;
  const opensAtCreation = task.history[0]?.type === 'created';
  const sentBack = instantMs(task.history.reduce(applyEvent, NO_FACTS).sentBackAt ?? undefined);
  return {
    id: task.id,
    category,
    prs: task.links.prs.map(pr => ({
      number: pr.number,
      state: pr.state,
      mergedAtMs: instantMs(pr.mergedAt ?? undefined),
      repo: pr.repo,
      branch: pr.headRefName,
    })),
    sentBackAtMs: sentBack,
    projectId: task.projectId,
    docLinked: task.links.docs.length > 0,
    complete: category !== undefined && opensAtCreation,
  };
}

/** How many potentially passive sends the unread look reads at most: more is not provable, so it refuses. */
const MAX_PASSIVE_PROBES = 100;

/**
 * Whether a message to the ferret is queued, accepted and not yet delivered, a draft typed and not sent, held, or a PASSIVE
 * notice (a lead's) that no turn has carried yet: Mailbox marks it delivered when it appends it, so delivery proves nothing
 * about reading. Passive receipts are direct daemon sends; every delivered send that could be one is asked of Mailbox's
 * own `passiveRead` ledger, without expiry. Unknown status, truncated pagination or exceeded bounds refuse.
 */
async function pendingOf(
  conversation: DoneFactsDeps['conversation'],
  id: FerretId,
  ledger: Promise<Ledger>,
): Promise<'none' | 'some' | 'unknown'> {
  try {
    const [queue, sends] = await Promise.all([conversation.queue(id), ledger]);
    if (sends === undefined) return 'unknown';
    if (queue.messages.length > 0) return 'some';
    if (
      sends.some(
        send => send.typedNotSent === true || send.fate === 'accepted' || send.fate === 'queued' || send.held === true,
      )
    )
      return 'some';
    const delivered = sends.filter(
      send =>
        send.fate === 'delivered' &&
        (send.senderKind === undefined || send.senderKind === 'daemon') &&
        (send.path === undefined || send.path === 'direct'),
    );
    if (delivered.length === 0) return 'none';
    if (conversation.passiveRead === undefined || delivered.length > MAX_PASSIVE_PROBES) return 'unknown';
    const reads = await Promise.all(delivered.map(send => conversation.passiveRead?.(id, send.sendId)));
    if (reads.some(read => read === 'unread')) return 'some';
    return reads.every(read => read === 'read' || read === 'absent') ? 'none' : 'unknown';
  } catch {
    return 'unknown';
  }
}

/** Since when the ferret sits at its prompt with nothing asked, or `undefined`: working, asked something, or not known. */
const idleSinceOf = (asked: FerretPrompt | undefined): string | undefined =>
  asked?.turnState === 'your-turn' &&
  asked.permissionRequest === undefined &&
  asked.dialog === undefined &&
  asked.prompt === undefined
    ? asked.turnStateAt
    : undefined;

/** The facts that change under a person's or the ferret's own hands, read again alone as the very last thing before an act. */
export function doneLast(
  deps: Pick<DoneFactsDeps, 'ferrets' | 'held'>,
): Pick<DoneCheckPorts, 'held' | 'idleSince' | 'composerEmpty'> {
  return {
    held: async id => await deps.held(id),
    composerEmpty: async id => await composerEmptyOf(deps, id as FerretId),
    idleSince: async id => idleSinceOf(await deps.ferrets.prompt?.(id as FerretId)),
  };
}

/**
 * One ferret's facts for the done check, read NOW from Ferrets (its state, mode, declared waits and long work, whether it said
 * done, its runner handle, what its screen asks), Conversation (a queued, unsent or unread message), Board (its task) and the
 * stuck ladder's own hold check. "At its prompt" is POSITIVE: Ferrets must say `idle` AND its prompt must say `your-turn` with
 * nothing asked; a working, unknown or empty prompt (Ferrets answers `{}` when it cannot read) is not idle. Any read that
 * throws, or answers nothing, makes the fact `unknown` or the whole read `undefined`: a refusal.
 */
export function doneFacts(deps: DoneFactsDeps): DoneCheckPorts['facts'] {
  return async (session, fleet): Promise<DoneFerret | undefined> => {
    const id = session.config.id;
    const [found, asked, handle] = await Promise.all([
      deps.ferrets.get(id as FerretId),
      deps.ferrets.prompt?.(id as FerretId),
      deps.ferrets.handle(id as FerretId),
    ]);
    if (found === undefined || asked === undefined || handle === undefined) return undefined;
    const idleSince =
      found.state === 'idle' && session.state.turnState === 'your-turn' ? idleSinceOf(asked) : undefined;
    // Its own ledger, read once: the pending look and the turn's start both read it.
    const ledger: Promise<Ledger> = readSends(deps.conversation as ConversationApi, id as FerretId, true).catch(
      () => undefined,
    );
    const [pending, held, focus, where, reports, sends] = await Promise.all([
      pendingOf(deps.conversation, id as FerretId, ledger),
      deps.held(id).catch(() => 'whether a person holds it could not be read'),
      deps.focusTask(id).catch(() => undefined),
      workOf(deps, id as FerretId),
      reportsOf(deps.conversation, id, session.config.parent),
      ledger,
    ]);
    const turnStartMs = turnStartOf(sends, session.config.createdAt);
    const task = focus === undefined ? undefined : doneTaskOf(focus);
    // Asked of GitHub only for a ferret that is otherwise a candidate: in Review (a reviewer with its review linked), and
    // something sent to its lead.
    const pull =
      task === undefined || task.category !== 'review' || (found.purpose === 'review' && !task.docLinked)
        ? undefined
        : reports === undefined || reports.length === 0
          ? undefined
          : await pullOf(deps.pulls, task);
    return {
      sessionId: id,
      name: session.config.teammate ?? id,
      // A new pane is a new life. Handle reuse after a server restart is refused by the changed prompt turn stamp.
      launch: handle,
      handle,
      state: found.state,
      mode: found.mode ?? 'interactive',
      reviewer: found.purpose === 'review',
      waiting: found.waiting !== undefined,
      ...(found.working === undefined ? {} : { workingUntil: found.working.until }),
      finished: found.finishedAt !== undefined,
      ...where,
      reports,
      turnStartMs,
      ...(pull === undefined ? {} : { pull }),
      ...(idleSince === undefined ? {} : { idleSince }),
      liveHelpers: liveHelpersOf(id, fleet),
      pending,
      held,
      task,
    };
  };
}

/**
 * The roster read afresh and proved COMPLETE: Ferrets must say it answers the whole roster (`rosterComplete` true; absent or
 * false is incomplete), and the read must not throw. A helper that is missing from an incomplete roster would otherwise go
 * uncounted.
 */
export function doneFresh(deps: {
  readonly rosterComplete: () => Promise<boolean>;
  readonly fleet: () => Promise<readonly WardenSessionView[]>;
}): DoneCheckPorts['fresh'] {
  return async () => {
    try {
      if ((await deps.rosterComplete()) !== true) return undefined;
      const fleet = await deps.fleet();
      // The roster can change while it is read: complete before AND after.
      return (await deps.rosterComplete()) === true ? fleet : undefined;
    } catch {
      return undefined;
    }
  };
}
