/** `onboard mcp scan`: the deduped list of MCP servers this machine's harnesses and repositories declare (step 1-2). */
import { McpScanViewSchema, type McpListRow, type McpScanView } from '../../contract/index.ts';
import type { PluginClient } from '@ferretry/kernel/manifest';
import type { OnboardOutput } from './ports.ts';

export const NO_MCP_SERVERS = 'No MCP servers were found on this machine.';

const placeOf = (row: McpListRow): string =>
  row.foundIn.map(w => (w.repo === undefined ? w.file : `${w.repo}: ${w.file}`)).join(', ');

const rowLine = (row: McpListRow): string => {
  const others = row.otherNames.length === 0 ? '' : ` (also ${row.otherNames.join(', ')})`;
  const keys =
    row.keyNames.length === 0
      ? ''
      : ` — key in ${row.foundIn
          .filter(w => w.keyInFile)
          .map(w => w.file)
          .join(', ')}`;
  return `${row.name}${others}  ${row.target}\n  found in ${placeOf(row)}; lands ${row.suggestedLayer}${keys}`;
};

/** The list as sentences, one server per two lines, then what could not be read. */
export function renderScan(view: McpScanView): string {
  const body = view.rows.length === 0 ? [NO_MCP_SERVERS] : view.rows.map(rowLine);
  return [...body, ...view.problems.map(problem => `Not read: ${problem}`)].join('\n');
}

export async function runMcpScan(
  deps: { readonly client: PluginClient; readonly out: OnboardOutput },
  options: { readonly json: boolean },
): Promise<number> {
  const view = McpScanViewSchema.parse(await deps.client.call('GET /v1/onboarding/mcp/scan'));
  deps.out.report(options.json ? JSON.stringify({ schema: 1, ...view }, null, 2) : renderScan(view));
  return 0;
}
