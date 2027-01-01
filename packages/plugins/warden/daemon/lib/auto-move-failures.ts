import { ferretInTitle } from '@ferretry/core-asks/contract/v2';
import { recordedKeyOfWord } from '@ferretry/core-ferrets/contract';
import {
  AGENDA_PUSH_TITLE_LENGTH,
  clipAtWord,
  MAX_AGENDA_DETAIL_LENGTH,
  type WardenAutoMoveTrigger,
} from './protocol.ts';
import type { MachineAgendaPort, MachineMembersStore } from './machine-notices.ts';
import { SerialQueue } from './serial-queue.ts';
import { dayTimeOf, OWNER_ZONE } from './time.ts';

/** The ref of the one machine item every ferret that waits for a login, or could not be moved, is listed on. */
export const AUTO_MOVE_FAILED_REF = 'warden:auto-move-failed';

/**
 * Where a ferret is now, or `undefined` when it is stopped or gone: either one needs no move. THROWS when it cannot be read (an
 * incomplete roster, a failed read): an unread ferret is neither listed nor dropped, and the stored list is not rewritten without it.
 */
export interface AutoMoveFacts {
  current(sessionId: string): Promise<
    | {
        readonly agent: string;
        readonly name?: string;
        readonly midTurn?: boolean;
        readonly stateAt?: string;
        /** Its state is idle now: the launch is over (starting, then working, then idle when the prompt is up). */
        readonly idle?: boolean;
      }
    | undefined
  >;
  /** The login the Warden's own candidate logic would move this ferret to now, or `undefined` when none can take it. */
  candidate(sessionId: string): Promise<string | undefined>;
  /**
   * Whether the Warden resumes this ferret by itself at the reset, NOW: automatic, resuming allowed and not held. `undefined` when it
   * cannot be read. Absent: the fact stored with the ferret is used.
   */
  resumes?(sessionId: string): Promise<boolean | undefined>;
}

/**
 * Why a ferret is on the list: it `waiting` for its login (no login is free, so it stays and goes on after the reset), or a
 * move `failed` for another reason (a job in the way, a refusal, an error).
 */
type FailedKind = 'waiting' | 'failed';

/** What the Warden knows of a ferret it lists, kept with it so the words stay true while it waits. */
export interface FailedFacts {
  readonly kind: FailedKind;
  readonly trigger?: WardenAutoMoveTrigger;
  /** When the limit resets, as a reading gave it. */
  readonly resetAtMs?: number;
  /** Whether the Warden resumes it by itself when the limit resets (an automatic ferret, with resuming allowed). */
  readonly resumesItself?: boolean;
  /** The episode of the limit: a ferret on a new one is a NEW member, so a notice the owner closed may come back for it. */
  readonly episode?: string;
  /** The other logins that were looked at, and why none could take it. */
  readonly looked?: string;
  /** The move was refused for good (the conversation cannot be resumed on another login): no command to switch it is offered. */
  readonly never?: true;
  /** The move LANDED: the ferret stands on its new login and was not handed its turn, so "it stays where it is" would be untrue. */
  readonly landed?: true;
  /** A landed ferret: when its state last changed as it was listed. A later change means it had a turn there (it worked, or was sent a word). */
  readonly turnMark?: string;
  /** The ferret was seen IDLE after the move: the launch is over, so from then on a change of its state is a turn. */
  readonly turnIdle?: true;
}

const KINDS: readonly FailedKind[] = ['waiting', 'failed'];

/**
 * One listed ferret as it is kept (`MachineMembersStore` holds string lists): its login, the reason, then the facts. An entry of
 * two elements, from before the facts were kept, still reads: it is a ferret that could not be moved, with nothing known of a reset.
 * An older build reads only the first two elements and ignores the rest.
 */
export const entryOf = (agent: string, detail: string, facts: FailedFacts | undefined): readonly string[] => [
  agent,
  detail,
  facts?.kind ?? 'failed',
  facts?.resetAtMs === undefined ? '' : String(facts.resetAtMs),
  facts?.resumesItself === true ? 'itself' : '',
  facts?.episode ?? '',
  facts?.trigger ?? '',
  facts?.looked ?? '',
  facts?.never === true ? 'never' : '',
  facts?.landed === true ? 'landed' : '',
  facts?.turnMark ?? '',
  facts?.turnIdle === true ? 'idle' : '',
];

