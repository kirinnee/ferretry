import { createHash } from 'node:crypto';
import { ENDED_BLOCKING_URGENCY, ENDED_QUIET_URGENCY } from '../../../contract/ended-urgency.ts';
import {
  type AsksApiV2,
  type AskId,
  type AskRow,
  type AskState,
  RaiseKeySchema,
  RequestLine,
  clipAtWord,
  clipLines,
  closeRequest,
  openRequests,
} from '@ferretry/core-asks/contract/v2';
import type { JobsUnderMoves, NoticesState } from '../../../contract/index.ts';
import {
  JOBS_HOLD_MEMORY,
  JOBS_STOP_MEMORY,
  type JobsSaid,
  jobsWords,
  MOVES_AFTER_MS,
  MOVES_ALLOWED_MEMORY,
  MOVES_FRESH_MEMORY,
  movesAllowedWords,
} from './moves-allowed.ts';
import type { LoginNoticeReader, LoginNoticeRow, NoticeMemoryStore } from './types.ts';
import {
  ENDED_HOW_TO_RESOLVE,
  endedContext,
  endedHowTo,
  endedSubject,
  endedWhy,
  type LoginWords,
  restoredWords,
  subscriptionReminder,
  tokenReminder,
} from './wording.ts';

const DAY_MS = 86_400_000;
/** A Claude subscription sign-in is expected to end 27 days after it was made (a GUESS until measure M-1 says otherwise). */
const SUBSCRIPTION_LIFE_MS = 27 * DAY_MS;
const SUBSCRIPTION_REMIND_BEFORE_MS = 3 * DAY_MS;
/** A `claude setup-token` token lives one year (read from the binary, `31536000` seconds). */
const TOKEN_LIFE_MS = 365 * DAY_MS;
const TOKEN_REMIND_BEFORE_MS = 14 * DAY_MS;
/** More logins than this in one pass are not looked at: a bound on the writes one pass can make. */
const MAX_LOGINS_PER_PASS = 200;
/** The most distinct failing keys remembered for "warn once"; past it the set starts again. */
const MAX_WARNED = 500;

/** Every raise key Logins makes starts here: its own namespace, so it only ever touches asks it raised. */
const KEY_NAMESPACE = 'logins.';
const ENDED_PREFIX = `${KEY_NAMESPACE}login-ended:`;
const SUBSCRIPTION_PREFIX = `${KEY_NAMESPACE}reminder.sub:`;
const TOKEN_PREFIX = `${KEY_NAMESPACE}reminder.token:`;
const MOVES_ALLOWED_KEY = `${KEY_NAMESPACE}moves-allowed`;
/** What the settings say of background jobs, and the line that says it: its key, and the name it is remembered by. */
const JOBS_LINES = {
  no: { key: `${KEY_NAMESPACE}moves-jobs`, name: JOBS_HOLD_MEMORY },
  unset: { key: `${KEY_NAMESPACE}moves-stop-jobs`, name: JOBS_STOP_MEMORY },
} as const;
/** A login that ended with a COUNTED zero ferrets waiting is quiet (`contract/ended-urgency.ts`); not counted is loud, for ferrets may stand still. */
const endedUrgency = (row: Pick<LoginNoticeRow, 'waiting'>): number =>
  row.waiting === 0 ? ENDED_QUIET_URGENCY : ENDED_BLOCKING_URGENCY;
/** Where every item lands: the machine's own ledger, so no pass reads a ferret's board. */
const ABOUT = { kind: 'machine' } as const;

/** `logins.login-ended:<loginId>:<signIn>`: the one item per login and sign-in. A login id has no `:`, so the last colon splits it. */
export const endedEntry = (loginId: string, signIn: number): string => `${ENDED_PREFIX}${loginId}:${signIn}`;
const subscriptionReminderEntry = (loginId: string, signedInMs: number): string =>
  `${SUBSCRIPTION_PREFIX}${loginId}:${signedInMs}`;
