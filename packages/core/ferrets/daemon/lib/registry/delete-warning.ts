import {
  type AskFull,
  AskIdSchema,
  type AsksApiV2,
  clipAtWord,
  isOwner,
  type RaiseInput,
  RaiseKeySchema,
  reconcileOneOff,
} from '@ferretry/core-asks/contract/v2';
import { FERRET_TALK_STAYS, type Log, type RetentionCandidate } from '@ferretry/kernel/contract';
import { type Duration, type Instant, instantFromEpochMs } from '@ferretry/std';
import {
  DELETE_WARNING_KEY,
  type DeleteWarningState,
  DUE_FERRETS_MAX,
  type DueFerret,
  type DueFerretsView,
  type DueScope,
  type FerretId,
  type FerretSummary,
} from '../../../contract/index.ts';

/** How long the owner has, from their yes, before the first ferret goes; and how long an item they closed with no yes stays away. */
export const DELETE_WARNING_MS = 7 * 24 * 60 * 60_000;
/** The most of that week one look may count: a clock that leaps ahead, or a computer that was off for a month, costs one day of it. */
const LOOK_COUNTS_MS = 24 * 60 * 60_000;
/** How much passes before the count is written again. */
const COUNT_EVERY_MS = 60 * 60_000;
/** How many the notice names on its first page; the rest stand in the tab. */
const NAMED = 10;
const TAB = 'All of them';
/** Under what an item's tabs may hold together. */
const TAB_LENGTH = 190_000;

const DAY_MS = 24 * 60 * 60_000;
const HOUR_MS = 60 * 60_000;

