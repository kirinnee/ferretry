import {
  type AsksApi,
  type AskRef,
  type AskSummary,
  type EntryId,
  MACHINE_AGENDA_ID,
  type SourceKey,
} from '@ferretry/core-asks/contract';
import type { FerretId } from '@ferretry/kernel/contract';
import type { NoticesState } from '../../../contract/index.ts';
import type { LoginNoticeReader, LoginNoticeRow, NoticeMemoryStore } from './types.ts';
import {
  ENDED_HOW_TO_RESOLVE,
  endedSubject,
  endedWhy,
  restoredSubject,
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

const SOURCE = 'daemon' as SourceKey;
/** Every item lands on the machine agenda, so every read names it: no pass reads a ferret's own board. */
const BOARD = MACHINE_AGENDA_ID;
const ENDED_PREFIX = 'login-ended:';
const SUBSCRIPTION_PREFIX = 'reminder.sub:';
const TOKEN_PREFIX = 'reminder.token:';
const entry = (value: string): EntryId => value as EntryId;

/** `login-ended:<loginId>:<signIn>`: the one item per login and sign-in. A login id has no `:`, so the last colon splits it. */
export const endedEntry = (loginId: string, signIn: number): string => `${ENDED_PREFIX}${loginId}:${signIn}`;
const subscriptionReminderEntry = (loginId: string, signedInMs: number): string =>
  `${SUBSCRIPTION_PREFIX}${loginId}:${signedInMs}`;
const tokenReminderEntry = (loginId: string, issuedMs: number): string => `${TOKEN_PREFIX}${loginId}:${issuedMs}`;

/** `<prefix><loginId>:<number>` to its parts, or `undefined` when the entry is not that kind. */
function parseEntry(value: string, prefix: string): { readonly loginId: string; readonly number: number } | undefined {
  if (!value.startsWith(prefix)) return undefined;
  const rest = value.slice(prefix.length);
  const cut = rest.lastIndexOf(':');
  const number = Number(rest.slice(cut + 1));
  return cut > 0 && Number.isInteger(number) && number >= 0 ? { loginId: rest.slice(0, cut), number } : undefined;
}

interface LoginNoticesDeps {
  readonly asks: () => AsksApi | undefined;
  readonly reader: LoginNoticeReader;
  readonly memory: NoticeMemoryStore;
  readonly nowMs: () => number;
  readonly warn: (message: string, fields: Readonly<Record<string, string>>) => void;
  /** Whether the Claude subscription reminder is said at all. OFF by default: its 27 days is a guess and nothing supplies a sign-in time yet. */
  readonly subscriptionReminders?: boolean;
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

/** What one pass read from the machine agenda: its open and its closed items, by entry. Two reads, however many logins. */
interface BoardIndex {
  readonly open: ReadonlyMap<string, AskSummary>;
  readonly closed: ReadonlyMap<string, AskSummary>;
}

async function readBoard(asks: AsksApi): Promise<BoardIndex> {
  const by = async (state: 'open' | 'closed'): Promise<ReadonlyMap<string, AskSummary>> =>
    new Map(
      (await asks.open({ source: SOURCE, ferret: BOARD as FerretId, state })).map(
        item => [item.entry as string, item] as const,
      ),
    );
  return { open: await by('open'), closed: await by('closed') };
}

/**
 * The "a login ended" notice and its reminders. A pass is a LEVEL read: it states what should be on the board and makes
 * the board match, so a lost hint is repaired by the next pass and a repeat pass changes nothing (Asks writes nothing for
 * a restatement that is the same). What was already said is kept in Logins' OWN state, checked before the board: the
 * agenda keeps only its newest closed items, so a dismissed notice cannot be told from a never-raised one by the board
 * alone. Nothing here holds a credential, a token or a code: it reads names, counters and dates.
 */
export class LoginNotices {
  /** The last `waiting` count seen per ended entry, so the closing line can say "N ferrets resumed". In memory only: a restart loses a count, never an item. */
  readonly #lastWaiting = new Map<string, number>();
  /** Keys a failure was already warned about: one line per key, not one per pass. Cleared for a key when it works. */
  readonly #warned = new Set<string>();

  constructor(private readonly deps: LoginNoticesDeps) {}

  async reconcile(signal?: AbortSignal): Promise<NoticePassResult> {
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
      const present = new Set(all.map(row => row.id));
      for (const map of [memory.raised, memory.tokenReminded, memory.subscriptionReminded])
        for (const id of Object.keys(map)) if (!present.has(id)) delete map[id];
    }
    const board = await readBoard(asks);
    let raised = 0;
    let closed = 0;
    let reminded = 0;

    for (const row of rows) {
      if (signal?.aborted === true) break;
      try {
        if (row.ended !== undefined) {
          if (await this.#ended(asks, board, memory, row, row.ended.signIn, row.ended.reason)) raised += 1;
        } else reminded += await this.#reminders(asks, board, memory, row);
      } catch (error) {
        this.#warnOnce(`${row.id}:pass`, 'a login notice could not be written', row.id, error);
      }
    }

    // Close what no longer holds, from the one open read: an ended item whose (login, sign-in) is not ended now, and a
    // reminder whose cause is gone (a new sign-in or token, or the login has since ended). Level, not edge.
    const byId = new Map(rows.map(row => [row.id, row] as const));
    for (const item of board.open.values()) {
      if (signal?.aborted === true) break;
      const row = this.#staleOwner(item.entry, byId);
      if (row === undefined) continue;
      try {
        await this.#close(asks, item, row);
        closed += 1;
      } catch (error) {
        this.#warnOnce(`${row.id}:close:${item.entry}`, 'a login notice could not be closed', row.id, error);
      }
    }

    await this.#save(stored, memory);
    return { raised, closed, reminded };
  }

  /** The login a stale open item belongs to, or `undefined` when the item still holds or its login was not read (absence is not a restore). */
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
    const subscription = parseEntry(item, SUBSCRIPTION_PREFIX);
    if (subscription !== undefined) {
      const row = byId.get(subscription.loginId);
      return row !== undefined && (row.ended !== undefined || this.#subscriptionAnchor(row) !== subscription.number)
        ? row
        : undefined;
    }
    return undefined;
  }

  /** Raise or restate the one item for this sign-in. One already said and no longer open is settled, and never raised again. */
  async #ended(
    asks: AsksApi,
    board: BoardIndex,
    memory: MutableMemory,
    row: LoginNoticeRow,
    signIn: number,
    reason: NonNullable<LoginNoticeRow['ended']>['reason'],
  ): Promise<boolean> {
    const key = endedEntry(row.id, signIn);
    const isOpen = board.open.has(key);
    // Settled: we said this sign-in (or a later one) and the item is not open now, or the board shows it closed.
    // Our own record comes first: it outlives the agenda's cap on closed items.
    if (!isOpen && ((memory.raised[row.id] ?? -1) >= signIn || board.closed.has(key))) {
      memory.raised[row.id] = Math.max(memory.raised[row.id] ?? signIn, signIn);
      return false;
    }
    if (row.waiting !== undefined) this.#lastWaiting.set(key, row.waiting);
    await asks.standing({
      source: SOURCE,
      ref: {},
      entry: entry(key),
      subject: endedSubject(row),
      why: endedWhy(reason),
      howToResolve: ENDED_HOW_TO_RESOLVE,
      raisedBy: { kind: 'daemon' },
      ferret: BOARD,
      blocking: true,
    });
    this.#warned.delete(`${row.id}:pass`);
    memory.raised[row.id] = Math.max(memory.raised[row.id] ?? signIn, signIn);
    return !isOpen;
  }

  async #close(asks: AsksApi, item: AskSummary, row: LoginNoticeRow): Promise<void> {
    const ref: AskRef = { ferret: item.ferret ?? BOARD, id: item.id };
    if (item.entry.startsWith(ENDED_PREFIX)) {
      const resumed = this.#lastWaiting.get(item.entry);
      await asks.standing({
        source: SOURCE,
        ref: {},
        entry: entry(item.entry),
        subject: restoredSubject(row, resumed),
        why: 'This login works again.',
        raisedBy: { kind: 'daemon' },
        ferret: ref.ferret,
      });
    }
    await asks.close(ref, 'withdrawn');
    this.#lastWaiting.delete(item.entry);
  }

  #subscriptionAnchor(row: LoginNoticeRow): number | undefined {
    if (this.deps.subscriptionReminders !== true || row.tokenIssuedAt !== undefined || row.signedInAt === undefined)
      return undefined;
    const at = Date.parse(row.signedInAt);
    return Number.isFinite(at) ? at : undefined;
  }

  /** The two reminders, each said once per anchor time (the token's issue time, the sign-in time): a new one earns its own. */
  async #reminders(asks: AsksApi, board: BoardIndex, memory: MutableMemory, row: LoginNoticeRow): Promise<number> {
    const now = this.deps.nowMs();
    const token = tokenAnchor(row);
    if (token !== undefined) {
      const end = token + TOKEN_LIFE_MS;
      if (now < end - TOKEN_REMIND_BEFORE_MS) return 0;
      return await this.#remind(
        asks,
        board,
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
      board,
      memory.subscriptionReminded,
      row,
      signedIn,
      subscriptionReminderEntry(row.id, signedIn),
      subscriptionReminder(row, end),
    );
  }

  async #remind(
    asks: AsksApi,
    board: BoardIndex,
    said: Record<string, number>,
    row: LoginNoticeRow,
    anchor: number,
    key: string,
    words: { readonly subject: string; readonly why: string },
  ): Promise<number> {
    if (said[row.id] === anchor) return 0;
    if (board.open.has(key) || board.closed.has(key)) {
      said[row.id] = anchor;
      return 0;
    }
    await asks.notify({
      source: SOURCE,
      ref: {},
      entry: entry(key),
      subject: words.subject,
      why: words.why,
      howToResolve: ENDED_HOW_TO_RESOLVE,
      raisedBy: { kind: 'daemon' },
      ferret: BOARD,
    });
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
