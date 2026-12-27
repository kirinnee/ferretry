import { z } from 'zod';

/**
 * WHAT `fy status` SHOWS OF A SESSION'S SPEND, read from Usage's `GET /v1/usage/cost?under=<ferret>` and nowhere else.
 *
 * Usage OWNS that wire (`packages/plugins/usage/contract/cost.ts`); Ferrets must not depend on a plugin's contract, so this
 * reads only the few fields it prints and ignores the rest. A daemon without Usage, or one that cannot answer, gives
 * `undefined` and the status shows no spend line: a detail line is never a failure, and a number is never made up. A figure
 * that is not there is SAID, never printed as $0 (the same words as `fy usage spend` and the Info card).
 */
const FigureSchema = z.object({ usdMicros: z.number(), calls: z.number(), unpricedCalls: z.number() });
const WindowsSchema = z.object({ '1h': FigureSchema, '24h': FigureSchema, '7d': FigureSchema });
const FloorSchema = z.array(z.enum(['1h', '24h', '7d'])).optional();
const CoverageSchema = z.object({
  sessions: z.number(),
  read: z.number(),
  partial: z.number(),
  pending: z.number(),
  unreadable: z.number(),
  notAsked: z.number(),
  why: z.string().optional(),
});
export const SpendReadSchema = z.object({
  windows: WindowsSchema,
  floor: FloorSchema,
  coverage: CoverageSchema,
  sessions: z.array(
    z.object({
      id: z.string(),
      status: z.string(),
      note: z.string().optional(),
      windows: WindowsSchema,
      floor: FloorSchema,
      total: FigureSchema.nullable(),
    }),
  ),
});
export type SpendRead = z.infer<typeof SpendReadSchema>;
type Figure = z.infer<typeof FigureSchema>;
type Coverage = z.infer<typeof CoverageSchema>;

/** Said beside every spend figure: an estimate at list prices, never a bill. */
const SPEND_ESTIMATE = 'API-equivalent estimate at list prices, not a bill';
const SPEND_FLOOR =
  '* a floor: some calls had no price, some sessions are not counted yet or only partly read, or a long session lost its oldest detail';
const SPEND_NOT_COUNTED = 'not counted yet: the read has not reached a call, so there is no figure (not $0)';
const SPEND_UNPRICED = 'no list price (n): n calls ran and none had a price, so there is no figure (not $0)';

const dollars = (micros: number): string =>
  `$${(micros / 1_000_000).toFixed(micros >= 10_000_000 ? 2 : micros >= 100_000 ? 3 : 4)}`;

const kindOf = (figure: Figure): 'none' | 'priced' | 'floor' | 'unpriced' =>
  figure.calls === 0
    ? 'none'
    : figure.unpricedCalls >= figure.calls
      ? 'unpriced'
      : figure.unpricedCalls > 0
        ? 'floor'
        : 'priced';

const missing = (coverage: Coverage): number => coverage.pending + coverage.unreadable + coverage.notAsked;
const nothingRead = (coverage: Coverage): boolean => coverage.sessions > 0 && coverage.read === 0;
const partlyRead = (coverage: Coverage): boolean => coverage.partial > 0;

/**
 * `~$0.123`: the `~` marks an estimate, a trailing `*` a floor (some calls had no price, or — for a total, given `coverage` —
 * some session is not counted yet), `unpriced (n)` calls with no price at all, `not read yet` a total when nothing was read,
 * and `not counted yet` a partly read session (`partial`) or total whose read has reached no call; what a partly read one counted
 * so far is a floor. The same rule as Usage's `costWords`, which Ferrets may not import.
 */
export function spendCell(figure: Figure, coverage?: Coverage, detail = false, partial = false): string {
  if (coverage !== undefined && nothingRead(coverage))
    return coverage.unreadable === coverage.sessions ? 'not readable' : 'not read yet';
  const kind = kindOf(figure);
  const partly = partial || (coverage !== undefined && partlyRead(coverage));
  if (kind === 'none' && partly) return 'not counted yet';
  if (kind === 'unpriced')
    return detail ? `no list price for these ${String(figure.calls)} calls` : `no list price (${String(figure.calls)})`;
  const floor = kind === 'floor' || partly || (coverage !== undefined && missing(coverage) > 0);
  const priced =
    detail && kind === 'floor'
      ? ` (${String(figure.calls - figure.unpricedCalls)} of ${String(figure.calls)} calls priced)`
      : '';
  return `~${dollars(figure.usdMicros)}${floor ? '*' : ''}${priced}`;
}