const tokenReminderEntry = (loginId: string, issuedMs: number): string => `${TOKEN_PREFIX}${loginId}:${issuedMs}`;

/** The states an ask may be in: the lookup of a key's LATEST ask asks for every one of them. */
const EVERY_STATE: readonly AskState[] = ['open', 'answered', 'dismissed', 'archived'];

/** The most a title and a reason may say (the contract's own limits), so a long login name never fails a raise. */
const MAX_TITLE = 240;
const MAX_WHY = 2_048;
const oneLine = (text: string): string => clipAtWord(text, MAX_TITLE);

/** The id of a raise: the key, the words and the key's latest ask (id and state), so a re-word or a raise after a close is new. */
const raiseRequestId = (key: string, words: string, latest: Pick<AskRow, 'id' | 'state'> | undefined): string =>
  `logins.raise:${createHash('sha256')
    .update([key, words, latest === undefined ? 'none' : `${latest.id}:${latest.state}`].join('\u0000'))
    .digest('hex')
    .slice(0, 24)}`;

/** `<prefix><loginId>:<number>` to its parts, or `undefined` when the entry is not that kind. */
function parseEntry(value: string, prefix: string): { readonly loginId: string; readonly number: number } | undefined {
  if (!value.startsWith(prefix)) return undefined;
  const rest = value.slice(prefix.length);
  const cut = rest.lastIndexOf(':');
  const number = Number(rest.slice(cut + 1));
  return cut > 0 && Number.isInteger(number) && number >= 0 ? { loginId: rest.slice(0, cut), number } : undefined;
}

export interface LoginNoticesDeps {
  readonly asks: () => AsksApiV2 | undefined;
  readonly reader: LoginNoticeReader;
  readonly memory: NoticeMemoryStore;
  readonly nowMs: () => number;
  /** This computer's id, so a line that names a page of Settings can link to it. Absent: the page is named in words alone. */
  readonly daemonId?: string;
  /** Whether it is PROVED that this computer has, and had, no login: every read answered and none was there. In doubt it says no. */
  readonly noLoginEver?: () => Promise<boolean>;
  /** Whether a page shows a notice now: the Agenda is on. Without it the Inbox has the Requests alone, and a line nobody can see must begin no hour. Absent: it does. */
  readonly noticesShown?: () => boolean;
  readonly warn: (message: string, fields: Readonly<Record<string, string>>) => void;
  /** Whether the Claude subscription reminder is said at all. OFF by default: its 27 days is a guess and nothing supplies a sign-in time yet. */
  readonly subscriptionReminders?: boolean;
  /**
   * What the settings say of background jobs in the way of an automatic move: the question to ask, or `undefined` while nobody has brought
   * an answer (the plugin that moves ferrets starts after this one). Left out: nothing is ever said of jobs.
   */
  readonly aboutJobs?: () => (() => Promise<JobsUnderMoves | undefined>) | undefined;
}

interface NoticePassResult {
  readonly raised: number;
  readonly closed: number;
  readonly reminded: number;
}

interface MutableMemory {
  raised: Record<string, number>;
  tokenReminded: Record<string, number>;
  subscriptionReminded: Record<string, number>;
}

/** The words of one item: its title (one line), the first line of its reason and its details. */
type Words = LoginWords;

/**
 * The "a login ended" notice and its reminders. A pass is a LEVEL read: it states what should be on the machine agenda and
 * makes the agenda match, so a lost hint is repaired by the next pass and a repeat pass changes nothing (a standing raise
 * with the same words writes nothing). What was already said is kept in Logins' OWN state, checked before the agenda: the
 * agenda keeps only its newest closed items, so a dismissed notice cannot be told from a never-raised one by the agenda
 * alone. Every lookup is by one raise key, one row (`limit: 1`): a pass never walks the agenda, and only ever touches asks
 * under the `logins.` namespace. Nothing here holds a credential, a token or a code: it reads names, counters and dates.
 */
