import { z } from 'zod';

/**
 * WHAT `fy status` SHOWS OF A SESSION'S SPEND, read from Usage's `GET /v1/usage/cost?under=<ferret>` and nowhere else.
 *
 * Usage OWNS that wire (`packages/plugins/usage/contract/cost.ts`); Ferrets must not depend on a plugin's contract, so this
 * reads only the few fields it prints and ignores the rest. A daemon without Usage, or one that cannot answer, gives
 * `undefined` and the status shows no spend line: a detail line is never a failure, and a number is never made up.
 */
const FigureSchema = z.object({ usdMicros: z.number(), unpricedCalls: z.number() });
const WindowsSchema = z.object({ '1h': FigureSchema, '24h': FigureSchema, '7d': FigureSchema });
export const SpendReadSchema = z.object({
  windows: WindowsSchema,
  sessions: z.array(
    z.object({
      id: z.string(),
      status: z.string(),
      note: z.string().optional(),
      windows: WindowsSchema,
      total: FigureSchema.nullable(),
    }),
  ),
});
export type SpendRead = z.infer<typeof SpendReadSchema>;
type Figure = z.infer<typeof FigureSchema>;

/** Said beside every spend figure: an estimate at list prices, never a bill. */
export const SPEND_ESTIMATE = 'API-equivalent estimate at list prices, not a bill';
export const SPEND_FLOOR = '* some calls had no price, so that figure is a floor';

const dollars = (micros: number): string =>
  `$${(micros / 1_000_000).toFixed(micros >= 10_000_000 ? 2 : micros >= 100_000 ? 3 : 4)}`;

/** `~$0.123`; the `~` marks an estimate, a trailing `*` says some calls had no price. */
export const spendCell = (figure: Figure): string =>
  `~${dollars(figure.usdMicros)}${figure.unpricedCalls > 0 ? '*' : ''}`;

const hasFloor = (figures: readonly Figure[]): boolean => figures.some(figure => figure.unpricedCalls > 0);

const windowsText = (windows: SpendRead['windows']): string =>
  (['1h', '24h', '7d'] as const).map(key => `${key} ${spendCell(windows[key])}`).join(' · ');

/** The detail lines `fy status <id>` adds: the session's rolling spend and, when it leads helpers, the pack's. */
export function statusSpendLines(read: SpendRead, id: string): string[] {
  const own = read.sessions.find(session => session.id === id);
  if (own === undefined) return [];
  if (own.status !== 'read' && own.status !== 'partial')
    return [`spend: not counted yet${own.note === undefined ? '' : ` (${own.note})`}`];
  const lines = [
    `spend (${SPEND_ESTIMATE}): ${windowsText(own.windows)}${own.total === null ? '' : ` · run so far ${spendCell(own.total)}`}`,
  ];
  const helpers = read.sessions.length - 1;
  if (helpers > 0) lines.push(`pack spend (it and ${String(helpers)} below it): ${windowsText(read.windows)}`);
  if (hasFloor([...Object.values(own.windows), ...Object.values(read.windows)])) lines.push(SPEND_FLOOR);
  return lines;
}

/** One cell for the subtree table: the last hour and the last day, or why there is no number. */
export function subtreeSpendCell(read: SpendRead, id: string): string {
  const own = read.sessions.find(session => session.id === id);
  if (own === undefined) return '-';
  if (own.status !== 'read' && own.status !== 'partial') return 'not read yet';
  return `${spendCell(own.windows['1h'])} / ${spendCell(own.windows['24h'])}`;
}

/** The line under the table that says what SPEND is (an estimate), and that `*` is a floor when one shows. */
export const subtreeSpendNote = (read: SpendRead): string => {
  const floor = hasFloor(read.sessions.flatMap(session => [session.windows['1h'], session.windows['24h']]));
  return `SPEND is the last hour / day, an ${SPEND_ESTIMATE}${floor ? `; ${SPEND_FLOOR}` : ''}; fy usage spend --under <id> has the week.`;
};
