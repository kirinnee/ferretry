import type { ContextAnalysis } from '../../../contract/index.ts';
import { estimate } from './format.ts';

/**
 * THE SAME FILE READ AGAIN (by whole path, never by name), and large file reads nothing touched again. `~` = estimated.
 * The second list is informational: a read nobody followed up may still have been what the ferret needed.
 */
export function RepeatsTable({ analysis }: { readonly analysis: ContextAnalysis }) {
  const { repeats, repeatsTotal, repeatsPartial, unreferenced, members } = analysis;
  const name = (id: string): string => members.find(member => member.id === id)?.name ?? id;
  return (
    <div data-context-repeats="">
      {repeats.length === 0 ? (
        <p className="ctx-cap">No file was read more than once{repeatsPartial ? ' among the reads tracked' : ''}.</p>
      ) : (
        <table className="ctx-t ctx-narrow">
          <thead>
            <tr>
              <th>Read again</th>
              <th className="r">Times</th>
              <th className="r ctx-wide">By</th>
              <th className="r">Extra ~</th>
              <th className="r ctx-wide">Avoidable ~</th>
              <th className="ctx-wide">Turns</th>
            </tr>
          </thead>
          <tbody>
            {repeats.map(repeat => (
              <tr key={repeat.label}>
                <td className="ctx-wrap">{repeat.label}</td>
                <td className="r">{repeat.times}×</td>
                <td className="r ctx-wide">
                  {repeat.ferrets === 1 ? '1 ferret' : `${String(repeat.ferrets)} ferrets`}
                </td>
                <td className="r">{estimate(repeat.extra.tokens)}</td>
                <td className="r ctx-wide">{estimate(repeat.avoidable.tokens)}</td>
                <td
                  className="ctx-wide ctx-clip ctx-mono"
                  title={repeat.turns.map(t => `${name(t.ferret)} #${String(t.turn)}`).join(', ')}
                >
                  {repeat.turns.map(t => `${name(t.ferret)} #${String(t.turn)}`).join(' · ')}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <p className="ctx-cap">
        {repeatsTotal > repeats.length
          ? `${String(repeatsTotal - repeats.length)} more repeated files are left out. `
          : ''}
        {repeatsPartial ? 'The tracking table filled up, so smaller repeats may be missing. ' : ''}
        Extra is what every read after the first added; avoidable is the part that came within one ferret's context,
        where the earlier read was still there.
      </p>
      {unreferenced.length === 0 ? null : (
        <>
          <h3 className="ctx-sub">Large file reads nothing touched again</h3>
          <table className="ctx-t ctx-narrow" data-context-unreferenced="">
            <tbody>
              {unreferenced.map(row => (
                <tr key={`${row.ferret}#${String(row.turn)}#${row.label}`}>
                  <td className="ctx-wrap">{row.label}</td>
                  <td className="ctx-mono">
                    {name(row.ferret)} #{row.turn}
                  </td>
                  <td className="r">{estimate(row.tokens.tokens)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="ctx-cap">
            An estimate from sizes alone: no call acted on the same file afterwards. It starts nothing.
          </p>
        </>
      )}
    </div>
  );
}
