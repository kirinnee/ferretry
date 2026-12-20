/**
 * The MCP first run's picking, adding and testing (steps 3 to 6), pure, so `fy` and the app say the same thing. It reads
 * what MCP's adopt list and check answer, in the shapes it declares here (a contract imports no other plugin's contract:
 * the halves that call it hold theirs, and the compiler checks they fit). Nothing here reads, holds or writes a secret.
 *
 * Every server, wherever it is written (a repository, a runtime, a tool's own setup), is one row of that list, added by
 * one yes into exactly the place picked.
 */

/** A row of MCP's adopt list, as much of it as is read here. */
export interface McpListedServer {
  readonly id: string;
  readonly name: string;
  readonly from: 'repo' | 'ferret' | 'host' | 'added';
  readonly file?: string;
  readonly repo?: string;
  readonly command?: string;
  readonly args?: readonly string[];
  readonly url?: string;
  /** A variable with no value here is kept secret. */
  readonly env: readonly { readonly name: string; readonly value?: string }[];
  readonly headers: readonly string[];
  readonly everywhere: boolean;
  readonly profiles: readonly string[];
  readonly blocked?: string;
}

export interface McpServerList {
  readonly candidates: readonly McpListedServer[];
  readonly profiles: readonly string[];
  readonly problems: readonly string[];
}

/** One server the person may pick, as they see it before saying yes. */
export interface McpChoice {
  readonly key: string;
  readonly name: string;
  readonly from: 'repo' | 'ferret' | 'host';
  /** The file it is written in. */
  readonly where: string;
  /** The full program and arguments, or the address. */
  readonly runs: string;
  /** One per variable and header: its plain value, or that it is kept secret. */
  readonly variables: readonly string[];
  /** Some variable is moved into the secret store: after the add, its value is still in `where` too. */
  readonly hasKey: boolean;
  /** Why it cannot be picked, in one sentence. */
  readonly blocked?: string;
  /** The row's id: the digest a yes is bound to. */
  readonly adoptId: string;
}

export interface McpChoices {
  readonly choices: readonly McpChoice[];
  /** The servers already added here, by name. */
  readonly added: readonly string[];
  /** The profiles "Personal" offers; none: it is not offered. */
  readonly profiles: readonly string[];
  readonly problems: readonly string[];
}

const placed = (server: McpListedServer): boolean => server.everywhere || server.profiles.length > 0;

/** What a server runs or reaches, as the list shows it. */
export const runsOf = (server: McpListedServer): string =>
  server.url ?? [server.command ?? '', ...(server.args ?? [])].join(' ');

const KEPT = 'kept secret';

/** One line per variable and header. */
export const variablesOf = (server: McpListedServer): readonly string[] => [
  ...server.env.map(pair => (pair.value === undefined ? `${pair.name} (${KEPT})` : `${pair.name}=${pair.value}`)),
  ...server.headers.map(name => `header ${name} (${KEPT})`),
];

const choiceOf = (server: McpListedServer, from: McpChoice['from']): McpChoice => ({
  key: server.id,
  name: server.name,
  from,
  where: server.file ?? server.repo ?? server.name,
  runs: runsOf(server),
  variables: variablesOf(server),
  hasKey: server.env.some(pair => pair.value === undefined),
  adoptId: server.id,
  ...(server.blocked === undefined ? {} : { blocked: server.blocked }),
});

/** Everything that can still be picked. */
export function mcpChoices(list: McpServerList): McpChoices {
  const added = list.candidates.filter(server => server.from === 'added').map(server => server.name);
  const seen = new Set<string>();
  const choices = list.candidates.flatMap(server => {
    if (server.from === 'added' || placed(server)) return [];
    const choice = choiceOf(server, server.from);
    // The same server written into several runtimes is one choice. Elsewhere two rows that look alike may hold
    // different secrets, so both are offered.
    if (server.from !== 'ferret') return [choice];
    const same = JSON.stringify([choice.name, choice.runs, choice.variables]);
    if (seen.has(same)) return [];
    seen.add(same);
    return [choice];
  });
  return { choices, added, profiles: list.profiles, problems: list.problems };
}

/** What a test found, in one sentence. */
export function testSentence(result: {
  readonly name: string;
  readonly outcome: 'connected' | 'needs-sign-in' | 'not-approved' | 'error';
  readonly message?: string;
  readonly toolCount?: number;
}): string {
  const note = result.message === undefined ? '' : ` ${result.message}`;
  if (result.outcome === 'connected') {
    const count = result.toolCount ?? 0;
    return `${result.name} works: ${String(count)} tool${count === 1 ? '' : 's'}.${note}`;
  }
  if (result.outcome === 'needs-sign-in') return `${result.name} needs a sign-in first.`;
  return `${result.name} does not work: ${result.message ?? 'no reason was given.'}`;
}