type Resumes = 'yes' | 'no' | 'unknown';

interface FailedRow {
  readonly id: string;
  readonly name?: string;
  readonly agent: string;
  readonly detail: string;
  readonly kind: FailedKind;
  readonly resetAtMs?: number;
  readonly resumesItself: boolean;
  /** Whether it is resumed by itself, asked again at this refresh: yes, surely not, or not known. */
  readonly resumes: Resumes;
  readonly episode: string;
  readonly trigger: string;
  readonly looked: string;
  /** Refused for good: the one reason is the harness's own sentence, and no switch command is shown. */
  readonly never?: true;
  /** Moved and standing on its new login without its turn. */
  readonly landed?: true;
  readonly turnMark?: string;
  readonly turnIdle?: true;
  readonly midTurn: boolean;
  readonly candidate?: string;
  /** The ferret could not be read this time: it is shown as it was stored. */
  readonly unread?: boolean;
}

const listedOf = (
  id: string,
  entry: readonly string[],
): Omit<FailedRow, 'name' | 'midTurn' | 'candidate' | 'resumes'> => {
  const kind = KINDS.find(candidate => candidate === entry[2]) ?? 'failed';
  const reset = Number(entry[3]);
  return {
    id,
    agent: entry[0] ?? '',
    detail: entry[1] ?? '',
    kind,
    ...(entry[3] !== undefined && entry[3] !== '' && Number.isFinite(reset) ? { resetAtMs: reset } : {}),
    resumesItself: entry[4] === 'itself',
    episode: entry[5] ?? '',
    trigger: entry[6] ?? '',
    looked: entry[7] ?? '',
    ...(entry[8] === 'never' ? { never: true as const } : {}),
    ...(entry[9] === 'landed' ? { landed: true as const } : {}),
    ...(entry[10] === undefined || entry[10] === '' ? {} : { turnMark: entry[10] }),
    ...(entry[11] === 'idle' ? { turnIdle: true as const } : {}),
  };
};

/** Whether the list shows the command that switches this ferret now (the one place that decides it, and the sentence above it). */
const switchCommandOffered = (row: {
  readonly candidate?: string;
  readonly midTurn?: boolean;
  readonly never?: boolean;
}): boolean => row.candidate !== undefined && row.midTurn !== true && row.never !== true;

/** The ferret's id replaced by its name everywhere but inside a code span: a command in backticks stays exact. */
const outsideCode = (text: string, name: string): string =>
  text
    .split(/(`[^`]*`)/u)
    .map((part, index) => (index % 2 === 1 ? part : part.replaceAll(FERRET_ID, name)))
    .join('');

/** A note that names no episode is the same matter as the held one of the same login: it keeps that episode, reset time and trigger. */
const keepOf = (held: ReturnType<typeof listedOf>, facts: FailedFacts): FailedFacts => ({
  ...facts,
  ...(held.episode === '' ? {} : { episode: held.episode }),
  ...(facts.resetAtMs === undefined && held.resetAtMs !== undefined ? { resetAtMs: held.resetAtMs } : {}),
  ...(facts.trigger === undefined && held.trigger !== '' ? { trigger: held.trigger as WardenAutoMoveTrigger } : {}),
});

/** The ferret's reason in a sentence: the Warden's "Not moved although X:" lead-in dropped. */
const reasonOf = (detail: string): string => {
  const bare = detail.replace(/^Not moved( although [^:]*)?:\s*/i, '').trim();
  const sentence = bare.length === 0 ? 'It could not be moved' : bare.charAt(0).toUpperCase() + bare.slice(1);
  return /[.!?]$/.test(sentence) ? sentence : `${sentence}.`;
};

/** A ferret's id wherever a reason carries it: the owner reads the name. */
const FERRET_ID = /\b[a-z0-9]{8}-[0-9a-f]{8}\b/gu;

/** Cut at a word, and never inside a code span: a command that does not fit whole is left out whole. */
const clipWholeCode = (text: string, max: number): string => {
  const cut = clipAtWord(text, max);
  return cut.split('`').length % 2 === 1 ? cut : `${cut.slice(0, cut.lastIndexOf('`')).trimEnd()}…`;
};

/**
 * A ferret's reason with its name for its id, as long as the reason itself may be: a name longer than the id takes nothing from the
 * words (the whole row is still held to the details' length).
 */
