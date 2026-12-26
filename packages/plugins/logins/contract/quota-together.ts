/**
 * WHAT IS LEFT, ALL LOGINS TOGETHER: one number per KIND of login, when its next refresh is and how many points that gives back.
 * A pure function of `GET /v1/logins` (the first page's "What is left" and the top of Insights draw the same answer); it reads
 * nothing, stores nothing and asks nobody.
 *
 * The rules (owner, Dec 25: "the unified quota of all my accounts, in %, and when the next refresh is, and how many %"):
 *   - A kind is Claude, ChatGPT (Codex), GLM, MiniMax, or another provider that measures a week under its preset's label. Kinds are
 *     never mixed into one number. A login that is money stays money and is in no kind.
 *   - The number of a kind is the mean of the WEEK's percent left over the logins that COUNT: signed in, switched on, the week
 *     measured and its reset still ahead. A login paused by its own money limit counts, and says so.
 *   - What does not count is NAMED with its reason, never read as 0.
 *   - The points of a refresh are the rounded number after it minus the rounded number before, taken along the list in time order,
 *     so they add up to what the page shows. Two logins that refill within the same minute are one line.
 *   - Every login counts the same, unless EVERY counted login of a kind reports a week `limit` in one `unit`: then the number is
 *     weighed by it. A plan's name is never turned into a size.
 *   - One sign-in counts once: every `store: host` login of one tool is the same sign-in (docs/provider-quotas.md). The same email
 *     is NOT proof of the same quota (two organisations), so nothing merges by email.
 *
 * The clock and the zone are parameters, so a row of a test pins the words.
 */
import { chipNames } from './login-names.ts';
import type { LoginView } from './wire.ts';

/** The line said once under the numbers when no kind is weighed. */
export const QUOTA_TOGETHER_NOTE = 'Every login counts the same. Plan sizes are not known.';

const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;

export type LeftOutReason = 'signed-out' | 'switched-off' | 'not-measured' | 'refilled-not-read';

/** A login of a kind that does not count, and why, in words a person reads after its name. */
export interface LeftOut {
  readonly id: string;
  readonly name: string;
  readonly reason: LeftOutReason;
  readonly words: string;
}

/** A login that counts. */
export interface Counted {
  readonly id: string;
  readonly name: string;
  /** Whole percent of the week left. */
  readonly left: number;
  /** Its own money limit holds it; it counts anyway. */
  readonly paused?: true;
  /** "5 h: 8% left, refills in 1 h 40 min": only where the five hours are tighter than the week. */
  readonly fiveHour?: string;
}

/** One coming refresh: the logins that refill within one minute and the points the number gains. */
export interface Refresh {
  readonly at: number;
  /** "Sunday 10:00 AM", with the date past six days. */
  readonly when: string;
  readonly names: readonly string[];
  readonly points: number;
  /** "Sunday 10:00 AM · Claude · work · +17". */
  readonly words: string;
}

export interface KindTogether {
  readonly id: string;
  /** "Claude", "ChatGPT (Codex)", "GLM", "MiniMax", or a preset's label. */
  readonly label: string;
  /** The big number, whole percent left; absent when no login of the kind counts. */
  readonly percent?: number;
  readonly counted: number;
  /** How many sign-ins of this kind there are; the number stands on `counted` of them. */
  readonly of: number;
  /** Every counted login reported a week limit in one unit, so the number is weighed by plan size. */
  readonly weighed: boolean;
  readonly members: readonly Counted[];
  readonly leftOut: readonly LeftOut[];
  /** The first refresh that gives points back. */
  readonly next?: Refresh;
  /** Every coming refresh in order of time, 0 points included. */
  readonly refreshes: readonly Refresh[];
}

export interface QuotaTogether {
  readonly kinds: readonly KindTogether[];
  /** The one short line under the numbers. */
  readonly note: string;
}

