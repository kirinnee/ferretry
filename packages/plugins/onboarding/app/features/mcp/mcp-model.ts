/**
 * What the MCP setup page reads and does, over the routes MCP and Runtimes already serve. It holds no key and sends none:
 * a pick is a row id and a layer, and the daemon moves the keys itself.
 */
import {
  checkIdOfItem,
  McpAdoptedSchema,
  type McpAdoptList,
  McpAdoptListSchema,
  McpCheckResultSchema,
  McpOAuthCompletionSchema,
  McpOAuthConnectionListSchema,
  McpOAuthFlowSchema,
} from '@ferretry/plugin-mcp/contract';
import {
  AccountChangeOutcomeSchema,
  AccountChangeRequestSchema,
  AccountChangeViewSchema,
  type HarnessScan,
  harnessName,
  ImportItemIdSchema,
  importItemId,
  importNamedItemId,
  ProposalApplyRequestSchema,
  RuntimeCatalogSchema,
  type SetupScan,
  SetupScanSchema,
} from '@ferretry/plugin-runtimes/contract';
import {
  hostImportChange,
  importedServer,
  type McpChoice,
  type McpChoices,
  mcpChoices,
  type McpImportWords,
  testSentence,
} from '../../../contract/index.ts';

export type Tool = HarnessScan['harness'];

/** The plugin client, as much of it as this page calls. */
export type McpCall = (route: string, init?: { params?: Record<string, string>; body?: unknown }) => Promise<unknown>;

/** Runtimes' own names for a tool and the parts of its import. */
const WORDS: McpImportWords<Tool> = {
  toolName: harnessName,
  partId: importItemId,
  namedId: importNamedItemId,
  isPartId: id => ImportItemIdSchema.safeParse(id).success,
};

/** The refusals that another name answers. */
const RENAME_CODES: ReadonlySet<string> = new Set(['mcp_name_taken', 'mcp_secret_taken', 'mcp_name_unusable']);

export interface McpPageData extends McpChoices<Tool> {
  readonly scan: SetupScan | undefined;
  readonly hasRuntime: boolean;
}

/** Where a picked server goes. */
export interface McpPicked {
  readonly choice: McpChoice<Tool>;
  /** No profile: every ferret. */
  readonly profiles: readonly string[];
  /** The other name typed after the first was refused. */
  readonly name?: string;
}

export interface McpAddResult {
  readonly key: string;
  readonly ok: boolean;
  /** One sentence about this server. */
  readonly words: string;
  /** Another name may answer the refusal. */
  readonly rename: boolean;
}

export interface McpServerState {
  readonly name: string;
  readonly signIn: 'needed' | 'done' | 'none';
  /** What the last test said. */
  readonly test?: { readonly ok: boolean; readonly words: string };
}

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));
const codeOf = (error: unknown): string => String((error as { readonly code?: unknown } | null)?.code ?? '');

const readList = async (call: McpCall): Promise<McpAdoptList> =>
  McpAdoptListSchema.parse(await call('GET /v1/mcp/servers/adopt'));

/** The list, the tools' own setups (when this device may read them) and whether any runtime is here. */
export async function readPage(call: McpCall): Promise<McpPageData> {
  const [list, catalog, scan] = await Promise.all([
    readList(call),
    call('GET /v1/runtimes').then(answer => RuntimeCatalogSchema.parse(answer)),
    call('GET /v1/runtimes/setup/scan').then(
      answer => SetupScanSchema.parse(answer),
      () => undefined,
    ),
  ]);
  return {
    ...mcpChoices(list, scan?.harnesses, catalog.runtimes, WORDS),
    scan,
    hasRuntime: catalog.runtimes.length > 0,
  };
}

async function importHost(call: McpCall, scan: HarnessScan, names: readonly string[]): Promise<void> {
  const change = hostImportChange(scan, names, WORDS);
  const view = AccountChangeViewSchema.parse(
    await call('POST /v1/runtimes/proposals', { body: AccountChangeRequestSchema.parse({ change }) }),
  );
  const outcome = AccountChangeOutcomeSchema.parse(
    await call('POST /v1/runtimes/proposals/:proposalId/apply', {
      params: { proposalId: view.id },
      body: ProposalApplyRequestSchema.parse({}),
    }),
  );
  if (outcome.outcome !== 'executed') throw new Error('The change did not apply as a setup import.');
}

