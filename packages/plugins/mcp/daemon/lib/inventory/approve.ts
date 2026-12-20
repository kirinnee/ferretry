/**
 * Approving ONE repository server from the ferret's MCP list (owner !A676, generalised to every harness by REG-W1: the
 * merged catalog runs a repository's server only once the person approved it, whichever harness the ferret is on). The
 * person's own approval, one server at a time, never "approve all", and keyed to the definition: a server whose entry
 * reads differently later asks again.
 *
 * The server is named by its inventory id (as a check names it) and the repository folder is the one the DAEMON derived for
 * it: the client supplies no path. Two steps, so the person approves exactly what they saw:
 *
 * - PREVIEW: what would run (program and arguments, or the address without its query) and the NAMES of the environment
 *   variables and headers it carries (never a value, except the loader variables' and a `headersHelper` command, which
 *   run code and are shown in full), with a digest of the WHOLE raw entry, values included (never shown or returned).
 *   An entry that reads two ways (a command AND a url) or has a type Ferretry does not model is refused, on both steps.
 * - APPROVE: the server is read from its file AGAIN, and refused unless it still hashes to the digest the preview showed.
 *   Only then is the digest kept (`state/mcp/catalog.json`). Nothing of the repository is edited, and no harness's own
 *   approval list is written: the ferret's harness reads no repository list at all.
 */
import type {
  McpApprovePreview,
  McpApproved,
  McpApproveRequest,
  McpApproveTrust,
  McpTrustScope,
} from '../../../contract/index.ts';
import type { McpDeclaration } from './declarations.ts';
import { displayAddress } from './declarations.ts';
import { McpInventoryRefusal, type ResolvedMcpServer } from './service.ts';

export interface McpApproveDeps {
  readonly inventory: { resolve(id: string, ferretId?: string): Promise<ResolvedMcpServer> };
  /** Keeps the approval of one repository server at the digest of its definition, in a scope (`McpCatalog.approve`). */
  readonly trust: {
    approve(
      root: string,
      name: string,
      digest: string,
      choice: Pick<McpApproveRequest, 'scope' | 'rides'>,
      placeOnly: boolean,
    ): Promise<{ readonly changed: boolean; readonly scope: McpTrustScope; readonly orgHeld?: boolean }>;
    /** Which repository the folder is and what already covers it (`McpCatalog.trustContext`). */
    trustContext(root: string, placeOnly: boolean, neutral: boolean): Promise<McpApproveTrust>;
    /** Whether the server must be held to the place it was approved in (`McpCatalog.placeOnly`). */
    placeOnly(root: string, declaration: McpDeclaration): Promise<boolean>;
  };
  /** Masks what the Vault holds: an argument may carry a key the person stored. */
  readonly redact: (text: string) => Promise<string>;
}

const refuse = (status: 404 | 409, code: string, message: string): never => {
  throw new McpInventoryRefusal(status, code, message);
};

/** The fields a person is shown, before masking; the digest is taken over exactly these. */
interface Shown {
  readonly name: string;
  readonly transport: McpDeclaration['transport'];
  readonly command?: string;
  readonly args?: readonly string[];
  readonly url?: string;
  readonly urlHasQuery?: boolean;
  readonly envNames: readonly string[];
  readonly headerNames: readonly string[];
  /** The environment variables the entry reads (`${NAME}` in a header or value, a bearer variable): their names, never values. */
  readonly variableNames: readonly string[];
  readonly headersHelper?: string;
  readonly loaderEnv: readonly { readonly name: string; readonly value: string }[];
}

/** Variables that change how a program loads or what it loads: their values run code, so they are shown. */
const LOADER_ENV =
  /^(?:PATH|NODE_OPTIONS|NODE_PATH|LD_.*|DYLD_.*|PYTHONPATH|PYTHONSTARTUP|PYTHONHOME|PYTHONWARNINGS|BASH_ENV|ENV|JAVA_TOOL_OPTIONS|_JAVA_OPTIONS|JDK_JAVA_OPTIONS|PERL5OPT|PERL5LIB|RUBYOPT|RUBYLIB|BUN_OPTIONS|GCONV_PATH)$|^npm_config_/iu;

/** Control (Cc) and format (Cf: bidi overrides, zero-width) characters: they make what is shown differ from what runs. */
const INVISIBLE = /[\p{Cc}\p{Cf}]/u;

const MASKED_WARNING =
  'Part of what runs matches a stored secret and is masked; check the repository file before approving.';

/** The variables a text names: `${NAME}` or `$NAME`. */
const variablesIn = (text: string): readonly string[] =>
  [...text.matchAll(/\$\{([A-Za-z_][A-Za-z0-9_]*)[^}]*\}|\$([A-Za-z_][A-Za-z0-9_]*)/gu)].map(
    match => match[1] ?? match[2] ?? '',
  );

function variableNamesOf(declaration: McpDeclaration): readonly string[] {
  if (declaration.transport === 'stdio')
    return [...new Set(Object.values(declaration.env).flatMap(variablesIn))].sort();
  const named = Object.values(declaration.headers).flatMap(variablesIn);
  return [
    ...new Set([...named, ...(declaration.bearerVariable === undefined ? [] : [declaration.bearerVariable])]),
  ].sort();
}