const namedReason = (detail: string, name: string): string => {
  const named = reasonOf(outsideCode(detail, name));
  return clipWholeCode(named, REASON_LENGTH + Math.max(0, named.length - reasonOf(detail).length));
};

/** Room kept at the end of the details for "…and 5 more.". */
const MORE_ROOM = 24;

/** What the other-logins line holds when there was no other login to look at. */
export const NO_OTHER_LOGIN = 'none';
const REASON_LENGTH = 240;
const NO_RESET_TIME = 'Its reset time is not known.';

/**
 * The program a harness name belongs to, read through Ferrets' one table (`claude` and `claude-code` are the same program): a real home lists
 * its logins as `claude-code` where a session records `claude`, so a count of "logins of this kind" must treat them as one or it says
 * "no other login" when there are two. A word the table does not know is its own program.
 */
export const harnessFamily = (harness: string): string => recordedKeyOfWord(harness) ?? harness;

/** What a ferret is waiting on, in the owner's words. */
const waitingOn = (trigger: string, switchable: boolean): string =>
  trigger === 'budget_exceeded'
    ? `its login passed its spend budget${switchable ? '.' : ' and the Warden did not move it.'}`
    : `its login hit its usage limit${switchable ? '.' : ' and the Warden did not move it.'}`;

/** The same member for the same ferret and the same limit; a new limit of the same ferret is a new member. */
const memberOf = (row: Pick<FailedRow, 'id' | 'episode'>): string =>
  row.episode === '' ? row.id : `${row.id}#${row.episode}`;

/**
 * The words of the one notice: its title, the one line the owner reads first (what happens now, and whether they must do
 * anything), and one point per ferret. Everything said is a fact the list holds: when a ferret goes on is said only when the Warden
 * resumes it by itself, and "start it again" only when it does not.
 */
