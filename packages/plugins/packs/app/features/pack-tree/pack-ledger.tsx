/**
 * THE LEDGER: one dense table of what each ferret in the pack spent, measured from its own turns, with a totals row.
 * A price Usage has not set yet is a dash with its reason in the table's footnote, and the totals say how many it left out.
 * Narrow, it keeps four columns (ferret, in, cache, cost) so it never scrolls sideways.
 */
import type { PackRow, PackSelfRow } from '../../../contract/index.ts';
import { cachePercent, formatCost, formatTokens, heldBack, type PackTotals } from '../../lib/pack-model.ts';
import { Button } from '../../ui.ts';
import { Cost, ModelName, PrChip, StateDot, StateWord } from './pack-parts.tsx';
import { usePaged } from './use-paged.ts';

type Member = PackRow | PackSelfRow;

const WHY_LIMIT = 3;

/** The distinct reasons a price or a reading is missing, so a dash is never unexplained. */
export function missingReasons(members: readonly Member[]): readonly string[] {
  const reasons = new Set<string>();
  for (const member of members) {
    if (member.spend?.costUsd !== undefined) continue;
    reasons.add(member.spend?.costWhy ?? member.spendWhy ?? 'No cost was read for this ferret.');
  }
  return [...reasons].slice(0, WHY_LIMIT);
}

const percent = (value: number | undefined): string => (value === undefined ? '—' : `${value}%`);

export function PackLedger({
  members,
  depths,
  totals,
  compact,
  hiddenEnded,
  onOpen,
}: {
  readonly members: readonly Member[];
  readonly depths: ReadonlyMap<string, number>;
  readonly totals: PackTotals;
  readonly compact: boolean;
  /** Ended ferrets the page is hiding, so the totals row can say they are not in it. */
  readonly hiddenEnded: number;
  readonly onOpen: (id: string) => void;
}) {
  const { shown, more } = usePaged(members.length, `${members.length}:${members[0]?.id ?? ''}`);
  const rows = members.slice(0, shown);
  const note = heldBack(rows.length, members.length, 'ferrets');
  const reasons = missingReasons(members);
  const cacheShare =
    totals.inputTokens > 0 ? Math.round((totals.cachedInputTokens / totals.inputTokens) * 100) : undefined;
  return (
    <div className="fy-pk-ledger" data-pack-ledger="" data-compact={compact ? '' : undefined}>
      <table>
        <thead>
          <tr>
            <th scope="col">Ferret</th>
            {compact ? null : <th scope="col">State</th>}
            {compact ? null : <th scope="col">Model</th>}
            {compact ? null : <th scope="col">PR</th>}
            {compact ? null : (
              <th className="r" scope="col">
                Turns
              </th>
            )}
            <th className="r" scope="col">
              In
            </th>
            {compact ? null : (
              <th className="r" scope="col">
                Out
              </th>
            )}
            <th className="r" scope="col">
              Cache
            </th>
            {compact ? null : (
              <th
                className="r"
                scope="col"
                title="How full its context window is: now for a ferret at work, at the end for a finished one"
              >
                Ctx
              </th>
            )}
            <th className="r" scope="col">
              Cost
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map(member => {
            const depth = depths.get(member.id) ?? 0;
            return (
              <tr data-pack-row={member.id} key={member.id}>
                <td>
                  <span className="fy-pk-indent" style={{ paddingLeft: Math.min(depth, 4) * 12 }}>
                    {depth > 0 ? (
                      <span aria-hidden="true" className="fy-pk-elbow">
                        └
                      </span>
                    ) : null}
                    {compact ? (
                      <b className="fy-pk-name" title={member.name}>
                        {member.name}
                      </b>
                    ) : (
                      <button
                        className="fy-pk-link"
                        onClick={() => onOpen(member.id)}
                        title={member.name}
                        type="button"
                      >
                        {member.name}
                      </button>
                    )}
                  </span>
                </td>
                {compact ? null : (
                  <td>
                    <StateDot member={member} /> <StateWord member={member} />
                  </td>
                )}
                {compact ? null : (
                  <td>
                    <ModelName model={member.model} />
                  </td>
                )}
                {compact ? null : (
                  <td>
                    <PrChip member={member} none />
                  </td>
                )}
                {compact ? null : <td className="r">{member.spend === undefined ? '—' : member.spend.turns}</td>}
                <td className="r">{member.spend === undefined ? '—' : formatTokens(member.spend.inputTokens)}</td>
                {compact ? null : (
                  <td className="r">{member.spend === undefined ? '—' : formatTokens(member.spend.outputTokens)}</td>
                )}
                <td className="r">{percent(cachePercent(member))}</td>
                {compact ? null : (
                  <td className="r" data-warn={(member.context?.percent ?? 0) >= 80 ? '' : undefined}>
                    {member.context === undefined ? (
                      <span className="fy-pk-na" title={member.contextWhy}>
                        —
                      </span>
                    ) : (
                      `${Math.round(member.context.percent)}%`
                    )}
                  </td>
                )}
                <td className="r">
                  <Cost member={member} />
                </td>
              </tr>
            );
          })}
        </tbody>
        <tfoot>
          <tr data-pack-total="">
            <th scope="row">Pack</th>
            {compact ? null : (
              <td className="mut" colSpan={3}>
                {totals.members} ferrets{hiddenEnded > 0 ? `, ${hiddenEnded} ended not counted` : ''}
              </td>
            )}
            {compact ? null : <td className="r">{totals.turns}</td>}
            <td className="r">{formatTokens(totals.inputTokens)}</td>
            {compact ? null : <td className="r">{formatTokens(totals.outputTokens)}</td>}
            <td className="r">{percent(cacheShare)}</td>
            {compact ? null : <td />}
            <td className="r">{formatCost(totals.costUsd)}</td>
          </tr>
        </tfoot>
      </table>
      {totals.unpriced > 0 || totals.unmeasured > 0 ? (
        <p className="fy-pk-note" data-pack-ledger-note="">
          {totals.unpriced > 0
            ? `${formatCost(totals.costUsd)} is a floor: ${totals.unpriced} of ${totals.members} ferrets have no price yet. `
            : ''}
          {totals.unmeasured > 0 ? `${totals.unmeasured} have no token reading. ` : ''}
          {reasons.map(reason => `— ${reason}`).join(' ')}
        </p>
      ) : null}
      {note === undefined ? null : (
        <p className="fy-pk-note" data-pack-held="ledger">
          {note}.{' '}
          <Button onClick={more} size="sm" variant="quiet">
            Show more
          </Button>
        </p>
      )}
    </div>
  );
}