/** `floor` names the windows that lost calls to a session's cell cap: each is a floor, marked like a partial read. */
const windowsText = (
  windows: SpendRead['windows'],
  coverage?: Coverage,
  partial = false,
  floor: readonly string[] = [],
): string =>
  (['1h', '24h', '7d'] as const)
    .map(key => `${key} ${spendCell(windows[key], coverage, false, partial || floor.includes(key))}`)
    .join(' · ');

/** Which footnotes the figures shown need; `partial` is a partly read session among them, `coverage` a total's. */
const footnotes = (
  figures: readonly Figure[],
  coverage: Coverage | undefined,
  partial = false,
  floored = false,
): string[] => {
  const kinds = new Set(figures.map(kindOf));
  const partly = partial || floored || (coverage !== undefined && partlyRead(coverage));
  const floor =
    kinds.has('floor') || partly || (coverage !== undefined && !nothingRead(coverage) && missing(coverage) > 0);
  return [
    ...(floor ? [SPEND_FLOOR] : []),
    ...(kinds.has('unpriced') ? [SPEND_UNPRICED] : []),
    ...(partly && kinds.has('none') ? [SPEND_NOT_COUNTED] : []),
  ];
};

/** The detail lines `fy status <id>` adds: the session's rolling spend and, when it leads helpers, the pack's. */
export function statusSpendLines(read: SpendRead, id: string): string[] {
  const own = read.sessions.find(session => session.id === id);
  if (own === undefined) return [];
  if (own.status !== 'read' && own.status !== 'partial')
    return [`spend: not counted yet${own.note === undefined ? '' : ` (${own.note})`}`];
  const partial = own.status === 'partial';
  const lines = [
    `spend (${SPEND_ESTIMATE}): ${windowsText(own.windows, undefined, partial, own.floor)}${own.total === null ? '' : ` · run so far ${spendCell(own.total, undefined, false, partial)}`}`,
    ...(partial ? [`spend is only partly counted: ${own.note ?? 'its transcript is still being read'}`] : []),
  ];
  const helpers = read.sessions.length - 1;
  if (helpers > 0)
    lines.push(
      `pack spend (it and ${String(helpers)} below it): ${windowsText(read.windows, read.coverage, false, read.floor)}`,
    );
  const floored = (own.floor?.length ?? 0) > 0 || (helpers > 0 && (read.floor?.length ?? 0) > 0);
  if (
    read.coverage.why !== undefined &&
    (helpers > 0 || missing(read.coverage) > 0 || partlyRead(read.coverage) || floored)
  )
    lines.push(read.coverage.why);
  lines.push(
    ...footnotes(
      [
        ...Object.values(own.windows),
        ...(own.total === null ? [] : [own.total]),
        ...(helpers > 0 ? Object.values(read.windows) : []),
      ],
      helpers > 0 ? read.coverage : undefined,
      partial,
      floored,
    ),
  );
  return lines;
}

/** One cell for the subtree table: the last hour and the last day, or why there is no number. */
export function subtreeSpendCell(read: SpendRead, id: string): string {
  const own = read.sessions.find(session => session.id === id);
  if (own === undefined) return '-';
  if (own.status !== 'read' && own.status !== 'partial') return 'not read yet';
  const partial = own.status === 'partial';
  const lost = own.floor ?? [];
  return `${spendCell(own.windows['1h'], undefined, false, partial || lost.includes('1h'))} / ${spendCell(own.windows['24h'], undefined, false, partial || lost.includes('24h'))}`;
}

/** The line under the table that says what SPEND is (an estimate), and what `*` and `unpriced` mean when one shows. */
export const subtreeSpendNote = (read: SpendRead): string => {
  const shown = read.sessions
    .filter(session => session.status === 'read' || session.status === 'partial')
    .flatMap(session => [session.windows['1h'], session.windows['24h']]);
  const notes = footnotes(
    shown,
    undefined,
    read.sessions.some(session => session.status === 'partial'),
    read.sessions.some(session => (session.floor ?? []).some(key => key !== '7d')),
  );
  return `SPEND is the last hour / day, an ${SPEND_ESTIMATE}${notes.map(note => `; ${note}`).join('')}; fy usage spend --under <id> has the week.`;
};
