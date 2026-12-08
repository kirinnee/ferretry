import type { AsksApi, AskRef, AskSummary, EntryId, SourceKey } from '@ferretry/core-asks/contract';
import type { LoginNoticeReader, LoginNoticeRow } from './types.ts';
import {
  ENDED_HOW_TO_RESOLVE,
  endedSubject,
  endedWhy,
  restoredSubject,
  subscriptionReminder,
  tokenReminder,
} from './wording.ts';

const DAY_MS = 86_400_000;
/** A Claude subscription sign-in is expected to end 27 days after it was made (a guess until measure M-1 says otherwise). */
const SUBSCRIPTION_LIFE_MS = 27 * DAY_MS;
const SUBSCRIPTION_REMIND_BEFORE_MS = 3 * DAY_MS;
/** A `claude setup-token` token lives one year (read from the binary, `31536000` seconds). */
const TOKEN_LIFE_MS = 365 * DAY_MS;
const TOKEN_REMIND_BEFORE_MS = 14 * DAY_MS;
/** More logins than this in one pass are not looked at: a bound on the asks calls one pass can make. */
const MAX_LOGINS_PER_PASS = 200;

const SOURCE = 'daemon' as SourceKey;
const BOARD = 'machine-agenda';
const ENDED_PREFIX = 'login-ended:';
const entry = (value: string): EntryId => value as EntryId;

/** `login-ended:<loginId>:<signIn>`: the one item per login and sign-in. A login id has no `:`, so the last colon splits it. */
export const endedEntry = (loginId: string, signIn: number): string => `${ENDED_PREFIX}${loginId}:${signIn}`;
const parseEndedEntry = (value: string): { readonly loginId: string; readonly signIn: number } | undefined => {
  if (!value.startsWith(ENDED_PREFIX)) return undefined;
  const rest = value.slice(ENDED_PREFIX.length);
  const cut = rest.lastIndexOf(':');
  const signIn = Number(rest.slice(cut + 1));
  return cut > 0 && Number.isInteger(signIn) && signIn >= 0 ? { loginId: rest.slice(0, cut), signIn } : undefined;
};

const subscriptionReminderEntry = (loginId: string, signInCounter: number): string =>
  `reminder.sub:${loginId}:${signInCounter}`;
const tokenReminderEntry = (loginId: string, issuedAtMs: number): string => `reminder.token:${loginId}:${issuedAtMs}`;

/**
 * Whether an item with this entry is on the board: `open`, `settled` (answered or closed, by the owner or by us), or
 * `none`. `open` defaults to open items only, so each state is asked for by name.
 */
async function stateOf(asks: AsksApi, key: string): Promise<'open' | 'settled' | 'none'> {
  if ((await asks.open({ source: SOURCE, entry: entry(key), state: 'open' })).length > 0) return 'open';
  for (const state of ['closed', 'answered'] as const)
    if ((await asks.open({ source: SOURCE, entry: entry(key), state })).length > 0) return 'settled';
  return 'none';
}

interface LoginNoticesDeps {
  readonly asks: () => AsksApi | undefined;
  readonly reader: LoginNoticeReader;
  readonly nowMs: () => number;
  readonly warn: (message: string, fields: Readonly<Record<string, string>>) => void;
}

interface NoticePassResult {
  readonly raised: number;
  readonly closed: number;
  readonly reminded: number;
}

/**
 * The "a login ended" notice and its reminders. A pass is a LEVEL read: it states what should be on the board and makes
 * the board match, so a lost hint is repaired by the next pass and a repeat pass changes nothing (Asks writes nothing for
 * a restatement that is the same). Nothing here holds a credential, a token or a code: it reads names, counters and dates.
 */
export class LoginNotices {
  /** The last `waiting` count seen per ended entry, so the closing line can say "N resumed". In memory only: a restart loses a count, never an item. */
  readonly #lastWaiting = new Map<string, number>();

  constructor(private readonly deps: LoginNoticesDeps) {}