function autoMoveFailedWords(
  rows: readonly FailedRow[],
  nowMs: number,
  zone: string,
): { readonly title: string; readonly why: string; readonly context: string; readonly offersCommand: boolean } {
  const count = rows.length;
  // A list with even one ferret that waits is a list of waiting ferrets: "could not switch" is for a list where ALL failed.
  const failed = rows.every(row => row.kind === 'failed');
  const only = rows[0];
  const landed = failed && rows.every(row => row.landed === true);
  const ending = landed
    ? 'was moved and has not started'
    : failed
      ? 'could not switch logins'
      : 'is waiting for its login';
  const title =
    count === 1 && only !== undefined
      ? `${clipAtWord(ferretInTitle(only.name), AGENDA_PUSH_TITLE_LENGTH - ending.length - 1)} ${ending}`
      : landed
        ? `${count} ferrets were moved and have not started`
        : failed
          ? `${count} ferrets could not switch logins`
          : `${count} ferrets are waiting for a login`;
  const ahead = (row: FailedRow): number | undefined =>
    row.resetAtMs !== undefined && row.resetAtMs > nowMs ? row.resetAtMs : undefined;
  const passed = (row: FailedRow): boolean => row.resetAtMs !== undefined && row.resetAtMs <= nowMs;
  const timed = (row: FailedRow): string => dayTimeOf(row.resetAtMs ?? nowMs, zone);
  let why: string;
  // The first line already says when they go on (or that the time passed or is unknown): a ferret's own point then says only the cause.
  let timeSaid = false;
  if (failed) {
    const switchable = rows.some(row => row.candidate !== undefined && !row.midTurn && row.never !== true);
    const turn = rows.some(row => row.midTurn && row.never !== true);
    why = landed
      ? // It DID switch: nothing "stays where it is", and nothing here is waited for.
        `${count === 1 ? 'It was moved' : 'They were moved'} and stand${count === 1 ? 's' : ''} on ${count === 1 ? 'its' : 'their'} new login${count === 1 ? '' : 's'} now. The reason${count === 1 ? ' is' : 's are'} below.`
      : count === 1 && only?.never === true
        ? // An ended login has no limit to reset: it waits to be signed in again.
          `It stays where it is until ${only.trigger === 'login_ended' ? 'its login is signed in again' : `its limit resets${ahead(only) === undefined ? '' : ` (${timed(only)})`}`}. This chat cannot move to another login. The reason is below.`
        : rows.every(row => row.never === true)
          ? `They stay where they are${rows.every(row => row.trigger === 'login_ended') ? ' until their login is signed in again' : rows.some(row => row.trigger === 'login_ended') ? '' : ' until their limits reset'}. These chats cannot move to another login. The reasons are below.`
          : count === 1
            ? turn
              ? only?.candidate === undefined
                ? 'It stays where it is until its turn ends.'
                : 'It stays where it is until its turn ends. Then it can switch.'
              : switchable
                ? 'It stays where it is. Switch it with the command below, or wait.'
                : 'It stays where it is. The reason is below.'
            : switchable
              ? 'They stay where they are. Switch any of them with the command below, or wait.'
              : 'They stay where they are. The reasons are below.';
  } else if (rows.some(row => row.kind === 'failed')) {
    why = 'Some wait for their login and some could not switch. Each is described below.';
  } else if (rows.every(passed)) {
    timeSaid = true;
    // A time that passed is no proof that the ferret went on: say what to do, not that it did.
    why =
      count === 1
        ? 'Its reset time has passed. Start it again if it has not gone on.'
        : 'Their reset times have passed. Start them again if they have not gone on.';
  } else if (rows.some(passed)) {
    why = 'Some reset times have passed. Each ferret is described below.';
  } else if (rows.every(row => row.resetAtMs === undefined)) {
    timeSaid = true;
    // Without a reset time the Warden resumes nothing by itself (`resumeAtReset`), so nothing is promised.
    why =
      count === 1
        ? `${NO_RESET_TIME} Start it again if it does not go on.`
        : 'Their reset times are not known. Start them again if they do not go on.';
  } else {
    // "Nothing to do" only with a yes for ALL of them; "Start it again" only when it is surely not resumed; else only the fact.
    const times = new Set(rows.map(row => ahead(row)));
    const [one] = [...times];
    const at = times.size === 1 && one !== undefined ? dayTimeOf(one, zone) : undefined;
    timeSaid = at !== undefined && (count === 1 || rows.every(row => row.resumes === 'yes'));
    if (rows.every(row => row.resumes === 'yes')) {
      why =
        at !== undefined
          ? `Nothing to do. ${count === 1 ? 'It goes' : 'They go'} on ${at}.`
          : 'Nothing to do. They go on when their login resets.';
    } else if (rows.every(row => row.resumes === 'no')) {
      why =
        count === 1 && at !== undefined ? `Start it again after ${at}.` : 'Start them again when their login resets.';
    } else {
      why = count === 1 && at !== undefined ? `Its login resets ${at}.` : 'Each ferret is described below.';
    }
  }
  // One block per ferret (whole lines): as many whole blocks as fit the cap, then how many are left out.
  const blocks = rows.map(row => {
    const lines: string[] = [];
    const name = row.name === undefined ? `A ferret (\`${row.id}\`)` : ferretInTitle(row.name);
    const lead = `${name} on \`${row.agent}\`:`;
    if (row.kind === 'waiting') {
      const when = timeSaid
        ? undefined
        : passed(row)
          ? 'Its reset time has passed. Start it again if it has not gone on.'
          : ahead(row) !== undefined
            ? row.resumes === 'yes'
              ? `It goes on ${timed(row)}.`
              : row.resumes === 'no'
                ? `Start it again after ${timed(row)}.`
                : `Its login resets ${timed(row)}.`
            : `${NO_RESET_TIME} Start it again if it does not go on.`;
      const cause = `${lead} ${waitingOn(row.trigger, row.candidate !== undefined)}`;
      lines.push(when === undefined ? cause : `${cause} ${when}`);
      // A login that can take it NOW contradicts "no other login is set up" and the logins that were looked at earlier.
      if (row.candidate === undefined) {
        if (row.looked === NO_OTHER_LOGIN) lines.push('No other login is set up.');
        else if (row.looked !== '') lines.push(`Looked at: ${clipAtWord(row.looked, REASON_LENGTH)}`);
      }
    } else if (row.never === true) {
      // The harness's own sentence, whole (never clipped): it is the reason, and the new conversation is the way out.
      lines.push(
        `${lead} ${reasonOf(outsideCode(row.detail, name))}`,
        'To go on now, start a new conversation on another login.',
      );
    } else {
      lines.push(`${lead} ${namedReason(row.detail, name)}`);
      if (row.midTurn && row.candidate !== undefined) lines.push('It can switch when its turn ends.');
    }
    if (switchCommandOffered(row))
      lines.push(`Switch it now: \`fy ferret move ${row.id} -a ${row.candidate}\``);
    return lines;
  });
  // Each ferret is a paragraph of its own (a blank line between two), so three or more are not run into one.
  const fitted: string[] = [];
  let shown = 0;
  let used = 0;
  let offersCommand = false;
  for (const [index, block] of blocks.entries()) {
    const size = block.reduce((total, line) => total + line.length + 1, 0) + 1;
    // Room is kept for the closing "and N more" line, unless this is the last ferret and fits whole.
    const last = shown + 1 === count;
    if (used + size + (last ? 0 : MORE_ROOM) > MAX_AGENDA_DETAIL_LENGTH) break;
    fitted.push(block.join('\n'));
    // Whether a command really stands in the text that is written (a ferret left out for room shows none).
    const row = rows[index];
    if (row !== undefined && switchCommandOffered(row)) offersCommand = true;
    used += size;
    shown += 1;
  }
  if (shown < count) fitted.push(`…and ${count - shown} more.`);
  return { title, why, context: fitted.join('\n\n'), offersCommand };
}

