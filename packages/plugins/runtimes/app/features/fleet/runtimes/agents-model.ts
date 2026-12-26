/**
 * THE CODING AGENTS PAGE, the pure half: every agent the machine's registry names, in the ONE tool order, each with its own rows under it.
 *
 * Nothing here names an agent: the list is `machine.tools`, put in order by Logins' `TOOL_ORDER`, so an agent a later plugin adds arrives with
 * no edit. A row whose agent the registry does not name (a runtime of a tool that was taken away) is not dropped: it stands after the
 * last group, under its own harness word, so no runtime vanishes from the page.
 */

import { inToolOrder } from '@ferretry/plugin-logins/contract';
import type { MachineTool, MachineView } from '../../../../contract/index.ts';
import type { RuntimeRow } from './runtime-rows.ts';

export interface AgentGroup {
  readonly harness: string;
  /** "Claude Code": what the registry calls it. */
  readonly label: string;
  readonly installed: boolean;
  /** The agent's own rows, in the order the page draws rows. */
  readonly rows: readonly RuntimeRow[];
  /** How many accounts or keys on this machine this agent can use. With none, its button asks for one ("Sign in", "Add key"), not "Add". */
  readonly accounts: number;
}

/** The agents of the machine in tool order, each with its rows. `machine` unread: only the agents that have a row, still in order. */
export const agentGroups = (
  machine: MachineView | null,
  rows: readonly RuntimeRow[],
  accountsOf: (harness: string) => number = () => 1,
): readonly AgentGroup[] => {
  const tools: readonly MachineTool[] = machine?.tools ?? [];
  const named = new Set(tools.map(tool => tool.harness as string));
  const strays = [...new Set(rows.map(row => row.runtime.harness as string))]
    .filter(harness => !named.has(harness))
    .map((harness): MachineTool => ({ harness, label: harness, installed: false }) as MachineTool);
  return inToolOrder([...tools, ...strays], tool => tool.harness).map(tool => ({
    harness: tool.harness,
    label: tool.label,
    installed: tool.installed,
    rows: rows.filter(row => row.runtime.harness === tool.harness),
    accounts: accountsOf(tool.harness),
  }));
};

/**
 * The one quiet line under an agent's name: what the daemon says it takes (`takes`, from the registry's own words: "Sign in with your
 * Google account"), then "2 here" once it has rows, then "Not installed". Nothing in the app names an agent: no table of words by key.
 */
export const agentAbout = (
  group: Pick<AgentGroup, 'rows' | 'installed'> & { readonly takes?: string | undefined },
): string => {
  const here = group.rows.length;
  return [
    here === 0 ? group.takes : undefined,
    here === 0 ? undefined : `${String(here)} here`,
    group.installed ? undefined : 'Not installed',
  ]
    .filter((part): part is string => part !== undefined && part !== '')
    .join(' · ');
};