export interface DeleteWarningDeps {
  /** What was written, `undefined` when nothing was, and a rejection when it cannot be read (then nothing is deleted). */
  readonly read: () => Promise<DeleteWarningState | undefined>;
  /** Writes the step; `undefined` forgets the warning (the setting is off, or nothing is due any more). */
  readonly write: (state: DeleteWarningState | undefined) => Promise<void>;
  /** What is archived and ended before `cutoff`, the kept ones too, without those whose deletion has begun. */
  readonly due: (cutoff: Instant, limit: number) => Promise<readonly RetentionCandidate[]>;
  readonly kept: (id: string) => Promise<boolean>;
  /** Until when one the owner let go of still stays, whatever its age. */
  readonly staysUntil: (id: string) => Promise<Instant | undefined>;
  /** An archived ferret as its own documents say it; `undefined` when they cannot be read. It never brings the ferret back. */
  readonly describe: (id: string) => Promise<Pick<FerretSummary, 'name' | 'title' | 'folder'> | undefined>;
  readonly asks: Pick<AsksApiV2, 'find' | 'show' | 'raise' | 'close'>;
  /** Sets the setting to off. */
  readonly switchOff: () => Promise<void>;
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

const dayWords = (at: Instant, zone: string): string =>
  new Date(at).toLocaleDateString('en-US', { timeZone: zone, month: 'short', day: 'numeric', year: 'numeric' });

/** Its folder's last two names (`work/garden`): the project, also for a copy of it. */
const folderWords = (folder: string): string =>
  folder.replaceAll('`', '').split('/').filter(Boolean).slice(-2).join('/');

/** `Zelda: Mend the gate, in \`work/garden\`, stopped Nov 3, 2026`. */
function ferretLine(ferret: DueFerret, zone: string): string {
  const name = ferret.name === undefined ? 'A ferret' : ferret.name.charAt(0).toUpperCase() + ferret.name.slice(1);
  const title = ferret.title === undefined ? '' : `: ${clipAtWord(ferret.title, 80)}`;
  const folder = ferret.folder === undefined ? '' : `, in \`${ferret.folder}\``;
  return `${name}${title}${folder}, stopped ${dayWords(ferret.endedAt, zone)}`;
}

/** Every one with its id, which is what a command takes. */
function wholeList(due: readonly DueFerret[], zone: string): string {
  const lines: string[] = [];
  let length = 0;
  for (const ferret of due.slice(0, DUE_FERRETS_MAX)) {
    const line = `- ${ferretLine(ferret, zone)} (\`${ferret.id}\`)`;
    length += line.length + 1;
    if (length > TAB_LENGTH) break;
    lines.push(line);
  }
  if (lines.length < due.length) lines.push('- and more, ended later than these');
  return lines.join('\n');
}

/** The item: what is due and which ones, that it never ran before, when it begins, how to keep one. Its two buttons are the page's own. */
export function deleteWarningInput(due: readonly DueFerret[], afterMs: number, zone: string): RaiseInput {
  const count = due.length;
  const ferrets =
    count > DUE_FERRETS_MAX
      ? `More than ${String(DUE_FERRETS_MAX)} ferrets are`
      : count === 1
        ? '1 ferret is'
        : `${String(count)} ferrets are`;
  const age = ageWords(afterMs);
  const more = count - NAMED;
  return {
    kind: 'task',
    title: `${ferrets} due to be deleted`,
    why: `Nothing goes before you press the button, and then for 7 more days. ${count === 1 ? 'It' : 'They'} stopped more than ${age} ago.`,
    context: [
      `Your setting deletes a stopped ferret after ${age}. It never worked until now, so old ferrets have piled up.`,
      '',
      ...due.slice(0, NAMED).map(ferret => `- ${ferretLine(ferret, zone)}`),
      ...(more > 0 ? [`- and ${count > DUE_FERRETS_MAX ? 'many' : String(more)} more, in the tab "${TAB}"`] : []),
      '',
      `After the 7 days each one goes ${age} after it stopped, also the ones that come later, unless you keep it. You can keep one any time in Settings › Old ferrets.`,
      `A deleted ferret cannot be brought back. ${FERRET_TALK_STAYS}`,
    ].join('\n'),
    howToResolve: [
      'Open it in the app, press Keep beside the ones to save, then Delete them in 7 days, or Never delete any.',
      'Closing it starts nothing: you are asked again a week later.',
      `With no app: \`fy session pin\` and an id from the tab "${TAB}" saves one; deleteAfter: off for ferret in config/retention.yaml saves all.`,
    ].join('\n'),
    tabs: [{ name: TAB, body: wholeList(due, zone) }],
    urgency: 2,
    about: { kind: 'machine' },
    raisedBy: 'daemon',
  };
}

/** What became of the item: closed by the owner with no yes, or lost without them. A yes never comes this way ({@link DeleteWarning.begin}). */
function endOf(ask: AskFull | undefined): 'open' | 'closed' | 'lost' {
  if (ask?.state === 'open') return 'open';
  const byOwner = ask?.answeredBy !== undefined && isOwner(ask.answeredBy);
  return byOwner || ask?.closeReason === 'dismissed' ? 'closed' : 'lost';
}

/**
 * THE BRAKE on deleting ferrets BY AGE (`deleteAfter`), asked on every pass of the retention runner; `fy purge` never asks it.
 *
 * The first pass that finds ferrets due deletes nothing: it asks the owner, and begins a week after their YES ({@link begin}). An item nobody
 * has looked at deletes nothing, however long; one the owner closed with no yes comes again a week later. Until it has begun, a setting that is
 * switched off, or a home with nothing due any more, ends the warning; a CHANGED age is asked afresh, with a week of its own. An item that
 * cannot be raised or read, one that ended without the owner, and a step that cannot be read or written, delete nothing. Once begun, the
 * setting works as written for the age it began with and any longer one. Off forgets that too, and a SHORTER age is asked afresh: either may
 * find a pile nobody has looked at.
 */
export class DeleteWarning {
  /** The last step read or written, so a pass costs no file: `undefined` until the first look. */
  #known: { readonly state: DeleteWarningState | undefined } | undefined;
  /** The setting as the last pass had it: what the page's list is made for. `undefined` before the first pass since the start. */
  #asked: { readonly afterMs: number | undefined } | undefined;
  /** What the listed ones were called, by id and end: archived documents do not change, and every press answers the whole list. */
  #words = new Map<string, Pick<DueFerret, 'name' | 'title' | 'folder'>>();

  constructor(private readonly deps: DeleteWarningDeps) {}

  /** One after another: a pass and a press never write the step over each other. */
  #tail: Promise<unknown> = Promise.resolve();

  /** Whether the runner may delete by `deleteAfter` now. `undefined` is a setting that is off. */
  async mayDelete(deleteAfter: Duration | undefined): Promise<boolean> {
    return await this.#inTurn(async () => await this.#pass(deleteAfter));
  }