export class LoginNotices {
  /** The last `waiting` count seen per ended entry, so the closing line can say "N ferrets waited for it". In memory only: a restart loses a count, never an item. */
  readonly #lastWaiting = new Map<string, number>();
  /**
   * The ferrets that waited while an ended entry was said, so a put-away one is said again once per ferret. In memory only: after a restart the
   * first look is the new measure, so a restart alone never repeats an item (a ferret that began to wait while Ferretry was down is not told).
   */
  readonly #toldWaiters = new Map<string, ReadonlySet<string>>();
  /** Keys a failure was already warned about: one line per key, not one per pass. Cleared for a key when it works. */
  readonly #warned = new Set<string>();
  /** Whether this run looked already if the computer is a fresh one: only its FIRST look can tell. */
  #lookedFresh = false;
  /** The line about moves waited one pass for the answer about jobs, so it is one line and not two. */
  #waitedForJobs = false;
  /** One queue per "ended" request key: its raise, its close and a sweep of it run one at a time (a sweep asks the login's own state when its turn comes). */
  readonly #line = new RequestLine();

  constructor(private readonly deps: LoginNoticesDeps) {}

  async reconcile(signal?: AbortSignal): Promise<NoticePassResult> {
    await this.#rememberFresh();
    const asks = this.deps.asks();
    if (asks === undefined) return { raised: 0, closed: 0, reminded: 0 };
    const all = await this.deps.reader.rows();
    const rows = all.slice(0, MAX_LOGINS_PER_PASS);
    const stored = await this.deps.memory.read();
    const memory: MutableMemory = {
      raised: { ...stored.raised },
      tokenReminded: { ...stored.tokenReminded },
      subscriptionReminded: { ...stored.subscriptionReminded },
    };
    // A login gone from the read forgets its record, so a login added again under the same id starts its counter fresh.
    // An empty read says nothing (no logins, or none read), so it forgets nothing.
    if (all.length > 0) {
      const present = new Set([
        ...all.map(row => row.id),
        ...[MOVES_ALLOWED_MEMORY, MOVES_FRESH_MEMORY, JOBS_HOLD_MEMORY, JOBS_STOP_MEMORY],
      ]);
      for (const map of [memory.raised, memory.tokenReminded, memory.subscriptionReminded])
        for (const id of Object.keys(map)) if (!present.has(id)) delete map[id];
    }
    // What was said before this pass: its items are the only ones that can have gone stale.
    const said = rows.flatMap(row => this.#saidBefore(stored, row));
    let raised = 0;
    let closed = 0;
    let reminded = 0;

    for (const row of rows) {
      if (signal?.aborted === true) break;
      try {
        if (row.ended !== undefined) {
          if (await this.#ended(asks, memory, row, row.ended.signIn, row.ended.reason)) raised += 1;
        } else reminded += await this.#reminders(asks, memory, row);
      } catch (error) {
        this.#warnOnce(`${row.id}:pass`, 'a login notice could not be written', row.id, error);
      }
    }

    if (signal?.aborted !== true && (await this.#movesAllowed(asks, memory, rows))) raised += 1;

    // Close what no longer holds: an ended item whose (login, sign-in) is not ended now, and a reminder whose cause is gone
    // (a new sign-in or token, or the login has since ended). Level, not edge. A login not read keeps its items (absence is not a restore).
    const byId = new Map(rows.map(row => [row.id, row] as const));
    for (const key of said) {
      if (signal?.aborted === true) break;
      const row = this.#staleOwner(key, byId);
      if (row === undefined) continue;
      try {
        const ended = key.startsWith(ENDED_PREFIX);
        if (await (ended ? this.#line.end(key, () => this.#close(asks, key, row)) : this.#close(asks, key, row)))
          closed += 1;
      } catch (error) {
        this.#warnOnce(`${row.id}:close:${key}`, 'a login notice could not be closed', row.id, error);
      }
    }

    if (signal?.aborted !== true) await this.#sweepOneOffs(asks, byId);
    await this.#save(stored, memory);
    return { raised, closed, reminded };
  }

  /** Before anything else is looked at, once: a computer with no login needs no hour before ferrets move (`moves-allowed.ts`). */
  async #rememberFresh(): Promise<void> {
    if (this.#lookedFresh) return;
    this.#lookedFresh = true;
    const stored = await this.deps.memory.read();
    if (stored.raised[MOVES_ALLOWED_MEMORY] !== undefined || stored.raised[MOVES_FRESH_MEMORY] !== undefined) return;
    if ((await this.deps.noLoginEver?.().catch(() => false)) !== true) return;
    await this.#save(stored, {
      raised: { ...stored.raised, [MOVES_FRESH_MEMORY]: 1 },
      tokenReminded: { ...stored.tokenReminded },
      subscriptionReminded: { ...stored.subscriptionReminded },
    });
  }

  /**
   * Says once that ferrets move between the logins by themselves now (`moves-allowed.ts`), and never again, whatever became of the line. What is
   * remembered is WHEN the line stood: the moves begin an hour after it, so a line that could not be written, or that no page would show, lets nothing
   * move. What becomes of the background jobs in the way is said too, in the same line, or once alone when the logins were told before: they are stopped
   * by default, from an hour after that on, or the settings hold a "no" and they still hold a move.
   */
  async #movesAllowed(asks: AsksApiV2, memory: MutableMemory, rows: readonly LoginNoticeRow[]): Promise<boolean> {
    const { raised } = memory;
    if (raised[MOVES_ALLOWED_MEMORY] !== undefined && raised[JOBS_STOP_MEMORY] !== undefined) return false;
    if (this.deps.aboutJobs !== undefined && this.deps.aboutJobs() === undefined && !this.#waitedForJobs) {
      this.#waitedForJobs = true;
      return false;
    }
    if (this.deps.noticesShown?.() === false) return false;
    try {
      const jobs = await this.#jobsToSay(memory);
      const from = raised[MOVES_FRESH_MEMORY] === undefined ? this.deps.nowMs() + MOVES_AFTER_MS : undefined;
      const words =
        raised[MOVES_ALLOWED_MEMORY] === undefined
          ? movesAllowedWords(rows, from, jobs, this.deps.daemonId)
          : undefined;
      if (words !== undefined && (await this.#onceEver(asks, memory, MOVES_ALLOWED_MEMORY, MOVES_ALLOWED_KEY, words))) {
        if (jobs !== undefined) raised[JOBS_LINES[jobs.says].name] = this.deps.nowMs();
        return true;
      }
      const alone = jobs === undefined ? undefined : jobsWords(rows, jobs, this.deps.daemonId);
      if (jobs === undefined || alone === undefined) return false;
      const { name, key } = JOBS_LINES[jobs.says];
      return await this.#onceEver(asks, memory, name, key, alone);
    } catch (error) {
      this.#warnOnce('moves-allowed', 'the line about automatic moves could not be written', 'notices', error);
      return false;
    }
  }

  /** Raises a line that is said once ever, remembers when it stood, and answers whether it was said now: Asks may remember one that Logins forgot. */
  async #onceEver(asks: AsksApiV2, memory: MutableMemory, name: string, key: string, words: Words): Promise<boolean> {
    const now = this.deps.nowMs();
    const latest = await this.#latest(asks, key);
    if (latest === undefined) await this.#standing(asks, key, latest, words, ENDED_QUIET_URGENCY, null);
    // A line that stood already, with only this record lost, counts from the time it says itself; one that says none counts from now.
    const stood = latest === undefined ? now : Date.parse(latest.at);
    memory.raised[name] = Number.isFinite(stood) ? Math.max(0, Math.round(stood)) : now;
    return latest === undefined;
  }

  /**
   * What the owner must still hear of background jobs. Nothing once it was said that they are stopped (a "no" written after it is the owner's own
   * answer), nor on a computer set up fresh, where they never held a move. An answer that cannot be had says nothing; the next pass asks again.
   */
  async #jobsToSay({ raised }: MutableMemory): Promise<JobsSaid | undefined> {
    const jobs = await this.deps
      .aboutJobs?.()?.()
      .catch(() => undefined);
    if (
      jobs === undefined ||
      raised[JOBS_STOP_MEMORY] !== undefined ||
      raised[JOBS_LINES[jobs.says].name] !== undefined
    )
      return undefined;
    if (jobs.says === 'unset' && raised[MOVES_FRESH_MEMORY] !== undefined) return undefined;
    return { ...jobs, from: this.deps.nowMs() + MOVES_AFTER_MS };
  }

  /**
   * The "needs signing in again" requests: an older build also made a small agenda beside each. Every
   * one still open is found by the key of its sign-in, whatever became of its notice (the owner may have dismissed it, a crash may have
   * closed one half), and closed when that sign-in is no longer the login's ended one. A login not read keeps its request (absence is
   * not a restore). A pass's `closed` counts notices only.
   */
  async #sweepOneOffs(asks: AsksApiV2, byId: ReadonlyMap<string, LoginNoticeRow>): Promise<void> {
    try {
      for (const open of await openRequests(asks, ENDED_PREFIX, ['notice'])) {
        const entry = parseEntry(open.key, ENDED_PREFIX);
        const row = entry === undefined ? undefined : byId.get(entry.loginId);
        if (entry === undefined || row === undefined || row.ended?.signIn === entry.number) continue;
        // Decided again in the key's own queue, on the login's state read THEN: a sign-in that ended since this pass read is live.
        await this.#line.sweep(
          open.key,
          async () => await this.#stillEnded(entry),
          async () =>
            await closeRequest(
              asks,
              open.key,
              { reason: 'withdrawn' },
              `logins.close:${createHash('sha256').update(open.key).digest('hex').slice(0, 24)}`,
            ),
        );
      }
    } catch (error) {
      this.#warnOnce('one-offs', 'the login requests could not be swept', 'notices', error);
    }
  }