const KIND_ORDER = ['claude', 'chatgpt', 'glm', 'minimax'] as const;
const FIXED_LABELS: Readonly<Record<(typeof KIND_ORDER)[number], string>> = {
  claude: 'Claude',
  chatgpt: 'ChatGPT (Codex)',
  glm: 'GLM',
  minimax: 'MiniMax',
};

interface WeekFacts {
  /** Whole percent left; absent when nobody measured the week. */
  readonly left?: number;
  readonly resetsAt?: number;
  readonly limit?: number;
  readonly unit?: string;
  readonly fiveLeft?: number;
  readonly fiveResetsAt?: number;
}

const instantMs = (at: string | undefined): number | undefined => {
  if (at === undefined) return undefined;
  const ms = Date.parse(at);
  return Number.isNaN(ms) ? undefined : ms;
};
const leftOf = (used: number): number => Math.max(0, Math.min(100, Math.round(100 - Math.round(used))));

function weekFacts(login: LoginView): WeekFacts {
  const { fiveHour, weekly, provider } = login.usage;
  const windows = provider?.windows ?? [];
  const providerWeek = windows.find(window => window.label === 'week');
  const providerFive = windows.find(window => window.label === '5h');
  const weekUsed = weekly.usedPercent ?? providerWeek?.usedPercent;
  const fiveUsed = fiveHour.usedPercent ?? providerFive?.usedPercent;
  const resetsAt = instantMs(weekly.resetsAt ?? providerWeek?.resetsAt);
  const fiveResetsAt = instantMs(fiveHour.resetsAt ?? providerFive?.resetsAt);
  const sized = providerWeek?.limit !== undefined && providerWeek.limit > 0 && providerWeek.unit !== undefined;
  return {
    ...(weekUsed === undefined ? {} : { left: leftOf(weekUsed) }),
    ...(resetsAt === undefined ? {} : { resetsAt }),
    ...(sized && providerWeek !== undefined ? { limit: providerWeek.limit, unit: providerWeek.unit } : {}),
    ...(fiveUsed === undefined ? {} : { fiveLeft: leftOf(fiveUsed) }),
    ...(fiveResetsAt === undefined ? {} : { fiveResetsAt }),
  };
}

/** Which kind a login belongs to; `own` kinds (another provider) exist only where a week was measured. */
function kindOfLogin(login: LoginView, measured: boolean): { readonly id: string; readonly label: string } | undefined {
  const source = login.environment?.quotaSource;
  if (source === 'zai-coding-plan') return { id: 'glm', label: FIXED_LABELS.glm };
  if (source === 'minimax-token-plan') return { id: 'minimax', label: FIXED_LABELS.minimax };
  if (login.provider === 'anthropic') return { id: 'claude', label: FIXED_LABELS.claude };
  if (login.provider === 'openai') return { id: 'chatgpt', label: FIXED_LABELS.chatgpt };
  if (login.store !== 'environment') {
    if (login.harness === 'claude-code') return { id: 'claude', label: FIXED_LABELS.claude };
    if (login.harness === 'codex') return { id: 'chatgpt', label: FIXED_LABELS.chatgpt };
  }
  if (!measured) return undefined;
  if (login.store === 'environment') {
    const preset = login.environment?.preset;
    return { id: `other:${preset?.id ?? source ?? login.id}`, label: preset?.label ?? 'API key' };
  }
  return { id: `other:${login.harness}`, label: login.harness };
}

/** The zone-aware words of an instant: "Sunday 10:00 AM", and the date after it when it is more than six days ahead. */
export function quotaWhen(at: number, now: number, zone?: string): string {
  const options = zone === undefined ? {} : { timeZone: zone };
  const part = (format: Intl.DateTimeFormatOptions): string =>
    new Intl.DateTimeFormat('en-US', { ...options, ...format }).format(at).replace(/\u202f/gu, ' ');
  const day = part({ weekday: 'long' });
  const date = at - now > 6 * DAY_MS ? ` ${part({ month: 'short', day: 'numeric' })}` : '';
  return `${day}${date} ${part({ hour: 'numeric', minute: '2-digit' })}`;
}

