import { useDataView } from '@ferretry/app/ui';
import type { ContextAnalysis } from '../../../contract/index.ts';
import { estimate, tokensText, usdText } from './format.ts';
import { colourOfFerret } from './growth-chart.tsx';
import { SubFerretsCool } from './sub-ferrets-cool.tsx';

/**
 * WHAT A PACK HANDED DOWN AND GOT BACK: each helper's brief (the first message it was given) and result (what it reported when
 * it finished), both counted from bytes (`~`), with its turns, cost and peak context measured. How much of a result its parent
 * went on to use is not shown: a transcript read carries sizes, never text, and a guess from wording is not printed.
 */
export function SubFerretsTable({ analysis }: { readonly analysis: ContextAnalysis }) {
  const cool = useDataView() === 'cool';
  const { subFerrets, subFerretsTotal, members } = analysis;
  if (subFerrets.length === 0) return <p className="ctx-cap">This scope has no sub-ferrets.</p>;
  const parentName = (id: string): string => members.find(member => member.id === id)?.name ?? id;
  return (
    <div data-context-subferrets="">
      {cool ? (
        <div className="ctx-fig">
          <SubFerretsCool analysis={analysis} />
        </div>
      ) : null}
      <table className="ctx-t ctx-narrow">
        <thead>
          <tr>
            <th>Sub-ferret</th>
            <th className="ctx-wide">From</th>
            <th className="r">Brief ↓</th>
            <th className="r">Result ↑</th>
            <th className="r ctx-wide">Turns</th>
            <th className="r ctx-wide">Peak</th>
            <th className="r">Cost</th>
          </tr>
        </thead>
        <tbody>
          {subFerrets.map(row => (
            <tr key={row.ferret}>
              <td className="ctx-wrap">
                <i className="ctx-sw" style={{ background: colourOfFerret(analysis, row.ferret) }} />
                {row.name}
              </td>
              <td className="ctx-wide ctx-mut">{parentName(row.parent)}</td>
              <td className="r">
                {row.brief === null ? <span className="ctx-mut">—</span> : estimate(row.brief.tokens)}
              </td>
              <td className="r">
                {row.result === null ? <span className="ctx-mut">none yet</span> : estimate(row.result.tokens)}
              </td>
              <td className="r ctx-wide">{row.turns}</td>
              <td className="r ctx-wide">{row.peak === null ? '—' : tokensText(row.peak)}</td>
              <td className="r">
                {row.costUsdMicros === null ? (
                  <span className="ctx-mut">no list price</span>
                ) : (
                  usdText(row.costUsdMicros)
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="ctx-cap">
        {subFerretsTotal > subFerrets.length
          ? `${String(subFerretsTotal - subFerrets.length)} more sub-ferrets are left out. `
          : ''}
        Brief and result are counted from bytes (~). How much of a result its parent used is not stated: nothing in a
        transcript read can say it without guessing from wording.
      </p>
    </div>
  );
}
