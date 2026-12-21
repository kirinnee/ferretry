/**
 * THE LEDGER: one dense table of what each ferret in the pack spent, measured from its own turns, with a totals row.
 * A price Usage has not set yet is a dash with its reason in the table's footnote, and the totals say how many it left out.
 * Narrow, it keeps four columns (ferret, in, cache, cost) so it never scrolls sideways.
 */
import type { PackRow, PackSelfRow } from '../../../contract/index.ts';
import {
  cachePercent,
  formatTokens,
  formatTotalCost,
  heldBack,
  type PackTotals,
  hiddenNote,
  tokenFloor,
  totalIsFloor,
  totalWhy,
} from '../../lib/pack-model.ts';
import { Button } from '../../ui.ts';
import { Cost, ModelName, PrChip, StateDot, StateWord } from './pack-parts.tsx';
import { usePaged } from './use-paged.ts';

type Member = PackRow | PackSelfRow;

const WHY_LIMIT = 5;

/**
 * The distinct sentences that explain a price that is missing or only a floor, so a dash or a `≥` is never unexplained. A
 * ferret that is merely still at work has nothing to explain: its `~` says it.
 */
export function missingReasons(members: readonly Member[]): readonly string[] {
  const named = new Map<string, string[]>();
  const say = (sentence: string, name: string): void => {
    named.set(sentence, [...(named.get(sentence) ?? []), name]);
  };
  for (const member of members) {
    if (member.spendHidden === true) continue;
    const spend = member.spend;
    if (spend?.costUsd === undefined)
      say(spend?.costWhy ?? member.spendWhy ?? 'No cost was read for this ferret.', member.name);
    else if (spend.partial !== undefined) say(spend.partial, member.name);
    else if (spend.unpricedCalls !== undefined && spend.costWhy !== undefined) say(spend.costWhy, member.name);
  }
  // The same sentence for many ferrets is one line naming the first few of them: "tobi, wren and 3 more: …".
  return [...named].slice(0, WHY_LIMIT).map(([sentence, names]) => `${aboutNames(names)}: ${sentence}`);
}

const aboutNames = (names: readonly string[]): string =>
  names.length <= 3 ? names.join(', ') : `${names.slice(0, 2).join(', ')} and ${names.length - 2} more`;

/** The marks on screen and why a price is missing or only a floor, one line per sentence; nothing when every figure is final. */
export function CostNote({ members, totals }: { readonly members: readonly Member[]; readonly totals: PackTotals }) {
  const reasons = missingReasons(members);
  return (
    <>
      <span>Cost: {costLegend(totals)}</span>
      {reasons.length === 0 ? null : (
        <ul className="fy-pk-reasons">
          {reasons.map(reason => (
            <li key={reason}>{reason}</li>
          ))}
        </ul>
      )}
    </>
  );
}

/** What the marks on a cost mean, for the marks that are on screen (nothing when every figure is final). */
export function costLegend(totals: PackTotals): string {
  const parts = [
    totals.unpriced > 0 ? '— no price yet' : undefined,
    totals.floors > 0 ? '≥ at least (part of it could not be priced or read)' : undefined,
    totals.running > 0 ? '~ the cost so far, still at work' : undefined,
  ].filter((part): part is string => part !== undefined);
  return parts.join(' · ');
}

const percent = (value: number | undefined): string => (value === undefined ? '—' : `${value}%`);

export function PackLedger({
  members,
  depths,
  totals,
  compact,
  hiddenEnded,
  explained = false,
  onOpen,
}: {
  readonly members: readonly Member[];
  readonly depths: ReadonlyMap<string, number>;
  readonly totals: PackTotals;
  readonly compact: boolean;
  /** Ended ferrets the page is hiding, so the totals row can say they are not in it. */
  readonly hiddenEnded: number;
  /** The list above already explains the marks and the missing prices, so the ledger need not say them again. */
  readonly explained?: boolean;
  readonly onOpen: (id: string) => void;
}) {
  const { shown, more } = usePaged(members.length, `${members.length}:${members[0]?.id ?? ''}`);
  const rows = members.slice(0, shown);
  const note = heldBack(rows.length, members.length, 'ferrets');
  // A total over ferrets with no token reading, or read only in part, is a floor: it says so with the same mark as a cost.
  // With no reading at all there is no number, only the reason.
  const floor = tokenFloor(totals);
  const cost = formatTotalCost(totals);
  const count = (value: string): string => (floor === undefined ? '—' : `${floor}${value}`);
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
            {compact ? null : <td className="r">{count(String(totals.turns))}</td>}
            <td className="r">{count(formatTokens(totals.inputTokens))}</td>
            {compact ? null : <td className="r">{count(formatTokens(totals.outputTokens))}</td>}
            <td className="r">{percent(cacheShare)}</td>
            {compact ? null : <td />}
            <td className="r">{cost ?? '—'}</td>
          </tr>
        </tfoot>
      </table>
      {cost === undefined ||
      totalIsFloor(totals) ||
      totals.unmeasured > 0 ||
      totals.running > 0 ||
      totals.hidden > 0 ? (
        <div className="fy-pk-note" data-pack-ledger-note="">
          {cost === undefined ? <span data-pack-unavailable="">No total yet: {totalWhy(members)} </span> : null}
          {totals.hidden > 0 ? <span data-pack-hidden="">{hiddenNote(totals)}. </span> : null}
          {totalIsFloor(totals) || totals.unmeasured > 0 ? (
            <span>
              {totalIsFloor(totals) && cost !== undefined
                ? `${cost} is a floor: ${totals.unpriced + totals.floors} of ${totals.members} ferrets have no complete price. `
                : ''}
              {totals.unmeasured > 0 ? `${totals.unmeasured} have no token reading.` : ''}
            </span>
          ) : null}
          {explained || costLegend(totals) === '' ? null : <CostNote members={members} totals={totals} />}
        </div>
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