const refillsIn = (at: number, now: number): string => {
  const minutes = Math.max(1, Math.round((at - now) / MINUTE_MS));
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (hours === 0) return `refills in ${String(minutes)} min`;
  return `refills in ${String(hours)} h${rest === 0 ? '' : ` ${String(rest)} min`}`;
};

interface Entry {
  readonly login: LoginView;
  readonly name: string;
  readonly facts: WeekFacts;
}

type Verdict =
  | { readonly counts: true }
  | { readonly counts: false; readonly reason: LeftOutReason; readonly words: string };

function verdictOf(entry: Entry, now: number, zone: string | undefined): Verdict {
  const { login, facts } = entry;
  if (login.status.word === 'needs_sign_in') return { counts: false, reason: 'signed-out', words: 'signed out' };
  if (login.disabled !== undefined) return { counts: false, reason: 'switched-off', words: 'switched off' };
  if (facts.left === undefined) return { counts: false, reason: 'not-measured', words: 'week not measured' };
  if (facts.resetsAt !== undefined && facts.resetsAt <= now)
    return {
      counts: false,
      reason: 'refilled-not-read',
      words: `refilled ${quotaWhen(facts.resetsAt, facts.resetsAt, zone)}, not read since`,
    };
  return { counts: true };
}

interface Row {
  readonly entry: Entry;
  left: number;
}

/** The kind's number from its rows: weighed by plan size only when every row reports a limit in one unit. */
function meanOf(rows: readonly Row[], weighed: boolean): number {
  if (rows.length === 0) return 0;
  if (!weighed) return rows.reduce((sum, row) => sum + row.left, 0) / rows.length;
  const total = rows.reduce((sum, row) => sum + (row.entry.facts.limit ?? 0), 0);
  return rows.reduce((sum, row) => sum + row.left * (row.entry.facts.limit ?? 0), 0) / total;
}

function refreshesOf(
  rows: readonly Row[],
  weighed: boolean,
  now: number,
  names: ReadonlyMap<string, string>,
  zone?: string,
) {
  const withReset = rows
    .filter(row => row.entry.facts.resetsAt !== undefined)
    .map(row => ({ row, at: row.entry.facts.resetsAt ?? 0 }))
    .sort((a, b) => a.at - b.at);
  const groups: { minute: number; at: number; rows: Row[] }[] = [];
  for (const { row, at } of withReset) {
    const minute = Math.floor(at / MINUTE_MS);
    const last = groups[groups.length - 1];
    if (last !== undefined && last.minute === minute) last.rows.push(row);
    else groups.push({ minute, at, rows: [row] });
  }
  const current = rows.map(row => ({ ...row }));
  const byId = new Map(current.map(row => [row.entry.login.id, row]));
  let before = Math.round(meanOf(current, weighed));
  return groups.map((group): Refresh => {
    for (const row of group.rows) {
      const live = byId.get(row.entry.login.id);
      if (live !== undefined) live.left = 100;
    }
    const after = Math.round(meanOf(current, weighed));
    const points = after - before;
    before = after;
    const who = group.rows.map(row => names.get(row.entry.login.id) ?? row.entry.login.id);
    const when = quotaWhen(group.at, now, zone);
    return { at: group.at, when, names: who, points, words: `${when} · ${who.join(' + ')} · +${String(points)}` };
  });
}