async function adopt(call: McpCall, picked: McpPicked, id: string, imported: readonly string[]): Promise<string> {
  const personal = picked.profiles.length > 0;
  const done = McpAdoptedSchema.parse(
    await call('POST /v1/mcp/servers/adopt', {
      body: {
        id,
        layer: personal ? 'personal' : 'global',
        ...(personal ? { profiles: [...picked.profiles] } : {}),
        ...(picked.name === undefined ? {} : { name: picked.name }),
      },
    }),
  );
  if (done.held.length > 0) return `${done.name} waits for you to confirm: ${done.held.join(' ')}`;
  const where = personal ? [...new Set([...imported, ...done.profiles])].join(', ') : 'every ferret';
  const still = picked.choice.hasKey ? ` Its key is also still in ${picked.choice.where}.` : '';
  return `${done.name} is added for ${where}.${still}`;
}

/** Adds every picked server, one at a time; one that is refused says why and does not stop the rest. */
export async function addPicked(
  call: McpCall,
  data: McpPageData,
  picks: readonly McpPicked[],
): Promise<readonly McpAddResult[]> {
  const failed = new Map<string, string>();
  for (const scan of data.scan?.harnesses ?? []) {
    const names = picks.filter(pick => pick.choice.harness === scan.harness).map(pick => pick.choice.name);
    if (names.length === 0) continue;
    try {
      await importHost(call, scan, names);
    } catch (error) {
      for (const name of names) failed.set(`${scan.harness}:${name}`, `${name}: ${messageOf(error)}`);
    }
  }
  const now = picks.some(pick => pick.choice.from === 'host') ? await readList(call) : undefined;
  const results: McpAddResult[] = [];
  for (const picked of picks) {
    const { choice } = picked;
    const refused = (words: string, rename = false): void => {
      results.push({ key: choice.key, ok: false, words, rename });
    };
    const before = failed.get(choice.key);
    if (before !== undefined) {
      refused(before);
      continue;
    }
    const added =
      choice.harness === undefined ? undefined : importedServer(now?.candidates ?? [], choice.harness, choice.name);
    const id = choice.adoptId ?? added?.id;
    if (id === undefined) {
      refused(`${choice.name}: the import did not bring it in under this name. Look in Settings › MCP servers.`);
      continue;
    }
    try {
      const words = await adopt(call, picked, id, added?.profiles ?? []);
      results.push({ key: choice.key, ok: true, words, rename: false });
    } catch (error) {
      refused(`${choice.name}: ${messageOf(error)}`, RENAME_CODES.has(codeOf(error)));
    }
  }
  return results;
}

/** The added servers and which still need a sign-in. */
export async function readServers(call: McpCall): Promise<readonly McpServerState[]> {
  const [list, signIns] = await Promise.all([
    readList(call),
    call('GET /v1/mcp/auth').then(answer => McpOAuthConnectionListSchema.parse(answer).connections),
  ]);
  return list.candidates
    .filter(server => server.from === 'added')
    .map(server => {
      const connection = signIns.find(candidate => candidate.component === server.name);
      return {
        name: server.name,
        signIn: connection === undefined ? 'none' : connection.state === 'signed-in' ? 'done' : 'needed',
      };
    });
}

/** Tests one added server and answers what to show for it. */
export async function testServer(call: McpCall, server: McpServerState): Promise<McpServerState> {
  try {
    const result = McpCheckResultSchema.parse(
      await call('POST /v1/mcp/check', { body: { id: checkIdOfItem(server.name) } }),
    );
    return {
      ...server,
      ...(result.outcome === 'needs-sign-in' ? { signIn: 'needed' as const } : {}),
      test: { ok: result.outcome === 'connected', words: testSentence(result) },
    };
  } catch (error) {
    return { ...server, test: { ok: false, words: `${server.name} does not work: ${messageOf(error)}` } };
  }
}

/** Starts a sign-in: the address to open, and the flow the pasted address finishes. */
export async function startSignIn(call: McpCall, component: string): Promise<{ url: string; flowId: string }> {
  const flow = McpOAuthFlowSchema.parse(
    await call('POST /v1/mcp/auth/:component', { params: { component }, body: {} }),
  );
  return { url: flow.authorizeUrl, flowId: flow.flowId };
}

export async function finishSignIn(call: McpCall, flowId: string, callback: string): Promise<void> {
  const done = McpOAuthCompletionSchema.parse(
    await call('POST /v1/mcp/auth/flows/:flowId', { params: { flowId }, body: { callback } }),
  );
  if (done.connection.state !== 'signed-in') throw new Error('The sign-in did not finish. Try again.');
}
