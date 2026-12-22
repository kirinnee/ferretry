import type { COMPARE_METRICS, ContextAnalysis } from '../../../contract/index.ts';
import { useDataView } from '@ferretry/app/ui';
import { CompareRadar } from './compare-radar.tsx';
import { percentText, tokensText, usdText } from './format.ts';

type MetricKey = (typeof COMPARE_METRICS)[number];

const WORDS: Record<MetricKey, { label: string; text: (value: number) => string; costly: 'high' | 'low' }> = {
  inPerTurn: { label: 'Tokens in per turn', text: value => tokensText(value), costly: 'high' },
  cacheHitPercent: { label: 'Cache hit', text: value => percentText(value), costly: 'low' },
  costPerTurnUsdMicros: { label: 'Cost per turn', text: value => usdText(value), costly: 'high' },
};

/** Where a value sits in the range, 0–100 (clamped), against p25 and p75 with the median in the middle third. */
const place = (value: number, low: number, high: number): number => {
  const span = Math.max(high - low, 1e-9);
  return Math.max(0, Math.min(100, 25 + ((value - low) / span) * 50));
};

/**
 * THIS SCOPE AGAINST YOUR MIDDLE PACK: the same three per-turn figures for the machine's last ended packs, as the median and
 * the p25–p75 range. Colour appears only where it means something: outside the usual range in the costly direction. Under
 * five ended packs there is no middle, and the view says so instead of drawing a range.
 */
export function CompareTable({ analysis }: { readonly analysis: ContextAnalysis }) {
  const cool = useDataView() === 'cool';
  const { compare } = analysis;
  if (compare.status === 'not-enough')
    return (
      <p className="ctx-cap" data-context-compare="">
        Not enough packs yet: {compare.packs} ended {compare.packs === 1 ? 'pack' : 'packs'} on this machine, and a
        comparison needs {compare.needed}.
      </p>
    );
  return (
    <div data-context-compare="">
      {cool ? (
        <div className="ctx-fig">
          <CompareRadar compare={compare} scope={analysis.scope} />
        </div>
      ) : null}
      <table className="ctx-t ctx-narrow">
        <thead>
          <tr>
            <th>Per turn</th>
            <th className="r">This</th>
            <th className="r">Median</th>
            <th className="ctx-wide">Your packs · p25–p75</th>
          </tr>
        </thead>
        <tbody>
          {compare.metrics.map(metric => {
            const words = WORDS[metric.key];
            const worse =
              metric.thisPack !== null &&
              (words.costly === 'high' ? metric.thisPack > metric.p75 : metric.thisPack < metric.p25);
            return (
              <tr key={metric.key}>
                <td>{words.label}</td>
                <td className={`r${worse ? ' ctx-warn' : ''}`}>
                  {metric.thisPack === null ? '—' : words.text(metric.thisPack)}
                </td>
                <td className="r">{words.text(metric.median)}</td>
                <td className="ctx-wide">
                  <span className="ctx-range" title={`${words.text(metric.p25)} – ${words.text(metric.p75)}`}>
                    <i />
                    {metric.thisPack === null ? null : (
                      <b
                        className={worse ? 'ctx-warn' : undefined}
                        style={{ left: `${String(place(metric.thisPack, metric.p25, metric.p75))}%` }}
                      />
                    )}
                  </span>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <p className="ctx-cap">
        Median of your last {compare.packs} ended packs on this machine. Colour marks a figure outside the usual range
        in the costly direction.
      </p>
    </div>
  );
}