  async reconcile(signal?: AbortSignal): Promise<NoticePassResult> {
    const asks = this.deps.asks();
    if (asks === undefined) return { raised: 0, closed: 0, reminded: 0 };
    const rows = (await this.deps.reader.rows()).slice(0, MAX_LOGINS_PER_PASS);
    let raised = 0;
    let closed = 0;
    let reminded = 0;

    const endedKeys = new Set<string>();
    for (const row of rows) {
      if (row.ended !== undefined) endedKeys.add(endedEntry(row.id, row.ended.signIn));
    }

    for (const row of rows) {
      if (signal?.aborted === true) break;
      try {
        if (row.ended !== undefined && (await this.#ended(asks, row, row.ended.signIn, row.ended.reason))) raised += 1;
        else if (row.ended === undefined) reminded += await this.#reminders(asks, row);
      } catch (error) {
        this.deps.warn('a login notice could not be written', {
          login: row.id,
          reason: error instanceof Error ? error.message : 'unknown',
        });
      }
    }

    // Close what no longer holds: an open item whose (login, sign-in) is not ended now. Level, not edge.
    const open = await asks.open({ source: SOURCE, state: 'open' });
    const byId = new Map(rows.map(row => [row.id, row] as const));
    for (const item of open) {
      if (signal?.aborted === true) break;
      const parsed = parseEndedEntry(item.entry);
      if (parsed === undefined || endedKeys.has(item.entry)) continue;
      const row = byId.get(parsed.loginId);
      // A login this pass did not read (gone, or past the cap) is left alone: absence is not a restore.
      if (row === undefined) continue;
      try {
        await this.#close(asks, item, row);
        closed += 1;
      } catch (error) {
        this.deps.warn('a login notice could not be closed', {
          login: parsed.loginId,
          reason: error instanceof Error ? error.message : 'unknown',
        });
      }
    }
    return { raised, closed, reminded };
  }

  /** Raise or restate the one item for this sign-in. A key the owner already closed is never raised again. */
  async #ended(
    asks: AsksApi,
    row: LoginNoticeRow,
    signIn: number,
    reason: NonNullable<LoginNoticeRow['ended']>['reason'],
  ): Promise<boolean> {
    const key = endedEntry(row.id, signIn);
    const found = await stateOf(asks, key);
    if (found === 'settled') return false;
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
    return found === 'none';
  }

  async #close(asks: AsksApi, item: AskSummary, row: LoginNoticeRow): Promise<void> {
    const ref: AskRef = { ferret: item.ferret ?? BOARD, id: item.id };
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
    await asks.close(ref, 'withdrawn');
    this.#lastWaiting.delete(item.entry);
  }

  /** The two reminders, each raised once: `notify` is idempotent by entry, and a dismissed one is looked for first so it never returns. */
  async #reminders(asks: AsksApi, row: LoginNoticeRow): Promise<number> {
    const now = this.deps.nowMs();
    let sent = 0;
    if (row.tokenIssuedAt !== undefined) {
      const issued = Date.parse(row.tokenIssuedAt);
      const end = issued + TOKEN_LIFE_MS;
      if (Number.isFinite(issued) && now >= end - TOKEN_REMIND_BEFORE_MS)
        sent += await this.#remind(asks, tokenReminderEntry(row.id, issued), tokenReminder(row, end));
    } else if (row.signedInAt !== undefined) {
      const signedIn = Date.parse(row.signedInAt);
      const end = signedIn + SUBSCRIPTION_LIFE_MS;
      if (Number.isFinite(signedIn) && now >= end - SUBSCRIPTION_REMIND_BEFORE_MS)
        sent += await this.#remind(
          asks,
          subscriptionReminderEntry(row.id, row.signInCounter ?? 0),
          subscriptionReminder(row, end),
        );
    }
    return sent;
  }

  async #remind(
    asks: AsksApi,
    key: string,
    words: { readonly subject: string; readonly why: string },
  ): Promise<number> {
    if ((await stateOf(asks, key)) !== 'none') return 0;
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
    return 1;
  }
}
