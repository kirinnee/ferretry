/**
 * WHAT IS LEFT ON THE MACHINE'S ANTIGRAVITY SIGN-IN, in the words of Claude's own: one bar per window, "5 h" and "Week" first, each
 * with "N% left" and when it refills. agy has two groups of models ("Gemini Models", "Claude and GPT models"), each on its own line
 * with its own two bars. A window this build does not know is shown by agy's own name for it, never dropped. Unknown is not zero:
 * nothing is drawn for a number nobody read.
 */
import { UsageBar } from '@ferretry/app/ui';
import type { ReactNode } from 'react';
import type { AntigravityUsage, AntigravityUsageWindow } from '../../contract/index.ts';

/** The windows agy names, as they are said everywhere else ("5 h", "Week"). */
const SAID: Readonly<Record<string, string>> = { '5h': '5 h', weekly: 'Week' };
/** The two known windows lead, in this order; any other keeps agy's order after them. */
const ORDER = ['5h', 'weekly'];

const wordsFor = (item: AntigravityUsageWindow): string => SAID[item.window] ?? item.name;

/** "refills in 40 min", "refills in 1 h 40 min", "refills in 3 d 4 h" — the same shape Claude's rows use. */
export function refillWords(resetAt: number | undefined, now: number): string | undefined {
  if (resetAt === undefined) return undefined;
  const minutes = Math.max(0, Math.round((resetAt - now) / 60_000));
  if (minutes < 1) return 'refills now';
  if (minutes < 60) return `refills in ${String(minutes)} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `refills in ${String(hours)} h${minutes % 60 === 0 ? '' : ` ${String(minutes % 60)} min`}`;
  const days = Math.floor(hours / 24);
  return `refills in ${String(days)} d${hours % 24 === 0 ? '' : ` ${String(hours % 24)} h`}`;
}

const ordered = (windows: readonly AntigravityUsageWindow[]): readonly AntigravityUsageWindow[] =>
  [...windows].sort((a, b) => {
    const left = ORDER.indexOf(a.window);
    const right = ORDER.indexOf(b.window);
    return (left === -1 ? ORDER.length : left) - (right === -1 ? ORDER.length : right);
  });

export function AntigravityUsageLines({
  usage,
  now,
}: {
  readonly usage: Extract<AntigravityUsage, { state: 'read' }>;
  readonly now: number;
}): ReactNode {
  return (
    <div className="flex min-w-0 flex-col gap-3" data-antigravity-left="">
      {usage.groups.map(group => (
        <div key={group.name} className="flex min-w-0 flex-col gap-1" data-antigravity-group={group.name}>
          <p className="m-0 text-cell font-semibold text-fg">{group.name}</p>
          {ordered(group.windows).map(item => (
            <UsageBar
              key={item.window}
              name={wordsFor(item)}
              left={item.left * 100}
              {...(refillWords(item.resetAt, now) === undefined
                ? {}
                : { resets: refillWords(item.resetAt, now) as string })}
            />
          ))}
        </div>
      ))}
    </div>
  );
}
