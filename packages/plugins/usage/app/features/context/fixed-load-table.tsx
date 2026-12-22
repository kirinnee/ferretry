import { useDataView } from '@ferretry/app/ui';
import type { ContextAnalysis, FixedLoadRow } from '../../../contract/index.ts';
import { FixedLoadDonut } from './fixed-load-donut.tsx';
import { estimate, percentText, tokensText } from './format.ts';

const KIND_WORDS: Record<FixedLoadRow['kind'], string> = {
  instruction: 'Ferretry instructions',
  mcp: 'MCP server',
  skill: 'Skill',
  'instruction-file': 'Instruction file',
  brief: 'Brief',
};

const USE_WORDS: Record<FixedLoadRow['use'], string> = {
  used: 'used',
  'never-used': 'never used',
  'not-tracked': '—',
  unknown: 'unknown',
};

/**
 * WHAT EVERY TURN PAYS FOR, for the ferret the page is on: the parts its launch loaded, sized by counting bytes (`~`), next to
 * the context its first request stated (measured). A ferret launched without a record shows that and nothing else; today's
 * settings are never shown in its place.
 */
export function FixedLoadTable({ analysis }: { readonly analysis: ContextAnalysis }) {
  const cool = useDataView() === 'cool';
  const { fixedLoad } = analysis;
  const name = analysis.members.find(member => member.id === fixedLoad.ferret)?.name ?? fixedLoad.ferret;
  if (fixedLoad.record.status === 'none')
    return (
      <div data-context-fixed="">
        <p className="ctx-cap">
          <b>{fixedLoad.record.why}</b> for {name}: nothing says what it was launched with, so its parts are not listed.
          {fixedLoad.firstRequest === null
            ? ''
            : ` Its first request carried ${tokensText(fixedLoad.firstRequest)} tokens (measured).`}
        </p>
      </div>
    );
  const first = fixedLoad.firstRequest;
  return (
    <div data-context-fixed="">
      {cool ? (
        <div className="ctx-fig">
          <FixedLoadDonut fixedLoad={fixedLoad} />
        </div>
      ) : null}
      <table className="ctx-t ctx-narrow ctx-fixed">
        <thead>
          <tr>
            <th>Loaded at start · {name}</th>
            <th className="ctx-wide">Kind</th>
            <th className="r">Size ~</th>
            <th className="r">Used</th>
          </tr>
        </thead>
        <tbody>
          {fixedLoad.rows.map(row => (
            <tr key={`${row.kind}:${row.name}`}>
              <td className="ctx-wrap" title={row.source}>
                {row.name}
                {row.source === undefined ? null : <span className="ctx-mut ctx-wide"> · {row.source}</span>}
              </td>
              <td className="ctx-wide ctx-mut">{KIND_WORDS[row.kind]}</td>
              <td className="r">
                {row.size === null ? <span className="ctx-mut">not recorded</span> : estimate(row.size.tokens)}
              </td>
              <td className={`r${row.use === 'never-used' ? ' ctx-warn' : ''}`}>
                {row.use === 'not-tracked' && (row.kind === 'mcp' || row.kind === 'skill')
                  ? 'not tracked'
                  : USE_WORDS[row.use]}
                {row.use === 'used' && row.calls !== null && row.calls > 0 ? ` · ${String(row.calls)}` : ''}
              </td>
            </tr>
          ))}
          <tr>
            <td className="ctx-wrap">System prompt and built-in tool definitions</td>
            <td className="ctx-wide ctx-mut">Harness</td>
            <td className="r">
              {fixedLoad.unrecorded === null ? (
                <span className="ctx-mut">—</span>
              ) : (
                estimate(fixedLoad.unrecorded.tokens)
              )}
            </td>
            <td className="r">—</td>
          </tr>
          <tr className="tot">
            <td>First request, measured</td>
            <td className="ctx-wide" />
            <td className="r">{first === null ? '—' : tokensText(first)}</td>
            <td className="r">
              {first === null || analysis.growth.window === null
                ? ''
                : `${percentText((first / analysis.growth.window) * 100)} of window`}
            </td>
          </tr>
        </tbody>
      </table>
      <p className="ctx-cap">
        Sizes are counted from the bytes the launch recorded (~). An MCP server's size is its configuration; its tool
        definitions sit in the harness's own part of the first request, which no launch records. “Never used” counts the
        ferret's own calls since this launch, and only where the whole transcript was read; where it was read in part or
        not at all, the row says “unknown”. Codex’s calls do not name an MCP server or a skill, so their use is not
        tracked for a Codex ferret, and a resumed ferret's earlier launches are not counted.
      </p>
    </div>
  );
}
