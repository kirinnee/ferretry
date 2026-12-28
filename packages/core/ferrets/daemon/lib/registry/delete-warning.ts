import {
  type AskFull,
  type AsksApiV2,
  clipAtWord,
  isOwner,
  type RaiseInput,
  RaiseKeySchema,
  reconcileOneOff,
} from '@ferretry/core-asks/contract/v2';
import type { Log, RetentionCandidate } from '@ferretry/kernel/contract';
import { type Duration, type Instant, instantFromEpochMs } from '@ferretry/std';
import type { DeleteWarningState, FerretSummary } from '../../../contract/index.ts';

/** How long the owner has, from the moment they have seen the notice, before the first ferret goes. */
export const DELETE_WARNING_MS = 7 * 24 * 60 * 60_000;
/** How many due ferrets are counted and listed; past it the notice says "more than". */
export const DELETE_WARNING_COUNT = 1_000;
/** How many the notice names on its first page; the rest stand in the tab. */
const NAMED = 10;
/** The notices of this home's warning, one key per telling. */
export const DELETE_WARNING_KEY = 'ferrets.delete-warning';
const TAB = 'All of them';
/** Under what an item's tabs may hold together. */
const TAB_LENGTH = 190_000;

const DAY_MS = 24 * 60 * 60_000;
const HOUR_MS = 60 * 60_000;

/** What the notice says of one ferret: a name alone says nothing after a month. */
export interface DueFerret {
  readonly id: string;
  readonly name?: string;
  readonly title?: string;
  readonly folder?: string;
  readonly endedAtMs: number;
}

export interface DeleteWarningDeps {
  /** What was written, `undefined` when nothing was, and a rejection when it cannot be read (then nothing is deleted). */
  readonly read: () => Promise<DeleteWarningState | undefined>;
  /** Writes the step; `undefined` forgets the warning (the setting is off, or nothing is due any more). */
  readonly write: (state: DeleteWarningState | undefined) => Promise<void>;
  readonly due: (cutoff: Instant, limit: number) => Promise<readonly RetentionCandidate[]>;
  /** An archived ferret as its own documents say it; `undefined` when they cannot be read. It never brings the ferret back. */
  readonly describe: (id: string) => Promise<Pick<FerretSummary, 'name' | 'title' | 'folder'> | undefined>;
  readonly asks: Pick<AsksApiV2, 'find' | 'show' | 'raise' | 'close'>;
  readonly nowMs: () => number;
  /** The zone the days are said in. */
  readonly zone: string;
  readonly log: Pick<Log, 'info'>;
}

/** An age as a person says it: whole days, else hours. */
function ageWords(ms: number): string {
  const [count, unit] = ms % DAY_MS === 0 ? [ms / DAY_MS, 'day'] : [Math.round(ms / HOUR_MS), 'hour'];
  return `${String(count)} ${unit}${count === 1 ? '' : 's'}`;
}

const dayWords = (ms: number, zone: string): string =>
  new Date(ms).toLocaleDateString('en-US', { timeZone: zone, month: 'short', day: 'numeric', year: 'numeric' });

/** Its folder's last two names (`work/garden`): the project, also for a copy of it. In backticks, as every path is. */
const folderWords = (folder: string): string =>
  `\`${folder.replaceAll('`', '').split('/').filter(Boolean).slice(-2).join('/')}\``;

/** `Zelda: Mend the gate, in \`work/garden\`, stopped Nov 3, 2026`. */
function ferretLine(ferret: DueFerret, zone: string): string {
  const name = ferret.name === undefined ? 'A ferret' : ferret.name.charAt(0).toUpperCase() + ferret.name.slice(1);
  const title = ferret.title === undefined ? '' : `: ${clipAtWord(ferret.title, 80)}`;
  const folder = ferret.folder === undefined ? '' : `, in ${folderWords(ferret.folder)}`;
  return `${name}${title}${folder}, stopped ${dayWords(ferret.endedAtMs, zone)}`;
}

/** Every one with its id, which is what a command takes. */
function wholeList(due: readonly DueFerret[], zone: string): string {
  const lines: string[] = [];
  let length = 0;
  for (const ferret of due.slice(0, DELETE_WARNING_COUNT)) {
    const line = `- ${ferretLine(ferret, zone)} (\`${ferret.id}\`)`;
    length += line.length + 1;
    if (length > TAB_LENGTH) break;
    lines.push(line);
  }
  if (lines.length < due.length) lines.push('- and more, ended later than these');
  return lines.join('\n');
}

/** The notice: what is due and which ones, that it never ran before, when it begins, how to keep one or all. */
export function deleteWarningInput(due: readonly DueFerret[], afterMs: number, zone: string): RaiseInput {
  const count = due.length;
  const ferrets =
    count > DELETE_WARNING_COUNT
      ? `More than ${String(DELETE_WARNING_COUNT)} ferrets are`
      : count === 1
        ? '1 ferret is'
        : `${String(count)} ferrets are`;
  const age = ageWords(afterMs);
  const more = count - NAMED;
  return {
    kind: 'notice',
    title: `${ferrets} due to be deleted`,
    why: `Nothing goes before you press Got it, and then for 7 more days. ${count === 1 ? 'It' : 'They'} stopped more than ${age} ago.`,
    context: [
      `Your setting deletes a stopped ferret after ${age}. It never worked until now, so old ferrets have piled up.`,
      '',
      ...due.slice(0, NAMED).map(ferret => `- ${ferretLine(ferret, zone)}`),
      ...(more > 0 ? [`- and ${count > DELETE_WARNING_COUNT ? 'many' : String(more)} more, in the tab "${TAB}"`] : []),
      '',
      'The ferret and everything said in it are then gone for good.',
      'After the 7 days the setting works as you wrote it, without asking again.',
    ].join('\n'),
    howToResolve: [
      'To delete them: press Got it.',
      `To keep one: pin it, with \`fy session pin\` and its id from the tab "${TAB}".`,
      'To keep all: set deleteAfter to off for ferret in config/retention.yaml, or tell a ferret to do it. After a longer time you are told again.',
    ].join('\n'),
    tabs: [{ name: TAB, body: wholeList(due, zone) }],
    urgency: 2,
    about: { kind: 'machine' },
    raisedBy: 'daemon',
  };
}

