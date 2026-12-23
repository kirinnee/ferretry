/**
 * WHAT "PAUSED BY YOUR LIMIT" SAYS, as pure functions of `GET /v1/usage/budgets` (`contract/wire.ts`): one line per login that its
 * own budget holds. The daemon decided the hold; this only puts it in words. A login nobody has measured yet (no pause) is not here.
 */
import type { BudgetsView } from '../../contract/index.ts';

export interface PausedLine {
  readonly login: string;
  readonly period: 'daily' | 'weekly';
  /** What the owner set and the pause reached, in dollars. */
  readonly limitUsd: number;
  readonly resetsAtMs: number;
}

/** The logins held by their budget, in the order the daemon lists them. */
export function pausedLines(view: BudgetsView): readonly PausedLine[] {
  return view.budgets.flatMap(standing =>
    standing.pause === undefined
      ? []
      : [
          {
            login: standing.login,
            period: standing.pause.pause.period,
            limitUsd: standing.pause.pause.limitUsd,
            resetsAtMs: standing.pause.pause.resetsAtMs,
          },
        ],
  );
}

/** "$20", "$12.50": a whole amount drops its cents. */
const dollars = (usd: number): string => (Number.isInteger(usd) ? `$${String(usd)}` : `$${usd.toFixed(2)}`);

const DAY_MS = 86_400_000;

/**
 * When it starts again, in the viewer's own zone: "12:00 AM" within a day, "Mon 12:00 AM" after that.
 * `zone` is the viewer's (left out, the browser's own).
 */
export function startsAgain(resetsAtMs: number, nowMs: number, zone?: string): string {
  const options = zone === undefined ? {} : { timeZone: zone };
  const time = new Intl.DateTimeFormat('en-US', { ...options, hour: 'numeric', minute: '2-digit' }).format(resetsAtMs);
  if (resetsAtMs - nowMs < DAY_MS) return time;
  return `${new Intl.DateTimeFormat('en-US', { ...options, weekday: 'short' }).format(resetsAtMs)} ${time}`;
}

/** "You set $20 a day and it is spent. It starts again at 12:00 AM." */
export const pausedWhy = (line: PausedLine, nowMs: number, zone?: string): string =>
  `You set ${dollars(line.limitUsd)} a ${line.period === 'daily' ? 'day' : 'week'} and it is spent. It starts again at ${startsAgain(line.resetsAtMs, nowMs, zone)}.`;
