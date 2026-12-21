import type { ContextAnalysis, ContextRepeat } from '../../../contract/index.ts';
import { estimate } from './format.ts';

/**
 * THE SAME READ AGAIN (a file range by whole path, a URL, or a command that only reads; never by name), and large file reads
 * nothing touched again. `~` = estimated.
 * The second list is informational: a read nobody followed up may still have been what the ferret needed.
 */
const KIND_WORDS: Record<ContextRepeat['kind'], string> = { file: 'file', url: 'URL', command: 'command' };

export function RepeatsTable({ analysis }: { readonly analysis: ContextAnalysis }) {
  const { repeats, repeatsTotal, repeatsPartial, unreferenced, members } = analysis;
  const name = (id: string): string => members.find(member => member.id === id)?.name ?? id;
  return (
    <div data-context-repeats="">
      {repeats.length === 0 ? (
        <p className="ctx-cap">Nothing was read more than once{repeatsPartial ? ' among the reads tracked' : ''}.</p>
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
              <tr
                key={`${repeat.kind}:${repeat.label}:${repeat.turns[0]?.ferret ?? ''}#${String(repeat.turns[0]?.turn ?? 0)}`}
              >
                <td className="ctx-wrap">
                  {repeat.label}
                  {repeat.kind === 'file' ? null : <span className="ctx-mut"> · {KIND_WORDS[repeat.kind]}</span>}
                </td>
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
          ? `${String(repeatsTotal - repeats.length)} more repeated reads are left out. `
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