function shown(declaration: McpDeclaration): Shown {
  const stdio = declaration.transport === 'stdio';
  return {
    name: declaration.name,
    transport: declaration.transport,
    ...(stdio
      ? { command: declaration.command, args: declaration.args }
      : {
          url: displayAddress(declaration.url),
          urlHasQuery: /[?#]/u.test(declaration.url),
          ...(declaration.headersHelper === undefined ? {} : { headersHelper: declaration.headersHelper }),
        }),
    envNames: stdio ? Object.keys(declaration.env).sort() : [],
    headerNames: stdio ? [] : Object.keys(declaration.headers).sort(),
    variableNames: variableNamesOf(declaration),
    loaderEnv: stdio
      ? Object.entries(declaration.env)
          .filter(([key]) => LOADER_ENV.test(key))
          .sort(([a], [b]) => (a < b ? -1 : 1))
          .map(([key, value]) => ({ name: key, value }))
      : [],
  };
}

export class McpProjectApproval {
  constructor(private readonly deps: McpApproveDeps) {}

  async preview(ferretId: string, id: string): Promise<McpApprovePreview> {
    const { declaration, root, digest } = await this.#target(ferretId, id);
    const fields = shown(declaration);
    const mask = this.deps.redact;
    const placeOnly = await this.deps.trust.placeOnly(root, declaration);
    const command = fields.command === undefined ? undefined : await mask(fields.command);
    const args = fields.args === undefined ? undefined : await Promise.all(fields.args.map(mask));
    const headersHelper = fields.headersHelper === undefined ? undefined : await mask(fields.headersHelper);
    const loaderEnv = await Promise.all(
      fields.loaderEnv.map(async pair => ({ name: pair.name, value: await mask(pair.value) })),
    );
    // Masking changed something that RUNS: the person must know what they read is not the whole text.
    const masked =
      command !== fields.command ||
      headersHelper !== fields.headersHelper ||
      (args ?? []).some((arg, index) => arg !== fields.args?.[index]) ||
      loaderEnv.some((pair, index) => pair.value !== fields.loaderEnv[index]?.value);
    return {
      ...fields,
      ...(command === undefined ? {} : { command }),
      ...(args === undefined ? {} : { args }),
      ...(headersHelper === undefined ? {} : { headersHelper }),
      loaderEnv,
      ...(masked ? { warning: MASKED_WARNING } : {}),
      root,
      digest,
      trust: await this.deps.trust.trustContext(root, placeOnly, !placeOnly && declaration.transport === 'stdio'),
    };
  }

  async approve(
    ferretId: string,
    id: string,
    digest: string,
    choice: Pick<McpApproveRequest, 'scope' | 'rides'> = {},
  ): Promise<McpApproved> {
    const { declaration, root, digest: current } = await this.#target(ferretId, id);
    if (current !== digest)
      return refuse(
        409,
        'mcp_approve_changed',
        `The “${declaration.name}” entry changed since you looked at it. Read it again, then approve what it says now.`,
      );
    const done = await this.deps.trust.approve(
      root,
      declaration.name,
      digest,
      choice,
      await this.deps.trust.placeOnly(root, declaration),
    );
    return {
      name: declaration.name,
      // An organization added to the allowlist waits for the owner's confirm: nothing runs on that approval until then.
      approval: done.orgHeld === true ? 'pending' : 'approved',
      awaitingTrust: false,
      changed: done.changed,
      scope: done.scope,
      ...(done.orgHeld === true ? { orgHeld: true } : {}),
    };
  }

  /** The one repository server this id names, and the repository folder the daemon found for it. */
  async #target(ferretId: string, id: string) {
    const server = await this.deps.inventory.resolve(id, ferretId);
    const declaration = server.declaration;
    const digest = server.catalog?.digest;
    if (server.scope !== 'project' || declaration === null || server.project === undefined || digest === undefined)
      return refuse(409, 'mcp_approve_not_project', 'Only a server from a repository’s own MCP file is approved here.');
    // What the harness would start must be what the person is shown: an entry that reads two ways, or in a shape
    // Ferretry does not model, is refused (on the preview as well), never guessed at.
    if (declaration.unapprovable !== undefined) return refuse(409, 'mcp_approve_ambiguous', declaration.unapprovable);
    // Claude Code rejects these in managed entries too: they let what is shown differ from what runs.
    const fields = shown(declaration);
    const texts = [
      fields.command ?? '',
      ...(fields.args ?? []),
      fields.headersHelper ?? '',
      ...fields.loaderEnv.map(pair => pair.value),
    ];
    if (texts.some(text => INVISIBLE.test(text)))
      return refuse(
        409,
        'mcp_approve_ambiguous',
        `“${declaration.name}” has a control or invisible character in its command, arguments, headers command or a loader variable, so what is shown could differ from what runs. Nothing was approved: fix the entry in the repository first.`,
      );
    return { server, declaration, root: server.project.root, digest };
  }
}
