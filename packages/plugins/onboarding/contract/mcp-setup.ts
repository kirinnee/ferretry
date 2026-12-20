/**
 * The MCP first run's picking, importing and testing (steps 3 to 6), pure, so `fy` and the app say the same thing. It
 * reads what MCP's adopt list, its check and Runtimes' setup scan answer, in the shapes it declares here (a contract
 * imports no other plugin's contract: the halves that call it hold theirs, and the compiler checks they fit). Nothing
 * here reads, holds or writes a value.
 *
 * Two kinds of server can be picked. One a FILE declares (a repository's, or one written inside a runtime) is adopted by
 * MCP. One in a tool's OWN setup on this machine is brought in by Runtimes' setup import, asked for that server alone, and
 * then placed like any other.
 */

/** A row of MCP's adopt list, as much of it as is read here. */
export interface McpListedServer {
  readonly id: string;
  readonly name: string;
  readonly from: 'repo' | 'ferret' | 'added';
  readonly file?: string;
  readonly repo?: string;
  readonly command?: string;
  readonly args?: readonly string[];
  readonly url?: string;
  readonly env: readonly { readonly name: string; readonly value?: string; readonly key: boolean }[];
  readonly everywhere: boolean;
  readonly profiles: readonly string[];
  readonly blocked?: string;
}

export interface McpServerList {
  readonly candidates: readonly McpListedServer[];
  readonly profiles: readonly string[];
  readonly problems: readonly string[];
}

/** One tool's own setup, as the setup scan found it. */
export interface McpToolScan<Tool extends string = string> {
  readonly harness: Tool;
  readonly mcpServers: readonly string[];
  readonly skills: readonly string[];
  readonly codexProfiles?: readonly { readonly name: string }[];
}

/** How Runtimes names a tool and the parts of an import. */
export interface McpImportWords<Tool extends string = string> {
  toolName(tool: Tool): string;
  partId(tool: Tool, part: 'instructions' | 'settings' | 'env' | 'model-set'): string;
  namedId(tool: Tool, kind: 'mcp' | 'skill' | 'profile', name: string): string;
  isPartId(id: string): boolean;
}

/** One server the person may pick, as they see it before saying yes. */
export interface McpChoice<Tool extends string = string> {
  readonly key: string;
  readonly name: string;
  readonly from: 'repo' | 'ferret' | 'host';
  /** The file it is written in, or the tool whose setup holds it. */
  readonly where: string;
  /** The full program and arguments, or the address. Absent for a tool's own setup, which the scan only names. */
  readonly runs?: string;
  /** One per environment variable; a key is its name alone. */
  readonly variables: readonly string[];
  /** It has a key in an environment variable: after the add, the key is still in `where` too. */
  readonly hasKey: boolean;
  /** Why it cannot be picked, in one sentence. */
  readonly blocked?: string;
  /** MCP's row (`from` `repo` and `ferret`). */
  readonly adoptId?: string;
  /** Whose setup (`from` `host`). */
  readonly harness?: Tool;
}

export interface McpChoices<Tool extends string = string> {
  readonly choices: readonly McpChoice<Tool>[];
  /** The servers already added here, by name. */
  readonly added: readonly string[];
  /** The profiles "Personal" offers; none: it is not offered. */
  readonly profiles: readonly string[];
  readonly problems: readonly string[];
}

const placed = (server: McpListedServer): boolean => server.everywhere || server.profiles.length > 0;

const runsOf = (server: McpListedServer): string =>
  server.url ?? [server.command ?? '', ...(server.args ?? [])].join(' ');

const fileChoice = <Tool extends string>(server: McpListedServer): McpChoice<Tool> => ({
  key: server.id,
  name: server.name,
  from: server.from === 'ferret' ? 'ferret' : 'repo',
  where: server.file ?? server.repo ?? server.name,
  runs: runsOf(server),
  variables: server.env.map(pair => (pair.key ? `${pair.name} (a key)` : `${pair.name}=${pair.value ?? ''}`)),
  hasKey: server.env.some(pair => pair.key),
  adoptId: server.id,
  ...(server.blocked === undefined ? {} : { blocked: server.blocked }),
});

