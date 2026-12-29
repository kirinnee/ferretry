/** How the section spells a length of time, tokens and money, and what it calls each part. Pure and total. */
import type { Spend, Wish, WishPart } from '../../contract/index.ts';

/** `40 s`, `8 min`, `1 h 37 min`, `1 day 4 h`. Something is never "0 s". */
export function lengthText(ms: number): string {
  const seconds = Math.round(ms / 1_000);
  if (seconds < 1) return ms > 0 ? 'under 1 s' : '0 s';
  if (seconds < 60) return `${String(seconds)} s`;
  const minutes = Math.round(ms / 60_000);
  if (minutes < 60) return `${String(minutes)} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return minutes % 60 === 0 ? `${String(hours)} h` : `${String(hours)} h ${String(minutes % 60)} min`;
  const whole = Math.round(minutes / 60);
  const days = Math.floor(whole / 24);
  return `${String(days)} ${days === 1 ? 'day' : 'days'}${whole % 24 === 0 ? '' : ` ${String(whole % 24)} h`}`;
}

/** `912`, `9.1k`, `168k`, `1.75M`. */
export function tokensText(tokens: number): string {
  if (tokens < 1_000) return String(tokens);
  if (tokens < 99_950) return `${(tokens / 1_000).toFixed(1)}k`;
  if (tokens < 999_500) return `${String(Math.round(tokens / 1_000))}k`;
  return `${(tokens / 1_000_000).toFixed(tokens < 9_995_000 ? 2 : 1)}M`;
}

/** `$12.40`, `at least $12.40`, `not known`. */
export function moneyText(spend: Pick<Spend, 'usdMicros' | 'why'> | null): string {
  if (spend === null || spend.usdMicros === null) return 'not known';
  const { usdMicros, why } = spend;
  const amount =
    usdMicros > 0 && usdMicros < 10_000
      ? 'under $0.01'
      : `$${(usdMicros / 1_000_000).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  return why === undefined ? amount : `at least ${amount}`;
}

/** The same where nothing beside it says that it is money: `cost not known`. */
export const costText = (spend: Pick<Spend, 'usdMicros' | 'why'> | null): string => {
  const money = moneyText(spend);
  return money === 'not known' ? 'cost not known' : money;
};

/** The line of the closed section: the length and the cost. */
export const closedLine = (wish: Pick<Wish, 'wallMs' | 'spend'>): string =>
  `${lengthText(wish.wallMs)}, ${costText(wish.spend)}`;

export const timesText = (count: number): string =>
  count === 1 ? 'once' : count === 2 ? 'twice' : `${String(count)} times`;

/** A share of the whole as a person reads it: never "0%" for something, never "100%" for less than all. */
export function shareText(ms: number, whole: number): string {
  if (whole <= 0 || ms <= 0) return '';
  const percent = (ms / whole) * 100;
  if (percent < 1) return 'under 1%';
  return ms < whole && percent > 99 ? 'over 99%' : `${String(Math.round(percent))}%`;
}

export interface PartLook {
  readonly word: string;
  readonly tone: string;
  /** Work is a full colour, a wait is striped, and nobody at it is empty: the look says which without the colour. */
  readonly look: 'work' | 'wait' | 'empty';
}
const work = (word: string, tone: number): PartLook => ({ word, tone: `var(--viz-${String(tone)})`, look: 'work' });
const wait = (word: string, tone: number): PartLook => ({ word, tone: `var(--viz-${String(tone)})`, look: 'wait' });

export const PART_LOOKS: Readonly<Record<WishPart, PartLook>> = {
  building: work('Building', 1),
  reviewing: work('Reviewing', 2),
  planning: work('Writing the plan', 5),
  'finding-out': work('Finding out', 6),
  finishing: work('After it was built', 7),
  'other-work': work('Other work', 4),
  tests: work('Tests and builds', 3),
  commands: work('Other commands', 4),
  'not-placed': { word: 'Several tasks at once', tone: 'var(--muted)', look: 'work' },
  'waiting-you': wait('Waited for you', 2),
  'waiting-room': wait('Waited for room on the machine', 8),
  'waiting-ferret': wait('Waited for another ferret', 5),
  'waiting-ci': wait('Waited for the pull request checks', 3),
  'waiting-timer': wait('Waited for a timer', 7),
  'not-known': { word: 'Not known', tone: 'var(--muted)', look: 'wait' },
  nobody: { word: 'No ferret was at it', tone: 'var(--muted)', look: 'empty' },
};

const ENDS: Readonly<Record<Wish['end']['kind'], string>> = {
  yes: 'to your yes',
  done: 'until it was done',
  dropped: 'until it was dropped',
  built: 'so far. It is built and has no yes from you yet',
  open: 'so far. It is still at work',
};

/** The line under the length: from when to when. `moment` spells an instant on the reader's own clock. */
export function spanLine(wish: Pick<Wish, 'start' | 'end'>, moment: (at: string) => string): string {
  const from = `${wish.start.from === 'words' ? 'From your words' : 'From when the task was made'}, ${moment(wish.start.at)}`;
  const end = ENDS[wish.end.kind];
  return wish.end.kind === 'open' || wish.end.kind === 'built'
    ? `${from}, ${end}.`
    : `${from}, ${end}, ${moment(wish.end.at)}.`;
}

/** Whether it came back, in one sentence; nothing to say while it was never built. */
export function backLine(wish: Pick<Wish, 'cameBack' | 'planReplaced' | 'end'>): string {
  const plan = wish.planReplaced === 0 ? '' : ` Its plan was replaced ${timesText(wish.planReplaced)}.`;
  if (wish.cameBack > 0) return `It came back ${timesText(wish.cameBack)} after it was built.${plan}`;
  return wish.end.kind === 'open' ? plan.trim() : `It never came back.${plan}`;
}