/**
 * The ferrets that wait for a login, or that the Warden could not move, as ONE machine item (docs/agenda.md § The machine
 * agenda). Each is kept with the login it was on and what is known of its limit; it leaves the list when it is stopped, gone,
 * on another login, or its limit is over and it runs again, and the item closes when the list is empty. A stopped ferret is never listed.
 */
export class AutoMoveFailures {
  private readonly queue = new SerialQueue();

  constructor(
    private readonly store: MachineMembersStore,
    private readonly machine: MachineAgendaPort,
    private readonly facts: AutoMoveFacts,
    private readonly nowIso: () => string,
    /** The zone the owner's devices reported; Pacific when none did. */
    private readonly zone: () => string | undefined = () => undefined,
  ) {}

  /** The Warden could not move `sessionId`, or it waits for a login; `detail` says why. `quiet` raises without a push (the boot folding). */
  note(sessionId: string, detail: string, quiet = false, facts?: FailedFacts): Promise<boolean | undefined> {
    return this.queue.run(async () => {
      // `true`: the ferret is on the list now. `false`: it is stopped or gone (read), nothing is written. `undefined`: it could not be
      // read, so nothing is known and nothing is written.
      let now: Awaited<ReturnType<AutoMoveFacts['current']>>;
      try {
        now = await this.facts.current(sessionId);
      } catch {
        return undefined;
      }
      if (now === undefined) return false;
      const held = await this.store.read();
      const before = held[sessionId];
      const kept0 =
        facts !== undefined && facts.episode === undefined && before !== undefined && before[0] === now.agent
          ? keepOf(listedOf(sessionId, before), facts)
          : facts;
      // A moved ferret that was not handed its turn is marked by the state it stands in: a later change of it is a turn there.
      const kept =
        kept0?.landed === true && kept0.turnMark === undefined && now.stateAt !== undefined
          ? { ...kept0, turnMark: now.stateAt, ...(now.idle === true ? { turnIdle: true as const } : {}) }
          : kept0;
      await this.store.write({ ...held, [sessionId]: entryOf(now.agent, detail, kept) });
      await this.refresh(quiet);
      return sessionId in (await this.store.read());
    });
  }

  /**
   * The ferrets listed as waiting at a usage limit (not for a sign-in, not at a spend limit): the sweep reads each of them and takes out the one
   * that does not stand at a limit any more, so the owner's item never names a ferret that works.
   */
  waiting(): Promise<readonly string[]> {
    return this.queue.run(async () =>
      Object.entries(await this.store.read())
        .filter(([id, entry]) => {
          const row = listedOf(id, entry);
          return row.kind === 'waiting' && row.trigger !== 'login_ended' && row.trigger !== 'budget_exceeded';
        })
        .map(([id]) => id),
    );
  }

  /** The owner has been asked to approve the move, so the ferret is no longer one the Warden failed: drop it from the list. */
  forget(sessionId: string): Promise<void> {
    return this.queue.run(async () => {
      const held = await this.store.read();
      if (!(sessionId in held)) return;
      const { [sessionId]: _dropped, ...rest } = held;
      await this.store.write(rest);
      await this.refresh();
    });
  }