/**
 * The names a tool's server may be added under, the likelier first: the setup import names it after the tool (the first
 * word of its key) when two tools hold different servers under one name.
 */
export const addedNames = (tool: string, name: string): readonly string[] => [
  `${tool.split('-')[0] ?? tool}-${name}`,
  name,
];

/** The added server a tool's pick became, in a list read after the import. */
export const importedServer = <Server extends Pick<McpListedServer, 'name' | 'from'>>(
  candidates: readonly Server[],
  tool: string,
  name: string,
): Server | undefined => {
  const added = candidates.filter(server => server.from === 'added');
  return addedNames(tool, name)
    .map(possible => added.find(server => server.name === possible))
    .find(server => server !== undefined);
};

/**
 * Everything that can still be picked. `tools` is absent when the caller may not read them; `runtimes` names the tool of
 * every runtime here, since a tool's own setup is imported into one.
 */
export function mcpChoices<Tool extends string>(
  list: McpServerList,
  tools: readonly McpToolScan<Tool>[] | undefined,
  runtimes: readonly { readonly harness: string }[],
  words: Pick<McpImportWords<Tool>, 'toolName'>,
): McpChoices<Tool> {
  const added = list.candidates.filter(server => server.from === 'added').map(server => server.name);
  const seen = new Set<string>();
  const files = list.candidates.flatMap(server => {
    if (server.from === 'added' || placed(server)) return [];
    const choice = fileChoice<Tool>(server);
    // The same server written into several runtimes is one choice.
    const same = JSON.stringify([choice.name, choice.runs, choice.variables]);
    if (seen.has(same)) return [];
    seen.add(same);
    return [choice];
  });
  const host = (tools ?? []).flatMap(scan =>
    scan.mcpServers
      .filter(name => !addedNames(scan.harness, name).some(held => added.includes(held)))
      .map((name): McpChoice<Tool> => {
        const tool = words.toolName(scan.harness);
        return {
          key: `${scan.harness}:${name}`,
          name,
          from: 'host',
          where: `${tool}’s own setup`,
          variables: [],
          hasKey: false,
          harness: scan.harness,
          ...(runtimes.some(runtime => runtime.harness === scan.harness)
            ? {}
            : { blocked: `Set up ${tool} first: it has no runtime here yet.` }),
        };
      }),
  );
  return { choices: [...files, ...host], added, profiles: list.profiles, problems: list.problems };
}

/**
 * The setup import of ONE tool that brings only the `picked` servers: everything else the scan found is named as left out.
 * Throws when something cannot be named that way, rather than importing what nobody picked.
 */
export function hostImportChange<Tool extends string>(
  scan: McpToolScan<Tool>,
  picked: readonly string[],
  words: Omit<McpImportWords<Tool>, 'toolName'>,
): { readonly kind: 'setup.import'; readonly include: Tool[]; readonly skip: string[] } {
  const { harness } = scan;
  const skip = [
    ...(['instructions', 'settings', 'env', 'model-set'] as const).map(part => words.partId(harness, part)),
    ...scan.skills.map(name => words.namedId(harness, 'skill', name)),
    ...(scan.codexProfiles ?? []).map(profile => words.namedId(harness, 'profile', profile.name)),
    ...scan.mcpServers.filter(name => !picked.includes(name)).map(name => words.namedId(harness, 'mcp', name)),
  ];
  const unnameable = skip.find(id => !words.isPartId(id));
  if (unnameable !== undefined)
    throw new Error(
      `“${unnameable}” cannot be left out of an import, so nothing was imported. Import from Settings instead.`,
    );
  return { kind: 'setup.import', include: [harness], skip };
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