/** What became of the notice: only the owner's own Got it, or their putting it away, says that they saw it. */
function answerOf(ask: AskFull | undefined): 'open' | 'seen' | 'lost' {
  if (ask?.state === 'open') return 'open';
  const byOwner = ask?.answeredBy !== undefined && isOwner(ask.answeredBy);
  return byOwner || ask?.closeReason === 'dismissed' ? 'seen' : 'lost';
}

/**
 * THE BRAKE on deleting ferrets BY AGE (`deleteAfter`), asked on every pass of the retention runner; `fy purge` never asks it.
 *
 * The first pass that finds ferrets due deletes nothing: it tells the owner once, and begins a week after they have SEEN it. A notice
 * nobody has looked at deletes nothing, however long the computer was off or no device was opened. Until it has begun, a setting that is
 * switched off, or a home with nothing due any more, ends the warning; a CHANGED age is told afresh, with a week of its own. A notice that
 * cannot be raised or read, one that ended without the owner, and a step that cannot be read or written, delete nothing. Once begun, the
 * setting works as written.
 */
export class DeleteWarning {
  /** The last step read or written, so a pass costs no file: `undefined` until the first look. */
  #known: { readonly state: DeleteWarningState | undefined } | undefined;

  constructor(private readonly deps: DeleteWarningDeps) {}

  /** Whether the runner may delete by `deleteAfter` now. `undefined` is a setting that is off. */
  async mayDelete(deleteAfter: Duration | undefined): Promise<boolean> {
    this.#known ??= { state: await this.deps.read() };
    const { state } = this.#known;
    if (state?.step === 'begun') return deleteAfter !== undefined;
    if (deleteAfter === undefined) return await this.#forget(state);
    const afterMs = deleteAfter as number;
    const nowMs = this.deps.nowMs();
    const due = await this.#due(nowMs - afterMs);
    if (due.length === 0) return await this.#forget(state);
    if (state === undefined || state.step === 'telling' || state.afterMs !== afterMs)
      return await this.#tell(due, afterMs, nowMs);
    if (state.step === 'told') {
      const answer = answerOf(await this.deps.asks.show(state.ask));
      if (answer === 'open') return false;
      if (answer === 'lost') return await this.#tell(due, afterMs, nowMs);
      await this.#write({ step: 'seen', afterMs, startsAtMs: nowMs + DELETE_WARNING_MS });
      this.deps.log.info('the owner has seen which ferrets are due to be deleted: nothing goes for a week', {
        afterMs,
      });
      return false;
    }
    if (nowMs < state.startsAtMs) return false;
    await this.#write({ step: 'begun' });
    this.deps.log.info('deleting ferrets by age begins: the week the owner was given is over', {
      due: due.length,
      afterMs,
    });
    return true;
  }

  /** What is due by its own time: a purge a crash left half done is listed whatever its age, and is no news. */
  async #due(cutoffMs: number): Promise<readonly RetentionCandidate[]> {
    const found = await this.deps.due(instantFromEpochMs(cutoffMs), DELETE_WARNING_COUNT + 1);
    return found.filter(each => Date.parse(each.due) <= cutoffMs);
  }

  /** Always answers `false`: telling is never the pass that deletes. */
  async #tell(found: readonly RetentionCandidate[], afterMs: number, nowMs: number): Promise<false> {
    await this.#write({ step: 'telling', afterMs });
    const due: DueFerret[] = [];
    for (const { id, due: ended } of found)
      due.push({ ...(await this.deps.describe(id)), id, endedAtMs: Date.parse(ended) });
    const ask = await this.#notice({
      key: RaiseKeySchema.parse(`${DELETE_WARNING_KEY}:${String(nowMs)}`),
      input: deleteWarningInput(due, afterMs, this.deps.zone),
    });
    if (ask === undefined) throw new Error('the notice of what is due to be deleted was not raised');
    await this.#write({ step: 'told', afterMs, ask });
    this.deps.log.info(
      'ferrets are due to be deleted by age: the owner is told, nothing goes until they have seen it',
      {
        due: due.length,
        afterMs,
      },
    );
    return false;
  }

  async #forget(state: DeleteWarningState | undefined): Promise<false> {
    if (state === undefined) return false;
    await this.#notice(undefined);
    await this.#write(undefined);
    return false;
  }

  /** Makes the one open notice be this one: an older one is withdrawn, `undefined` leaves none. */
  async #notice(
    desired: { readonly key: string; readonly input: RaiseInput } | undefined,
  ): Promise<string | undefined> {
    return await reconcileOneOff(
      this.deps.asks,
      DELETE_WARNING_KEY,
      key => (key.startsWith(`${DELETE_WARNING_KEY}:`) ? DELETE_WARNING_KEY : undefined),
      desired,
    );
  }

  async #write(state: DeleteWarningState | undefined): Promise<void> {
    // Forgotten first: a write that fails half way is read again from the file.
    this.#known = undefined;
    await this.deps.write(state);
    this.#known = { state };
  }
}
