/**
 * THE ONE ROW OF A CODING AGENT'S OWN, drawn the same everywhere (Settings > Coding agents, New ferret, the pickers, Status).
 * It reads nothing: the owner of the facts hands it words that are already words.
 *
 *   - Line one: the CLI NAME (what one types: `claude-anna`) in the code face, and at its right end the model, quiet.
 *   - Line two: the name a person gave it (when it is not the CLI name), the agent and the account ("Studio · Claude Code · anna@studio.example"). Never a third line.
 *   - On a phone the row is indented under its agent, as on a computer; the action stands at the right end and is a real button
 *     (BUTTON-RULE: an action of a line is a button in that line, never a small link).
 *
 * {@link AgentHead} is the line of an agent itself (its mark, its name, one quiet line, Add): the rows that belong to it follow.
 * A name never carries the word runtime, harness, profile or credential: the caller says it in the person's words.
 */
import type { ReactNode } from 'react';
import './agent-row.css';
import { cn } from './lib/class-names.ts';

export interface AgentMarkProps {
  /** The agent's name; the mark draws its initials ({@link agentMarkText}). A maker's logo is a file shipped in the build, never an address read at run time. */
  readonly letter: string;
  readonly className?: string;
}

/**
 * What the mark says: the initials of the first two words ("Claude Code" is "CC"), or the first two letters of a one-word name
 * ("Codex" is "CO"). One letter was the same "C" for both of the two agents most people have.
 */
export function agentMarkText(name: string): string {
  const words = name
    .trim()
    .split(/\s+/u)
    .filter(word => word !== '');
  const text =
    words.length >= 2
      ? words
          .slice(0, 2)
          .map(word => word.slice(0, 1))
          .join('')
      : (words[0] ?? '').slice(0, 2);
  return text.toUpperCase();
}

/** The small square mark in front of an agent. Decorative: the name beside it says what it is. */
export function AgentMark({ letter, className }: AgentMarkProps) {
  return (
    <span className={cn('fy-agent-mark', className)} aria-hidden="true">
      {agentMarkText(letter)}
    </span>
  );
}

export interface AgentHeadProps {
  /** "Claude Code". */
  readonly name: string;
  /** One quiet line: "Anthropic · 2 here", "Works with your GLM key". */
  readonly about: ReactNode;
  readonly letter: string;
  /** The Add button (or whatever the line offers), drawn at the right end. */
  readonly action?: ReactNode;
  readonly agentKey?: string;
}

export function AgentHead({ name, about, letter, action, agentKey }: AgentHeadProps) {
  return (
    <div className="fy-agent-head" data-agent={agentKey}>
      <AgentMark letter={letter} />
      <div className="fy-agent-head__words">
        <span className="fy-agent-head__name">{name}</span>
        <span className="fy-agent-head__about">{about}</span>
      </div>
      {action === undefined ? null : <div className="fy-agent-head__action">{action}</div>}
    </div>
  );
}

export interface AgentRowProps {
  /** What one types: `claude-anna`. */
  readonly cliName: string;
  /** "Claude Code". */
  readonly agent: string;
  /** The name a person gave it, when it is not the CLI name: said first on line two, so a rename shows where one chooses. */
  readonly called?: string | undefined;
  /** The account as the app names it everywhere (its email, or the name of a key); left out when there is none to name. */
  readonly account?: string | undefined;
  /** The model in words, quiet at the right end of line one; left out when nobody set one. */
  readonly model?: string | undefined;
  /** What the row needs from the person, in one short line ("Signed out"); drawn in the warning tone after line two. */
  readonly problem?: string | undefined;
  /** One quiet word that stands after the account ("Default"). */
  readonly quiet?: string | undefined;
  /** The button of the row ("Open"). */
  readonly action?: ReactNode;
  /** No ground, rule or padding of its own: the row sits inside something that has them (a tile). */
  readonly bare?: boolean;
  /** Indented under its agent (the list of agents), or flush (a page that holds only these). */
  readonly nested?: boolean;
}

export function AgentRow({
  cliName,
  agent,
  account,
  called,
  model,
  problem,
  action,
  nested = true,
  quiet,
  bare = false,
}: AgentRowProps) {
  // A name that only repeats the account ("GLM / Z.ai" on the GLM / Z.ai account) says nothing new.
  const sameAsAccount =
    called !== undefined && account !== undefined && called.trim().toLowerCase() === account.trim().toLowerCase();
  const second = [agent, account].filter((part): part is string => part !== undefined && part !== '').join(' · ');
  return (
    <div
      className={cn('fy-agent-row', nested && !bare && 'fy-agent-row--nested', bare && 'fy-agent-row--bare')}
      data-agent-row={cliName}
    >
      <div className="fy-agent-row__words">
        <div className="fy-agent-row__first">
          <span className="fy-agent-row__cli">{cliName}</span>
          {model === undefined || model === '' ? null : <span className="fy-agent-row__model">{model}</span>}
        </div>
        <div className="fy-agent-row__second">
          {called === undefined || called === '' || sameAsAccount ? null : (
            <span className="fy-agent-row__called">{called}</span>
          )}
          <span>{second}</span>
          {quiet === undefined ? null : <span className="fy-agent-row__quiet">{quiet}</span>}
          {problem === undefined ? null : <span className="fy-agent-row__problem">{problem}</span>}
        </div>
      </div>
      {action === undefined ? null : <div className="fy-agent-row__action">{action}</div>}
    </div>
  );
}
