import { harnessFrom } from '../lib/harnesses.ts';
import { randomUUID } from 'node:crypto';
import type { FerretId } from '@ferretry/kernel/contract';
import type { FerretsApi, Harness } from '../../contract/index.ts';
import type { BuiltWorktrees } from '../modules/worktrees.ts';
import type { SessionFiles } from '../modules/session-files.ts';
import { parseSessionId } from '../lib/session-id.ts';
import { turnFileOfInstruction } from '../lib/protocol/turn-handoff.ts';
import { ForkService, type ForkPorts, type ForkWorktrees } from '../lib/forks/fork-service.ts';
import type { FeatureContribution, FerretsContext, FerretsFeature } from './types.ts';

/** The plugin that owns the fork route and its form, so the only one that forks a ferret. */
const CONVERSATION_PLUGIN = 'conversation';

/** The managed worktrees a fork cuts a checkout from: this daemon's own host, or none while it hosts none. */
export function forkWorktrees(built: BuiltWorktrees | undefined): ForkWorktrees | undefined {
  const gateway = built?.gateway;
  if (built === undefined || gateway === undefined) return undefined;
  return {
    inspect: async folder => {
      const checkout = await gateway.inspect(folder);
      if (!checkout.repo) throw new Error(`it is ${checkout.kind === 'missing' ? 'missing' : 'not a Git repository'}`);
      if (checkout.head === undefined) throw new Error('it has no commit yet');
      return { head: checkout.head };
    },
    create: async request => {
      const made = await built.service.create({ ...request });
      return { cwd: made.cwd, worktree: { path: made.worktree.path, branch: made.worktree.branch } };
    },
    discard: async worktree => {
      // Brand new and never started in: its branch holds exactly the source's HEAD (the source keeps those commits).
      await built.service.remove({
        path: worktree.path,
        overrides: ['accept_unpushed_commits'],
        deleteBranch: true,
        confirmations: ['delete_unpushed_branch', 'delete_unmerged_branch'],
      });
    },
  };
}

