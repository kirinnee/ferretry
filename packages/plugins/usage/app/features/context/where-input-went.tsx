import { DonutChart, useDataView } from '@ferretry/app/ui';
import type { ContextAnalysis } from '../../../contract/index.ts';
import { estimate, percentText, tokensText } from './format.ts';

const LABELS = {
  fixed: 'Fixed load (re-sent each call)',
  'file-reads': 'File reads',
  'tool-results': 'Tool results',
  messages: 'Messages + tool calls',
} as const;

/** One colour per source, from the theme's chart tokens. */
const TONES = {
  fixed: 'var(--fg-soft)',
  'file-reads': 'var(--viz-3)',
  'tool-results': 'var(--viz-1)',
  messages: 'var(--viz-5)',
} as const;

/**
 * WHERE THE BILLED INPUT WENT, by source. Each call re-sends the whole context, so these are the sizes of what was in
 * it, summed over every call: attributed by counting bytes (estimated, `~`), against the billed input that was measured.
 */
export function WhereInputWent({ analysis }: { readonly analysis: ContextAnalysis }) {
  const cool = useDataView() === 'cool';
  const { inputSources, kpis } = analysis;
  if (inputSources.length === 0)
    return <p className="ctx-cap">No input was billed in the transcripts read, so there is nothing to split.</p>;
  return (
    <div data-context-sources="">
      {cool ? (
        <DonutChart
          centre={{ value: kpis.tokensIn, label: 'billed input' }}
          format={tokensText}
          hideTitle
          slices={inputSources.map(row => ({
            key: row.source,
            share: percentText(row.sharePercent),
            label: LABELS[row.source],
            value: row.tokens.tokens,
            text: estimate(row.tokens.tokens),
            tone: TONES[row.source],
          }))}
          title="Billed input by source"
        />
      ) : (
        <>
          <div className="ctx-stack" role="img" aria-label="Billed input by source">
            {inputSources.map(row => (
              <i key={row.source} style={{ width: `${String(row.sharePercent)}%`, background: TONES[row.source] }} />
            ))}
          </div>
          <table className="ctx-t ctx-narrow">
            <tbody>
              {inputSources.map(row => (
                <tr key={row.source}>
                  <td className="ctx-wrap">
                    <span className="ctx-sw" style={{ background: TONES[row.source] }} />
                    {LABELS[row.source]}
                  </td>
                  <td className="r">{estimate(row.tokens.tokens)}</td>
                  <td className="r">{percentText(row.sharePercent)}</td>
                </tr>
              ))}
              <tr className="tot">
                <td>Billed input</td>
                <td className="r">{tokensText(kpis.tokensIn)}</td>
                <td className="r">100%</td>
              </tr>
            </tbody>
          </table>
        </>
      )}
      <p className="ctx-cap">
        Sizes are counted from bytes (~); the billed input is measured. The fixed load is what is not a file read, a
        tool result or a message: the system prompt, tool definitions and instructions. It is re-sent on every call;
        cheap when cached, but it fills the window.
      </p>
    </div>
  );
}