  /** The owner's yes on the item `ask`. `false`: that item is not the one that asks now, and nothing has begun by it. A repeat changes nothing. */
  async begin(ask: string): Promise<boolean> {
    return await this.#inTurn(async () => {
      this.#known ??= { state: await this.deps.read() };
      const { state } = this.#known;
      if (state?.step !== 'told' || state.ask !== ask) return false;
      if (this.#asked !== undefined && this.#asked.afterMs !== state.afterMs) return false;
      await this.#write({
        step: 'counting',
        afterMs: state.afterMs,
        leftMs: DELETE_WARNING_MS,
        lookedAtMs: this.deps.nowMs(),
      });
      this.deps.log.info('the owner said yes to deleting ferrets by age: nothing goes for a week', {
        afterMs: state.afterMs,
      });
      await this.#close(ask, 'approved', 'Deleting begins in 7 days.');
      return true;
    });
  }

  /** The owner's no for good: the setting goes off, and with it the warning. */
  async never(): Promise<void> {
    await this.#inTurn(async () => {
      await this.deps.switchOff();
      this.#asked = { afterMs: undefined };
      this.#known ??= { state: await this.deps.read() };
      const { state } = this.#known;
      if (state?.step === 'told') await this.#close(state.ask, 'refused', 'No ferret is deleted by age.');
      await this.#forget(state);
      this.deps.log.info('the owner switched deleting ferrets by age off');
    });
  }

  /** The item says how it ended. The step is already written, so a close that fails is only an item that still stands. */
  async #close(ask: string, reason: 'approved' | 'refused', note: string): Promise<void> {
    const id = AskIdSchema.parse(ask);
    await this.deps.asks
      .close(id, { reason, note }, { requestId: `delete-warning.${reason}.${ask}` })
      .catch(() => undefined);
  }

  async #inTurn<T>(work: () => Promise<T>): Promise<T> {
    const turn = this.#tail.then(work);
    this.#tail = turn.catch(() => undefined);
    return await turn;
  }

  async #pass(deleteAfter: Duration | undefined): Promise<boolean> {
    this.#asked = { afterMs: deleteAfter };
    this.#known ??= { state: await this.deps.read() };
    const { state } = this.#known;
    if (deleteAfter === undefined) return await this.#forget(state);
    const afterMs = deleteAfter as number;
    if (state?.step === 'begun' && afterMs >= state.afterMs) {
      // A longer age is the new one to go by: back to the old one is shorter again.
      if (afterMs > state.afterMs) await this.#write({ step: 'begun', afterMs });
      return true;
    }
    const nowMs = this.deps.nowMs();
    const due = await this.#due(nowMs - afterMs);
    if (due.length === 0) return await this.#forget(state);
    if (state === undefined || state.step === 'telling' || state.step === 'begun' || state.afterMs !== afterMs)
      return await this.#tell(due, afterMs, nowMs);
    if (state.step === 'told') {
      const end = endOf(await this.deps.asks.show(AskIdSchema.parse(state.ask)));
      if (end === 'open') return false;
      if (end === 'lost') return await this.#tell(due, afterMs, nowMs);
      await this.#write({ step: 'away', afterMs, sinceMs: nowMs });
      return false;
    }
    if (state.step === 'away')
      return nowMs - state.sinceMs < DELETE_WARNING_MS ? false : await this.#tell(due, afterMs, nowMs);
    if (!(await this.#weekOver(state, nowMs))) return false;
    await this.#write({ step: 'begun', afterMs });
    this.deps.log.info('deleting ferrets by age begins: the week the owner was given is over', {
      due: due.length,
      afterMs,
    });
    return true;
  }

  /** Counts what passed since the last look, never more than a day of it, and nothing when the clock went back. */
  async #weekOver(state: Extract<DeleteWarningState, { step: 'counting' }>, nowMs: number): Promise<boolean> {
    const passed = nowMs - state.lookedAtMs;
    const counted = Math.min(Math.max(passed, 0), LOOK_COUNTS_MS);
    if (counted >= state.leftMs) return true;
    if (passed < 0 || passed >= COUNT_EVERY_MS)
      await this.#write({ ...state, leftMs: state.leftMs - counted, lookedAtMs: nowMs });
    return false;
  }

  /** The archived ferrets of one scope, each with whether it is kept, and when the setting begins. `due` is empty while it is off. */
  async list(scope: DueScope): Promise<DueFerretsView> {
    const [all, afterMs, state] = await Promise.all([this.#all(scope), this.#afterMs(), this.deps.read()]);
    const begins =
      state?.step === 'begun'
        ? undefined
        : state?.step === 'counting'
          ? instantFromEpochMs(state.lookedAtMs + state.leftMs)
          : 'asks';
    let kept = 0;
    for (const { id } of all) if (await this.deps.kept(id)) kept += 1;
    return {
      ferrets: await this.#described(all.slice(0, DUE_FERRETS_MAX)),
      total: all.length,
      kept,
      ...(state?.step === 'told' ? { ask: state.ask } : {}),
      ...(afterMs === undefined ? {} : { deleteAfterMs: afterMs }),
      ...(typeof afterMs === 'number' && begins !== undefined ? { begins } : {}),
    };
  }

  /** Every ferret of the scope as it is now: what "all" means in the moment of a press. */
  async everyOne(scope: DueScope): Promise<readonly FerretId[]> {
    return (await this.#all(scope)).map(({ id }) => id as FerretId);
  }

  async #all(scope: DueScope): Promise<readonly RetentionCandidate[]> {
    const nowMs = this.deps.nowMs();
    if (scope === 'archived') return await this.#due(nowMs, Number.MAX_SAFE_INTEGER);
    const afterMs = await this.#afterMs();
    return typeof afterMs !== 'number' ? [] : await this.#due(nowMs - afterMs, Number.MAX_SAFE_INTEGER);
  }

  /** `null`: the setting is off; `undefined`: no pass has said it since the start, and the owner was told no age. */
  async #afterMs(): Promise<number | null | undefined> {
    return this.#asked === undefined ? await this.#toldAge() : (this.#asked.afterMs ?? null);
  }

  /** The age the owner was told, for the minute after a start in which no pass has said the setting yet. */
  async #toldAge(): Promise<number | undefined> {
    const state = await this.deps.read();
    return state === undefined || state.step === 'begun' ? undefined : state.afterMs;
  }

  async #described(due: readonly RetentionCandidate[]): Promise<DueFerret[]> {
    const ferrets: DueFerret[] = [];
    const words = new Map<string, Pick<DueFerret, 'name' | 'title' | 'folder'>>();
    for (const { id, due: endedAt } of due) {
      const key = `${id} ${endedAt}`;
      const said = this.#words.get(key) ?? (await this.#said(id));
      if (said !== undefined) words.set(key, said);
      const staysUntil = await this.deps.staysUntil(id);
      ferrets.push({
        id: id as FerretId,
        ...said,
        endedAt,
        kept: await this.deps.kept(id),
        ...(staysUntil === undefined ? {} : { staysUntil }),
      });
    }
    this.#words = words;
    return ferrets;
  }

  async #said(id: string): Promise<Pick<DueFerret, 'name' | 'title' | 'folder'> | undefined> {
    const summary = await this.deps.describe(id);
    if (summary === undefined) return undefined;
    const { name, title, folder } = summary;
    const where = folder === undefined ? '' : folderWords(folder);
    return {
      ...(name === undefined ? {} : { name }),
      ...(title === undefined ? {} : { title }),
      ...(where === '' ? {} : { folder: where }),
    };
  }

  /** What is due by its own time: a purge a crash left half done is listed whatever its age, and is no news. */
  async #due(cutoffMs: number, limit = DUE_FERRETS_MAX + 1): Promise<readonly RetentionCandidate[]> {
    const found = await this.deps.due(instantFromEpochMs(cutoffMs), limit);
    return found.filter(each => Date.parse(each.due) <= cutoffMs);
  }

  /** Always answers `false`: telling is never the pass that deletes. */
  async #tell(found: readonly RetentionCandidate[], afterMs: number, nowMs: number): Promise<false> {
    await this.#write({ step: 'telling', afterMs });
    const due = await this.#described(found);
    const ask = await this.#notice({
      key: RaiseKeySchema.parse(`${DELETE_WARNING_KEY}:${String(nowMs)}`),
      input: deleteWarningInput(due, afterMs, this.deps.zone),
    });
    if (ask === undefined) throw new Error('the item of what is due to be deleted was not raised');
    await this.#write({ step: 'told', afterMs, ask });
    this.deps.log.info('ferrets are due to be deleted by age: the owner is asked, nothing goes until they say yes', {
      due: due.length,
      afterMs,
    });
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
