import { useDataView } from '@ferretry/app/ui';
import type { ContextAnalysis } from '../../../contract/index.ts';
import { estimate, percentText } from './format.ts';

/** What each tool added to the context: calls, the estimated size of what it returned and its share. */
export function ToolsTable({ analysis }: { readonly analysis: ContextAnalysis }) {
  const cool = useDataView() === 'cool';
  const wide = cool ? '' : 'ctx-wide';
  const { tools } = analysis;
  if (tools.length === 0) return <p className="ctx-cap">No tool was called in the transcripts read.</p>;
  const top = Math.max(...tools.map(tool => tool.returned.tokens), 1);
  const idle = analysis.fixedLoad.rows.filter(row => row.kind === 'mcp' && row.use === 'never-used');
  return (
    <>
      <table className="ctx-t ctx-narrow" data-context-tools="">
        <thead>
          <tr>
            <th>Tool</th>
            <th className="r">Calls</th>
            <th className="r">Returned ~</th>
            <th className="r">Share</th>
            <th className={wide}>Relative</th>
          </tr>
        </thead>
        <tbody>
          {tools.map(tool => (
            <tr key={tool.tool}>
              <td className={cool ? 'ctx-wrap [overflow-wrap:anywhere]' : 'ctx-wrap'} title={tool.tool}>
                {tool.server === null ? tool.tool : tool.tool.slice(`mcp__${tool.server}__`.length)}
                {tool.server === null ? null : <span className="ctx-mut"> · {tool.server}</span>}
                {tool.errors > 0 ? <span className="ctx-err"> · {String(tool.errors)} failed</span> : null}
              </td>
              <td className="r">{tool.calls}</td>
              <td className="r">{estimate(tool.returned.tokens)}</td>
              <td className="r">{percentText(tool.sharePercent)}</td>
              <td className={wide}>
                <span
                  className="ctx-share"
                  style={{ width: `${String(Math.max(2, (tool.returned.tokens / top) * 100))}%` }}
                />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {idle.length === 0 ? null : (
        <p className="ctx-cap" data-context-idle-mcp="">
          <b>MCP servers loaded, never called</b> by{' '}
          {analysis.members.find(member => member.id === analysis.fixedLoad.ferret)?.name ?? 'this ferret'}:{' '}
          {idle.map(row => row.name).join(' · ')}
        </p>
      )}
    </>
  );
}