/** The pure answer: one block per kind that has a login, from the list as `GET /v1/logins` sent it. */
export function quotaTogether(logins: readonly LoginView[], now: number, zone?: string): QuotaTogether {
  const chip = chipNames(logins);
  const names = new Map<string, string>();
  const byKind = new Map<string, { label: string; groups: Map<string, Entry[]> }>();
  logins.forEach((login, index) => {
    const name = chip[index] ?? login.id;
    names.set(login.id, name);
    const facts = weekFacts(login);
    const kind = kindOfLogin(login, facts.left !== undefined);
    if (kind === undefined) return;
    const block = byKind.get(kind.id) ?? { label: kind.label, groups: new Map<string, Entry[]>() };
    byKind.set(kind.id, block);
    // Every `store: host` login of one tool is the same sign-in: one group, counted once.
    const key = login.store === 'host' ? `host:${login.harness}` : login.id;
    const group = block.groups.get(key) ?? [];
    group.push({ login, name, facts });
    block.groups.set(key, group);
  });
  const kinds: KindTogether[] = [];
  for (const [id, block] of byKind) {
    const counted: Row[] = [];
    const members: Counted[] = [];
    const leftOut: LeftOut[] = [];
    for (const group of block.groups.values()) {
      // The first of a shared sign-in that counts speaks for it; none counting, the first one says why.
      const entry = group.find(candidate => verdictOf(candidate, now, zone).counts) ?? group[0];
      if (entry === undefined) continue;
      const verdict = verdictOf(entry, now, zone);
      if (!verdict.counts || entry.facts.left === undefined) {
        const why = verdict.counts ? ({ reason: 'not-measured', words: 'week not measured' } as const) : verdict;
        leftOut.push({ id: entry.login.id, name: entry.name, reason: why.reason, words: why.words });
        continue;
      }
      const { facts, login } = entry;
      const tighter = facts.fiveLeft !== undefined && facts.fiveLeft < facts.left;
      const five =
        tighter && facts.fiveLeft !== undefined
          ? `5 h: ${String(facts.fiveLeft)}% left${
              facts.fiveResetsAt !== undefined && facts.fiveResetsAt > now
                ? `, ${refillsIn(facts.fiveResetsAt, now)}`
                : ''
            }`
          : undefined;
      counted.push({ entry, left: facts.left });
      members.push({
        id: login.id,
        name: entry.name,
        left: facts.left,
        ...(login.budget !== undefined && login.budget.level !== 'ok' ? { paused: true as const } : {}),
        ...(five === undefined ? {} : { fiveHour: five }),
      });
    }
    // Keep the lists in the order the logins came.
    const order = new Map(logins.map((login, index) => [login.id, index]));
    const place = (loginId: string): number => order.get(loginId) ?? 0;
    members.sort((a, b) => place(a.id) - place(b.id));
    leftOut.sort((a, b) => place(a.id) - place(b.id));
    const units = new Set(counted.map(row => row.entry.facts.unit));
    const weighed =
      counted.length >= 2 && counted.every(row => row.entry.facts.limit !== undefined) && units.size === 1;
    const refreshes = refreshesOf(counted, weighed, now, names, zone);
    const next = refreshes.find(refresh => refresh.points > 0);
    kinds.push({
      id,
      label: block.label,
      ...(counted.length === 0 ? {} : { percent: Math.round(meanOf(counted, weighed)) }),
      counted: counted.length,
      of: block.groups.size,
      weighed,
      members,
      leftOut,
      ...(next === undefined ? {} : { next }),
      refreshes,
    });
  }
  const rank = (kind: KindTogether): number => {
    const at = (KIND_ORDER as readonly string[]).indexOf(kind.id);
    return at === -1 ? KIND_ORDER.length : at;
  };
  kinds.sort((a, b) => rank(a) - rank(b) || a.label.localeCompare(b.label));
  return { kinds, note: noteOf(kinds) };
}

function noteOf(kinds: readonly KindTogether[]): string {
  const weighed = kinds.filter(kind => kind.weighed);
  if (weighed.length === 0) return QUOTA_TOGETHER_NOTE;
  if (weighed.length === kinds.length) return 'Weighed by plan size.';
  return `Weighed by plan size: ${weighed.map(kind => kind.label).join(', ')}. Every other login counts the same.`;
}