/** The turn document a pointer line names: `…/sessions/<ferret>/turns/turn-001.md`. */
const TURN_DOCUMENT = /\/sessions\/[^/\s"\\]+\/turns\/turn-(\d{3,})\.md$/u;

/** The turn a message names when it is, WHOLE, the pointer line the daemon types for a delivered turn; else nothing. */
function pointedTurn(message: string): number | undefined {
  const path = turnFileOfInstruction(message);
  const found = path === undefined ? undefined : TURN_DOCUMENT.exec(path)?.[1];
  return found === undefined ? undefined : Number(found);
}

const object = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;

/** Ferretry's own channel: a record the harness writes as meta but that carries a person's or the daemon's words. */
const fromFerretryChannel = (origin: unknown): boolean => {
  const { kind, server } = object(origin) ?? {};
  return kind === 'channel' && server === 'ferretry';
};

/** The text pieces of a message body: a string, or each `text` block of a block list (a tool result or image has none). */
function textsOf(content: unknown): readonly string[] {
  const parts = Array.isArray(content) ? content : [content];
  return parts.flatMap((part: unknown) => {
    const text = typeof part === 'string' ? part : object(part)?.type === 'text' ? object(part)?.text : undefined;
    return typeof text === 'string' && text.trim() !== '' ? [text] : [];
  });
}

/**
 * The words of one record that is a PERSON DELIVERY, else nothing: the same classification Claude Code's own fork cut uses
 * to count a turn (`startsTurn` in the claude-code harness's `fork.ts`). That function lives in a plugin Ferrets cannot
 * import, so the rule is spelled here and pinned to the real cut by claude-code's `claude-harness-fork.test.ts` (a record
 * the cut does not count as a turn must point at nothing here). A record counts when it is a queued prompt drained from a
 * person's or Ferretry's channel, or a `user` record that the harness did NOT write: not a compaction summary, and not
 * `isMeta`, `isVisibleInTranscriptOnly` or an `origin` other than `human` (a skill body, a task notification, a hook's
 * text) — except Ferretry's own channel, which is meta in form and a message in substance.
 */
function deliveredTexts(record: unknown): readonly string[] {
  const one = object(record);
  if (one === undefined) return [];
  if (one.type === 'attachment') {
    const queued = object(one.attachment);
    const origin = object(queued?.origin);
    return queued?.type === 'queued_command' &&
      queued.commandMode === 'prompt' &&
      (origin?.kind === 'human' || fromFerretryChannel(origin))
      ? textsOf(queued.prompt)
      : [];
  }
  if (one.type !== 'user' || one.isCompactSummary === true) return [];
  const kind = object(one.origin)?.kind;
  if (
    !fromFerretryChannel(one.origin) &&
    (one.isMeta === true ||
      one.isVisibleInTranscriptOnly === true ||
      (typeof kind === 'string' && kind !== '' && kind !== 'human'))
  )
    return [];
  return textsOf(object(one.message)?.content);
}

/**
 * The turn numbers a conversation's PERSON records point at: a person-delivery record (see {@link deliveredTexts}) whose whole text is the
 * pointer line the daemon types for a delivered turn, whichever ferret's folder it names. Free text is never scanned: a
 * filename inside an answer, a tool result or a sentence the person typed points at nothing, so only a delivery the fork
 * really retains makes its document travel.
 */
export function pointedTurns(conversation: Uint8Array): ReadonlySet<number> {
  const turns = new Set<number>();
  for (const line of new TextDecoder().decode(conversation).split('\n')) {
    let record: unknown;
    try {
      record = JSON.parse(line);
    } catch {
      continue;
    }
    for (const text of deliveredTexts(record)) {
      const turn = pointedTurn(text);
      if (turn !== undefined) turns.add(turn);
    }
  }
  return turns;
}

/**
 * What a fork's cut conversation points at, through the delivery records it retains, that lives in the SOURCE ferret's session folder: its turn documents. A message
 * the person sent as a file reads, in the conversation, as "Read the file …/turns/turn-001.md now…", and the chat shows the
 * person's words by reading that document from the ferret's OWN folder, so the fork gets the source's documents under the
 * same numbers, but ONLY the ones the fork's retained conversation points at: whatever the person said after the cut is
 * never copied, so it cannot enter the fork's store or its recovery. A number the fork holds is never replaced, however a
 * write of it races this one (the copy only creates). The source is only read; when the retained conversation cannot be
 * read nothing is copied, and a failure is logged (ids only): the fork stands, its chat saying plainly that the file can
 * no longer be read.
 */
export function forkInherit(
  files: Pick<SessionFiles, 'turnStore'>,
  log: {
    readonly warn: (
      message: string,
      fields?: Readonly<Record<string, string | number | boolean | null | undefined>>,
    ) => void;
  },
  retained: (ferret: FerretId) => Promise<Uint8Array | undefined>,
): ForkPorts['inherit'] {
  return async (from, to) => {
    try {
      const [source, target] = [parseSessionId(from), parseSessionId(to)];
      const conversation = await retained(to);
      if (conversation === undefined) {
        log.warn('a fork could not read its retained conversation, so it took no turn documents of its source', {
          from,
          to,
        });
        return;
      }
      const inside = pointedTurns(conversation);
      for (const turn of await files.turnStore(source).list(source, { strict: false }))
        if (inside.has(turn.turn))
          await files.turnStore(target).writeTurnIfAbsent(target, turn.turn, turn.text, turn.by);
    } catch (error) {
      log.warn('a fork could not take the turn documents of its source', {
        from,
        to,
        error: error instanceof Error ? error.name : 'unknown',
      });
    }
  };
}

/** A started ferret's own conversation as its harness keeps it, or nothing when the harness cannot say. */
export function retainedConversation(
  harnessOf: (ferret: FerretId) => Pick<Harness, 'packConversation'> | undefined,
): (ferret: FerretId) => Promise<Uint8Array | undefined> {
  return async ferret => {
    try {
      const packed = await harnessOf(ferret)?.packConversation?.(ferret);
      return packed?.ok === true ? packed.value.bytes : undefined;
    } catch {
      return undefined;
    }
  };
}

/** Only Conversation forks; every other needer is handed the port without `forks`. */
export function forkPortFor(needer: string, port: Partial<FerretsApi>): Partial<FerretsApi> {
  const { forks, ...rest } = port;
  return needer === CONVERSATION_PLUGIN && forks !== undefined ? { ...rest, forks } : rest;
}

/**
 * Fork a ferret's conversation into a new ferret (`FerretsApi.forks`, c58-37 PR8): the harness cuts the conversation
 * (`Harness.fork`), Ferrets starts a new ferret on the cut. It adds no route: the fork route is Conversation's, which owns
 * the message selection, the attachments and the form, and calls this.
 */
function register(f: FerretsContext): FeatureContribution | undefined {
  const { registry, service, hooks, late, sessionFiles, log } = f;
  const ports: ForkPorts = {
    source: ferret => {
      const record = registry.get(ferret);
      const title = registry.detailsOf(ferret)?.title;
      return record?.folder === undefined
        ? undefined
        : {
            name: record.name,
            ...(record.loopRun === undefined ? {} : { loopRun: record.loopRun }),
            ...(record.loopRunUnreadable ? { loopRunUnreadable: true as const } : {}),
            harness: record.harness,
            ...(record.runtime === undefined ? {} : { runtime: record.runtime }),
            ...(record.login === undefined ? {} : { login: record.login }),
            folder: record.folder,
            ...(title === undefined ? {} : { title }),
            running: record.state === 'starting' || record.state === 'working',
            ...(registry.detailsOf(ferret)?.options?.secureBrowser === true ? { secureBrowser: true } : {}),
          };
    },
    mayTouch: (caller, target) => registry.mayTouch(caller, target),
    harness: key => {
      return harnessFrom(hooks, key);
    },
    start: async (request, origin, admission) => await service.start(request, origin, admission),
    worktrees: () => forkWorktrees(late.worktrees),
    inherit: forkInherit(
      sessionFiles,
      log,
      retainedConversation(ferret => {
        const key = registry.get(ferret)?.harness;
        return key === undefined ? undefined : harnessFrom(hooks, key);
      }),
    ),
    newId: () => randomUUID(),
  };
  const forks = new ForkService(ports);
  return {
    port: {
      forks: {
        fork: async (from, at, options, caller) => {
          await service.get(from, { forLaunch: true }); // A fork is a start door; ordinary reads stay in memory.
          return await forks.fork(from, at, options, caller);
        },
      },
    },
  };
}

export default { id: 'forks', register } satisfies FerretsFeature;