  /** Drop what no longer needs a move, then raise, refresh or close the item. */
  reconcile(): Promise<void> {
    return this.queue.run(async () => await this.refresh());
  }

  /** Whether the Warden resumes the ferret by itself now: asked again each time the words are made; the stored fact when nothing can be asked. */
  private async resumesNow(id: string, stored: boolean): Promise<Resumes> {
    if (this.facts.resumes === undefined) return stored ? 'yes' : 'no';
    const now = await this.facts.resumes(id).catch(() => undefined);
    return now === undefined ? 'unknown' : now ? 'yes' : 'no';
  }

  private async refresh(quiet = false): Promise<void> {
    const held = await this.store.read();
    const nowMs = Date.parse(this.nowIso());
    const kept: Record<string, readonly string[]> = {};
    const rows: FailedRow[] = [];
    let marked = false;
    for (const [id, entry] of Object.entries(held)) {
      let now: Awaited<ReturnType<AutoMoveFacts['current']>>;
      try {
        now = await this.facts.current(id);
      } catch {
        // Not read: the ferret stays on the list as it was stored, and the stored list is not rewritten without it.
        kept[id] = entry;
        rows.push({ ...listedOf(id, entry), resumes: 'unknown', midTurn: false, unread: true });
        continue;
      }
      if (now === undefined || now.agent !== entry[0]) continue;
      const listed = listedOf(id, entry);
      let entryNow = entry;
      if (listed.landed === true && listed.turnMark !== undefined && now.stateAt !== undefined) {
        if (listed.turnIdle !== true) {
          // The launch is not over (starting, then working by itself, then idle when the prompt is up): no turn was in any of that. The mark
          // follows it until the ferret is first seen IDLE; from then on a change of its state is a turn.
          if (now.stateAt !== listed.turnMark || now.idle === true) {
            const marked12 = [...entry.slice(0, 12)];
            marked12[10] = now.stateAt;
            marked12[11] = now.idle === true ? 'idle' : '';
            entryNow = marked12;
            marked = true;
          }
        } else if (now.stateAt !== listed.turnMark) {
          // It had a turn on its new login since: it is not "not started".
          continue;
        }
      }
      // Its limit is over and it runs again: nothing is waiting any more.
      if (listed.resetAtMs !== undefined && listed.resetAtMs <= nowMs && now.midTurn === true) continue;
      kept[id] = entryNow;
      rows.push({
        ...listed,
        // Without a reset time nothing resumes it, whatever its settings allow.
        resumes: listed.resetAtMs === undefined ? 'unknown' : await this.resumesNow(id, listed.resumesItself),
        ...(now.name === undefined ? {} : { name: now.name }),
        midTurn: now.midTurn === true,
      });
    }
    if (marked || Object.keys(kept).length !== Object.keys(held).length) await this.store.write(kept);
    if (rows.length === 0) {
      await this.machine.resolve(AUTO_MOVE_FAILED_REF, 'Every ferret is moved, stopped, running again or gone.');
      return;
    }
    rows.sort((a, b) => a.id.localeCompare(b.id));
    const shown: FailedRow[] = [];
    for (const row of rows) {
      // The login that could take it is read for every ferret that was read (its words depend on it); the command is offered only to a
      // ferret that can switch now.
      const candidate = row.unread === true ? undefined : await this.facts.candidate(row.id);
      shown.push(candidate === undefined ? row : { ...row, candidate });
    }
    const words = autoMoveFailedWords(shown, Number.isFinite(nowMs) ? nowMs : 0, this.zone() ?? OWNER_ZONE);
    await this.machine.raiseOrUpdate(
      AUTO_MOVE_FAILED_REF,
      {
        title: words.title,
        subject: words.title,
        why: words.why,
        context: words.context,
        // Said only when a command really stands under it: a ferret that waits with no free login has none to offer.
        howToResolve: words.offersCommand
          ? 'Nothing to answer. You can switch a ferret yourself with the command under it.'
          : 'Nothing to answer.',
        waitingSince: this.nowIso(),
        premise: 'The owner let the Warden move ferrets that hit a limit to another login.',
        notice: true,
        // A ferret that waits for a login is told quietly (nothing to do); a move that failed buzzes, as before.
        ...(quiet || !rows.some(row => row.kind === 'failed') ? {} : { ping: true as const }),
        kind: 'info',
      },
      shown.map(memberOf),
    );
  }
}