  /**
   * Whether this sign-in is the login's ended one now (read when asked). A login not read, or a read that fails, says yes: absence is not
   * a restore, and a request is never closed on a guess.
   */
  async #stillEnded(entry: { readonly loginId: string; readonly number: number }): Promise<boolean> {
    const rows = await this.deps.reader.rows().catch(() => undefined);
    const row = rows?.find(each => each.id === entry.loginId);
    return row === undefined || row.ended?.signIn === entry.number;
  }

  /** The keys of the items this login was told about, from what Logins remembers saying (never from a walk of the agenda). */
  #saidBefore(stored: NoticesState, row: LoginNoticeRow): readonly string[] {
    const keys: string[] = [];
    const ended = stored.raised[row.id];
    if (ended !== undefined) keys.push(endedEntry(row.id, ended));
    const token = stored.tokenReminded[row.id];
    if (token !== undefined) keys.push(tokenReminderEntry(row.id, token));
    const subscription = stored.subscriptionReminded[row.id];
    if (subscription !== undefined) keys.push(subscriptionReminderEntry(row.id, subscription));
    return keys;
  }

  /** The login a stale item belongs to, or `undefined` when the item still holds or its login was not read (absence is not a restore). */
  #staleOwner(item: string, byId: ReadonlyMap<string, LoginNoticeRow>): LoginNoticeRow | undefined {
    const ended = parseEntry(item, ENDED_PREFIX);
    if (ended !== undefined) {
      const row = byId.get(ended.loginId);
      return row !== undefined && row.ended?.signIn !== ended.number ? row : undefined;
    }
    const token = parseEntry(item, TOKEN_PREFIX);
    if (token !== undefined) {
      const row = byId.get(token.loginId);
      return row !== undefined && (row.ended !== undefined || tokenAnchor(row) !== token.number) ? row : undefined;
    }
    // The only other key Logins said is a subscription reminder: every key here came from what Logins remembered saying.
    const subscription = parseEntry(item, SUBSCRIPTION_PREFIX);
    const row = subscription === undefined ? undefined : byId.get(subscription.loginId);
    return row !== undefined && (row.ended !== undefined || this.#subscriptionAnchor(row) !== subscription?.number)
      ? row
      : undefined;
  }

  /** The latest ask this key ever made, in any state: ONE row. */
  async #latest(asks: AsksApiV2, key: string): Promise<AskRow | undefined> {
    const page = await asks.find({ key: RaiseKeySchema.parse(key), state: [...EVERY_STATE], limit: 1 });
    return page.rows[0];
  }

  /**
   * Raise or restate the one item for this sign-in. One already said and no longer open is settled (the owner put it away), and is said again
   * ONLY when a ferret waits for the login that was not among those he was told about: nothing else tells him that it stands still.
   */
  async #ended(
    asks: AsksApiV2,
    memory: MutableMemory,
    row: LoginNoticeRow,
    signIn: number,
    reason: NonNullable<LoginNoticeRow['ended']>['reason'],
  ): Promise<boolean> {
    const key = endedEntry(row.id, signIn);
    const latest = await this.#latest(asks, key);
    const isOpen = latest?.state === 'open';
    // Settled: we said this sign-in (or a later one) and the item is not open now, or the agenda shows it closed.
    // Our own record comes first: it outlives the agenda's cap on closed items.
    const settled = !isOpen && ((memory.raised[row.id] ?? -1) >= signIn || latest !== undefined);
    const told = this.#toldWaiters.get(key);
    const oneMoreWaits = told !== undefined && row.waiters?.some(ferret => !told.has(ferret)) === true;
    if (settled && !oneMoreWaits) {
      this.#tellWaiters(key, row);
      memory.raised[row.id] = Math.max(memory.raised[row.id] ?? signIn, signIn);
      return false;
    }
    if (row.waiting !== undefined) this.#lastWaiting.set(key, row.waiting);
    await this.#line.raise(key, async () => {
      await this.#standing(
        asks,
        key,
        latest,
        { subject: endedSubject(row), why: endedWhy(row), context: endedContext(row, reason) },
        endedUrgency(row),
        endedHowTo(row),
      );
    });
    this.#tellWaiters(key, row);
    this.#warned.delete(`${row.id}:pass`);
    memory.raised[row.id] = Math.max(memory.raised[row.id] ?? signIn, signIn);
    return !isOpen;
  }

  /** Every ferret that waits now counts as told, for as long as this sign-in is the ended one. Unread ones change nothing. */
  #tellWaiters(key: string, row: LoginNoticeRow): void {
    if (row.waiters !== undefined)
      this.#toldWaiters.set(key, new Set([...(this.#toldWaiters.get(key) ?? []), ...row.waiters]));
  }

  /** States the one item for `key` whole: a new ask when none is open, the same ask re-worded in place when one is. */
  async #standing(
    asks: AsksApiV2,
    key: string,
    latest: AskRow | undefined,
    words: Words,
    urgency: number,
    howToResolve: string | null,
  ): Promise<AskId> {
    const title = oneLine(words.subject);
    const why = clipLines(words.why, MAX_WHY);
    return await asks.raise(
      {
        kind: 'notice',
        title: title === '' ? 'Login' : title,
        why: why === '' ? title || 'Login' : why,
        ...(words.context === undefined ? {} : { context: words.context }),
        ...(howToResolve === null ? {} : { howToResolve }),
        urgency,
        about: ABOUT,
        raisedBy: 'daemon',
      },
      {
        requestId: raiseRequestId(
          key,
          `${title}\u0000${why}\u0000${words.context ?? ''}\u0000${String(urgency)}`,
          latest,
        ),
        raiseKey: RaiseKeySchema.parse(key),
        mode: 'standing',
      },
    );
  }

  /** Closes the item for `key` when one is open: an ended item first says "this login works again", then withdraws. */
  async #close(asks: AsksApiV2, key: string, row: LoginNoticeRow): Promise<boolean> {
    this.#toldWaiters.delete(key);
    const latest = await this.#latest(asks, key);
    if (latest === undefined || latest.state !== 'open') return false;
    let id: AskId = latest.id;
    if (key.startsWith(ENDED_PREFIX)) {
      const waited = this.#lastWaiting.get(key);
      id = await this.#standing(asks, key, latest, restoredWords(row, waited), 1, null);
    }
    await asks.close(id, { reason: 'withdrawn' }, { requestId: `logins.close:${id}` });
    this.#lastWaiting.delete(key);
    return true;
  }

  #subscriptionAnchor(row: LoginNoticeRow): number | undefined {
    if (this.deps.subscriptionReminders !== true || row.tokenIssuedAt !== undefined || row.signedInAt === undefined)
      return undefined;
    const at = Date.parse(row.signedInAt);
    return Number.isFinite(at) ? at : undefined;
  }

  /** The two reminders, each said once per anchor time (the token's issue time, the sign-in time): a new one earns its own. */
  async #reminders(asks: AsksApiV2, memory: MutableMemory, row: LoginNoticeRow): Promise<number> {
    const now = this.deps.nowMs();
    const token = tokenAnchor(row);
    if (token !== undefined) {
      const end = token + TOKEN_LIFE_MS;
      if (now < end - TOKEN_REMIND_BEFORE_MS) return 0;
      return await this.#remind(
        asks,
        memory.tokenReminded,
        row,
        token,
        tokenReminderEntry(row.id, token),
        tokenReminder(row, end),
      );
    }
    const signedIn = this.#subscriptionAnchor(row);
    if (signedIn === undefined) return 0;
    const end = signedIn + SUBSCRIPTION_LIFE_MS;
    if (now < end - SUBSCRIPTION_REMIND_BEFORE_MS) return 0;
    return await this.#remind(
      asks,
      memory.subscriptionReminded,
      row,
      signedIn,
      subscriptionReminderEntry(row.id, signedIn),
      subscriptionReminder(row, end),
    );
  }

  async #remind(
    asks: AsksApiV2,
    said: Record<string, number>,
    row: LoginNoticeRow,
    anchor: number,
    key: string,
    words: Words,
  ): Promise<number> {
    if (said[row.id] === anchor) return 0;
    const latest = await this.#latest(asks, key);
    if (latest !== undefined) {
      said[row.id] = anchor;
      return 0;
    }
    const title = oneLine(words.subject);
    const why = clipLines(words.why, MAX_WHY);
    await asks.notify(
      {
        title: title === '' ? 'Login' : title,
        why: why === '' ? title || 'Login' : why,
        ...(words.context === undefined ? {} : { context: words.context }),
        howToResolve: ENDED_HOW_TO_RESOLVE,
        about: ABOUT,
        raisedBy: 'daemon',
      },
      {
        requestId: raiseRequestId(key, `${title}\u0000${why}\u0000${words.context ?? ''}`, undefined),
        raiseKey: RaiseKeySchema.parse(key),
      },
    );
    said[row.id] = anchor;
    return 1;
  }

  async #save(before: NoticesState, memory: MutableMemory): Promise<void> {
    const next: NoticesState = { format: 1, ...memory };
    if (JSON.stringify(next) === JSON.stringify(before)) return;
    try {
      await this.deps.memory.write(next);
    } catch (error) {
      this.#warnOnce('memory', 'the login notices memory could not be written', 'notices', error);
    }
  }

  /** One warning per failing key until it works again, so a full agenda is said once, not every five minutes. */
  #warnOnce(key: string, message: string, login: string, error: unknown): void {
    if (this.#warned.has(key)) return;
    if (this.#warned.size >= MAX_WARNED) this.#warned.clear();
    this.#warned.add(key);
    this.deps.warn(message, { login, reason: error instanceof Error ? error.message : 'unknown' });
  }
}

/** A token login's one anchor: when its token was made, in ms. */
function tokenAnchor(row: LoginNoticeRow): number | undefined {
  if (row.tokenIssuedAt === undefined) return undefined;
  const at = Date.parse(row.tokenIssuedAt);
  return Number.isFinite(at) ? at : undefined;
}
