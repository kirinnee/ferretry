import type { ContextAnalysis } from '../../../contract/index.ts';
import { durationText, percentText, tokensText, usdText } from './format.ts';

/** One figure: a label, its value and a line under it that says what it is set against or what is missing. */
function Kpi({ label, value, sub, title }: { label: string; value: string; sub: string; title?: string }) {
  return (
    <div className="ctx-kpi" {...(title === undefined ? {} : { title })}>
      <div className="ctx-kpi-l">{label}</div>
      <div className="ctx-kpi-v">{value}</div>
      <div className="ctx-kpi-s">{sub}</div>
    </div>
  );
}

/**
 * The strip of figures at the head of the view. Everything here is measured. A figure the transcripts could not state says
 * so in its line (cost with unpriced calls, peak with no window) and is never a bare zero.
 */
export function KpiStrip({ analysis }: { readonly analysis: ContextAnalysis }) {
  const { kpis } = analysis;
  const { cost, peak } = kpis;
  return (
    <div className="ctx-kpis" data-context-kpis="">
      <Kpi
        label="Cost"
        value={cost.unpricedCalls === 0 || cost.usdMicros > 0 ? usdText(cost.usdMicros) : '—'}
        sub={
          cost.unpricedCalls === 0
            ? analysis.partial === null
              ? 'at list prices'
              : 'at least · at list prices'
            : `${String(cost.unpricedCalls)} of ${String(kpis.calls)} calls unpriced`
        }
        {...(cost.why === undefined ? {} : { title: cost.why })}
      />
      <Kpi label="Tokens in" value={tokensText(kpis.tokensIn)} sub={`${tokensText(kpis.tokensInNew)} not cached`} />
      <Kpi
        label="Tokens out"
        value={tokensText(kpis.tokensOut)}
        sub={kpis.tokensIn > 0 ? `${((kpis.tokensOut / kpis.tokensIn) * 100).toFixed(1)}% of in` : 'no input billed'}
      />
      <Kpi
        label="Cache hit"
        value={kpis.cacheHitPercent === null ? '—' : percentText(kpis.cacheHitPercent)}
        sub={kpis.cacheHitPercent === null ? 'no input billed' : 'of billed input'}
      />
      <Kpi
        label="In per turn"
        value={kpis.inPerTurn === null ? '—' : tokensText(kpis.inPerTurn)}
        sub={kpis.inPerTurn === null ? 'no turns' : `${String(kpis.turns)} turns`}
      />
      <Kpi
        label="Peak context"
        value={peak === null ? '—' : tokensText(peak.tokens)}
        sub={
          peak === null
            ? 'no request stated one'
            : peak.window === null
              ? `${nameOf(analysis, peak.ferret)} #${String(peak.turn)} · window not stated`
              : `${nameOf(analysis, peak.ferret)} #${String(peak.turn)} · ${percentText((peak.tokens / peak.window) * 100)} of ${tokensText(peak.window)}`
        }
      />
      <Kpi
        label="Wall time"
        value={kpis.wallMs === null ? '—' : durationText(kpis.wallMs)}
        sub={`${String(kpis.calls)} calls`}
      />
    </div>
  );
}

const nameOf = (analysis: ContextAnalysis, id: string): string =>
  analysis.members.find(member => member.id === id)?.name ?? id;
