/**
 * THE CODING AGENTS LIST: every agent the machine's registry names, in the one tool order, none above another. Each agent is one line
 * (its mark, its name, one quiet line, a real Add button) and its own rows stand under it, indented, each with a real Open button.
 *
 * The rows are the shared `AgentRow` (CLI name and model, agent and account): this file draws no row of its own. An agent that is not
 * installed, or that the daemon has not met, stands here all the same with Add; nothing here names an agent.
 */

import { AgentHead, AgentRow } from '@ferretry/app/ui';
import type { ReactNode } from 'react';
import type { MachineView } from '../../../../contract/index.ts';
import { Button } from '../../../ui.ts';
import './runtime-list.css';
import { type AgentGroup, agentAbout, agentGroups } from './agents-model.ts';
import { machineDetailHash, type ToolWay } from './machine-data.ts';
import type { RuntimeRow } from './runtime-rows.ts';
import { calledOf, runtimeModelWords } from './runtimes-model.ts';

export interface AgentsListProps {
  readonly machine: MachineView | null;
  readonly rows: readonly RuntimeRow[];
  readonly machineName: string;
  /** What the daemon says each agent takes, by tool key. */
  readonly takes?: ReadonlyMap<string, ToolWay> | undefined;
  /** How many accounts and keys of this machine an agent can use. */
  readonly accountsOf: (harness: string) => number;
  /** The name of the account of a row: its login's name as the app says it everywhere. */
  readonly accountOf: (row: RuntimeRow) => string | undefined;
  readonly onAdd: (harness: string) => void;
}

/** "Add" is one more; an agent with no account yet asks for one: the way it takes (its own sign-in, or a key), in one or two words. */
const addWordOf = (group: AgentGroup, way: ToolWay | undefined): string =>
  group.accounts > 0 || way === undefined || way.action === 'machine'
    ? 'Add runtime'
    : way.action === 'add-key'
      ? 'Add key'
      : 'Sign in';

/** What a screen reader says for the button: the visible word, and whose it is. */
const addName = (word: string, agent: string): string =>
  word === 'Sign in'
    ? `Sign in to ${agent}`
    : word === 'Add key'
      ? `Add a key for ${agent}`
      : `Add a runtime to ${agent}`;

function Group({ group, list }: { group: AgentGroup; list: AgentsListProps }): ReactNode {
  const addWord = addWordOf(group, list.takes?.get(group.harness));
  return (
    <li className="fy-agent-group" data-agent-group={group.harness}>
      <AgentHead
        agentKey={group.harness}
        letter={group.label}
        name={group.label}
        about={agentAbout({ ...group, takes: list.takes?.get(group.harness)?.words })}
        action={
          <Button
            type="button"
            variant="secondary"
            className="min-h-[44px]"
            aria-label={addName(addWord, group.label)}
            data-add-agent={group.harness}
            onClick={() => list.onAdd(group.harness)}
          >
            {addWord}
          </Button>
        }
      />
      {group.rows.map(row => (
        <AgentRow
          key={row.runtime.name}
          cliName={row.runtime.name}
          agent={group.label}
          called={calledOf(row.runtime)}
          account={list.accountOf(row)}
          model={runtimeModelWords(row.runtime)}
          quiet={row.isDefault && row.runtime.disabled === undefined ? 'Default' : undefined}
          problem={row.runtime.disabled !== undefined ? 'Switched off' : row.missing?.sentence}
          action={
            <a
              className="kt-btn relative min-h-[44px] no-underline hover:no-underline"
              href={machineDetailHash(list.machineName, 'runtimes', row.runtime.name)}
              aria-label={`Open ${row.runtime.name}`}
              data-runtime-row={row.runtime.name}
            >
              Open
            </a>
          }
        />
      ))}
    </li>
  );
}

export function AgentsList(props: AgentsListProps) {
  const groups = agentGroups(props.machine, props.rows, props.accountsOf);
  return (
    <ul className="kt-panel fy-agents-list" aria-label="Runtimes">
      {groups.map(group => (
        <Group key={group.harness} group={group} list={props} />
      ))}
    </ul>
  );
}
