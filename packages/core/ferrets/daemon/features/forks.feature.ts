import { randomUUID } from 'node:crypto';
import type { FerretId } from '@ferretry/kernel/contract';
import { Harnesses, type FerretsApi, type Harness } from '../../contract/index.ts';
import type { BuiltWorktrees } from '../modules/worktrees.ts';
import type { SessionFiles } from '../modules/session-files.ts';
import { parseSessionId } from '../lib/session-id.ts';
import { turnFileInstruction } from '../lib/protocol/turn-handoff.ts';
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
const POINTER_PATH = /^Read the file (.+?) now, /u;

/** The turn a message names when it is, WHOLE, the pointer line the daemon types for a delivered turn; else nothing. */
function pointedTurn(message: string): number | undefined {
  const path = POINTER_PATH.exec(message)?.[1];
  if (path === undefined || turnFileInstruction(path) !== message) return undefined;
  const found = TURN_DOCUMENT.exec(path)?.[1];
  return found === undefined ? undefined : Number(found);
}

/** The text blocks of one person-side record: its content as a string, or each `text` block of a block list. */
function personTexts(record: unknown): readonly string[] {
  if (typeof record !== 'object' || record === null || !('type' in record) || record.type !== 'user') return [];
  const message = 'message' in record ? record.message : undefined;
  const content = typeof message === 'object' && message !== null && 'content' in message ? message.content : undefined;
  if (typeof content === 'string') return [content];
  if (!Array.isArray(content)) return [];
  return content.flatMap((block: unknown) =>
    typeof block === 'object' &&
    block !== null &&
    'type' in block &&
    block.type === 'text' &&
    'text' in block &&
    typeof block.text === 'string'
      ? [block.text]
      : [],
  );
}

/**
 * The turn numbers a conversation's PERSON records point at: a record the harness wrote as the user whose whole text is the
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
    for (const text of personTexts(record)) {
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
      return record === undefined
        ? undefined
        : {
            name: record.name,
            harness: record.harness,
            ...(record.runtime === undefined ? {} : { runtime: record.runtime }),
            ...(record.login === undefined ? {} : { login: record.login }),
            folder: record.folder,
            ...(title === undefined ? {} : { title }),
            running: record.state === 'starting' || record.state === 'working',
          };
    },
    mayTouch: (caller, target) => registry.mayTouch(caller, target),
    harness: key => {
      const found = hooks.provider(Harnesses, key);
      return found === 'unavailable' ? undefined : found;
    },
    start: async (request, origin, admission) => await service.start(request, origin, admission),
    worktrees: () => forkWorktrees(late.worktrees),
    inherit: forkInherit(
      sessionFiles,
      log,
      retainedConversation(ferret => {
        const key = registry.get(ferret)?.harness;
        const found = key === undefined ? 'unavailable' : hooks.provider(Harnesses, key);
        return found === 'unavailable' ? undefined : found;
      }),
    ),
    newId: () => randomUUID(),
  };
  const forks = new ForkService(ports);
  return {
    port: { forks: { fork: async (from, at, options, caller) => await forks.fork(from, at, options, caller) } },
  };
}

export default { id: 'forks', register } satisfies FerretsFeature;
