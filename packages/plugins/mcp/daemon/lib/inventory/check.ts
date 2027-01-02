/**
 * Check one MCP server: reach it the way its harness would, open a session, list its tools, and say
 * plainly what happened (docs/mcp-scopes.md › Check).
 *
 * BOUNDED: one deadline for the whole exchange ({@link MCP_CHECK_TIMEOUT_MS}), a capped tool list, and
 * a command's process killed when the check ends however it ends.
 *
 * WHAT A CHECK WILL NOT RUN. A project's command that this ferret's harness has not been allowed to run
 * (not approved, or disabled) is not run by Ferretry either: a check is not a way around the question
 * the harness asks before it runs a repository's code. A web address is reached whatever its approval
 * — reaching it runs nothing here — and the result says the approval too.
 *
 * NO SECRET LEAVES. Riding repository commands use the catalog's neutral folder and environment. Other commands and
 * headers use the runtime's launch environment as the harness does. A held sign-in's access token is NEVER held here: the probe is told the
 * NAME of the secret this plugin minted and the Vault places it on the request. EVERY string a server supplies (its name,
 * its tool names, its error text, a command's last stderr line) is scrubbed against the secrets this check used BEFORE it
 * is clipped, because a server's words are the one thing here nobody controls and a clipped half-token is still a token's
 * start. A scrub that cannot run reports nothing from the answer (fail closed).
 */
import {
  MCP_CHECK_TIMEOUT_MS,
  MCP_CHECK_TOOL_NAMES,
  type McpCheckResult,
  type McpTransport,
} from '../../../contract/index.ts';
/** Scrubs a secret out of a check's own words (the kernel's redaction window, bound in the half). */
interface TextRedactor {
  redact(text: string): Promise<string>;
}
import type { ChildEnvironment } from '@ferretry/kernel/contract';
import { LaunchPartsRefusal, parseTerminalName, TERMINAL_NAME_ENV } from '@ferretry/core-ferrets/contract';
import type { ScreenSource } from '../../features/screens/exchange.ts';
import type { ScreenServer } from '../../features/screens/service.ts';
import { definitionDigest } from '../catalog/digest.ts';
import { declarationOf } from '../catalog/service.ts';
import type { McpItem } from '../../../contract/index.ts';
import { machineScreenBinding, repoScreenBinding, screenServerId } from '../../features/screens/identity.ts';
import { repoEntry, type NeutralMachine } from '../catalog/neutral-entry.ts';
import { isPlaceOnly } from '../catalog/repo-files.ts';
import { z } from 'zod';
import { secretReferencesIn } from '@ferretry/core-vault/contract';
import { expandVariables } from './json-rpc.ts';
import {
  FERRETRY_TOOLS_SERVER,
  McpInventoryRefusal,
  type McpInventoryService,
  type ResolvedMcpServer,
} from './service.ts';

/** A scrub that could not run: nothing from the answer may be shown. */
class McpScrubFailed extends Error {}

/** How a probe reaches a server: the exact process or request the harness would make. */
export type McpProbeSpec = (
  | {
      readonly transport: 'stdio';
      readonly command: string;
      readonly args: readonly string[];
      /** Plain values, or a Vault handle when a `${secret:NAME}` is in it: the kernel opens that at exec time, so no value is here. */
      readonly env: Readonly<Record<string, string>> | ChildEnvironment;
      readonly cwd?: string;
    }
  | {
      readonly transport: 'http' | 'sse';
      readonly url: string;
      readonly headers: Readonly<Record<string, string>>;
      /** A secret this plugin minted, by NAME, and where the Vault places it on every request. Never a value. */
      readonly credential?: { readonly secret: string; readonly header: string; readonly scheme?: string };
    }
) & { readonly purpose?: 'screens' };

export interface McpProbeAnswer {
  readonly serverName?: string;
  readonly tools: readonly string[];
  readonly screens?: readonly ScreenSource[];
}

export type McpProbeFailureKind = 'unauthorized' | 'timeout' | 'unreachable' | 'protocol';

/** Why a probe got no session. The message is the adapter's own sentence; it never holds a header. */
export class McpProbeFailure extends Error {
  constructor(
    readonly kind: McpProbeFailureKind,
    message: string,
  ) {
    super(message);
    this.name = 'McpProbeFailure';
  }
}

/** The transports. The adapter owns the bytes; the deadline is the caller's. */
export interface McpProbe {
  probe(spec: McpProbeSpec, signal: AbortSignal): Promise<McpProbeAnswer>;
}

export interface McpCheckDeps {
  readonly inventory: Pick<McpInventoryService, 'resolve'>;
  readonly probe: McpProbe;
  readonly neutral?: NeutralMachine;
  screenItem?(name: string): McpItem | undefined;
  screenRepository?(root: string): Promise<string>;
  screenPlaces?(root: string): Promise<readonly string[]>;
  /**
   * What a runtime's harness is launched with, resolved — its profile's secrets included — so a
   * component's `${VAR}` fills as it does in the agent. Never answered to anybody.
   */
  launchEnvironment(runtime: string | undefined): Promise<Readonly<Record<string, string>>>;
  /**
   * The NAMES of the runtime's variables whose value is a stored secret: a check never holds those values, so a `${NAME}`
   * that needs one is reported as such instead of as unset. Absent: none.
   */
  opaqueVariables?(runtime: string | undefined): Promise<readonly string[]>;
  /** The small inherited environment a command starts with (`PATH`, `HOME`, …) — never the daemon's tokens. */
  baseEnvironment(): Readonly<Record<string, string>>;
  /** What tells a command which ferret asked for it, so that a start inside it is that ferret's. */
  commandName(ferret: string): Readonly<Record<string, string>>;
  /**
   * A stdio command is about to be started by this check: its program is allowed (and only it) until the returned call
   * is made. The kernel refuses every program a manifest does not declare, so a check could not start anything
   * otherwise. Absent: this service allows nothing itself (the daemon's probe, `ReachedProbe`, holds the one
   * command of the one check for the length of its probe instead).
   */
  allowCommand?(command: string): () => void;
  /**
   * The environment of a command whose values name secrets, as one handle for one child (the Vault resolves each
   * `${secret:NAME}`, the kernel opens it at exec time; use, never read). Absent: a secret reference cannot be
   * resolved here and the check says so rather than start the command with the literal text.
   */
  sealEnvironment?(
    env: Readonly<Record<string, string>>,
    runtime: string | undefined,
  ): Promise<
    { readonly ok: true; readonly env: ChildEnvironment } | { readonly ok: false; readonly unknown: readonly string[] }
  >;
  /**
   * The held sign-in for a subject at an address, renewed first when it is about to expire: the NAME of the access-token
   * secret this plugin minted (never its value) and the variable a harness reads it from. `undefined` when none is held.
   */
  credential(subject: string, url: string): Promise<{ readonly secret: string; readonly variable: string } | undefined>;
  readonly redactor: Pick<TextRedactor, 'redact'>;
  now(): number;
}

const NOT_RUN: Readonly<Record<'pending' | 'trust' | 'disabled', string>> = {
  pending:
    'This project’s .mcp.json lists this server, but Claude Code only starts project servers you approve. It is not approved yet, so neither the ferret nor Ferretry starts it. Approve it, then check again.',
  trust:
    'Approved. Claude Code still asks you to trust this folder the first time a ferret opens it, so it does not start this server yet.',
  disabled:
    'Disabled in this project for this ferret, so it never starts. Remove it from disabledMcpjsonServers (or set enabled = true) to use it.',
};

/** The words for each failure. A server's own detail follows, redacted. */
const FAILURE_LEAD: Readonly<Record<McpProbeFailureKind, string>> = {
  unauthorized: 'It asks for a sign-in.',
  timeout: `No answer within ${MCP_CHECK_TIMEOUT_MS / 1000} seconds.`,
  unreachable: 'Could not reach it.',
  protocol: 'It answered, but not as an MCP server.',
};

/** A secret a check's command names that cannot be opened: the sentence names it, never a value. */
class SecretsNotAvailable extends Error {}

export class McpCheckService {
  constructor(private readonly deps: McpCheckDeps) {}

  /** Reuse a check's exact reach, secrets and deadline; never call a tool while reading screen resources. */
  async screenServer(id: string, ferretId?: string, requireTrust = true): Promise<ScreenServer> {
    return this.#screenServer(await this.#screenResolved(id, ferretId), id, requireTrust);
  }

  async #screenResolved(id: string, ferretId?: string): Promise<ResolvedMcpServer> {
    const server = await this.deps.inventory.resolve(id, ferretId);
    if (server.scope !== 'component' || this.deps.screenItem === undefined) return server;
    const name = server.declaration?.name ?? '';
    const item = this.deps.screenItem(name);
    if (item === undefined)
      throw new McpInventoryRefusal(409, 'mcp_screens_untrusted', 'This server is no longer configured.');
    const { signIn: _previousSignIn, ...entry } = server;
    return {
      ...entry,
      declaration: declarationOf(name, item),
      screenIdentity: machineScreenBinding(name, item),
      ...(item.auth === 'oauth' ? { signIn: { subject: name, required: true } } : {}),
    };
  }

  async #screenServer(server: ResolvedMcpServer, id: string, requireTrust: boolean): Promise<ScreenServer> {
    if (server.declaration === null)
      throw new McpInventoryRefusal(409, 'mcp_screens_untrusted', 'This server has no screens to review.');
    const trusted =
      blockedBy(server) === undefined &&
      server.shadowedBy === undefined &&
      server.catalog?.enabled !== false &&
      server.declaration.disabled !== true;
    if (requireTrust && !trusted)
      throw new McpInventoryRefusal(
        409,
        'mcp_screens_untrusted',
        'Approve and turn on this server before reviewing its screens.',
      );
    let identity = server.screenIdentity;
    if (identity === undefined && server.scope === 'project') {
      const root = server.project?.root;
      const repository = root === undefined ? undefined : await this.deps.screenRepository?.(root);
      if (repository === undefined)
        throw new McpInventoryRefusal(409, 'mcp_screens_untrusted', 'This repository identity could not be checked.');
      identity = repoScreenBinding(repository, server.declaration.name, definitionDigest(server.declaration));
    }
    identity ??= {
      serverId: screenServerId(
        server.scope === 'component' ? 'machine' : `${server.scope}:${server.source ?? ''}`,
        server.declaration.name,
      ),
      definition: definitionDigest({
        declaration: server.declaration,
        auth: server.signIn?.required ? 'oauth' : 'plain',
      }),
    };
    return {
      id,
      serverId: identity.serverId,
      name: server.catalog?.name ?? server.declaration.name,
      source: server.source ?? 'This machine',
      digest: identity.definition,
      trusted,
    };
  }

  async readScreens(
    id: string,
    ferretId?: string,
  ): Promise<{ readonly server: ScreenServer; readonly screens: readonly ScreenSource[] }> {
    const resolved = await this.#screenResolved(id, ferretId);
    const server = await this.#screenServer(resolved, id, true);
    const used = new Set<string>();
    // Read for a person's review alone, so its command is nobody else's.
    const spec = await this.#launchSpec(resolved, new Set(), used, {});
    const release = spec.transport === 'stdio' ? this.deps.allowCommand?.(spec.command) : undefined;
    try {
      const answer = await this.deps.probe.probe(
        { ...spec, purpose: 'screens' },
        AbortSignal.timeout(MCP_CHECK_TIMEOUT_MS),
      );
      const screens = answer.screens;
      if (screens === undefined) throw new Error('screens unavailable');
      for (const screen of screens) {
        for (const text of [screen.html, screen.name, screen.uri, ...screen.tools]) {
          if ((await this.deps.redactor.redact(text)) !== text || [...used].some(value => text.includes(value)))
            throw new McpInventoryRefusal(
              409,
              'mcp_screens_secret',
              'A screen contains a credential. None of its text is shown.',
            );
        }
      }
      return { server, screens };
    } catch (error) {
      if (error instanceof McpInventoryRefusal) throw error;
      throw new McpInventoryRefusal(
        409,
        'mcp_screens_unavailable',
        'Could not read this server’s screens within the review limits (16 screens, 2 MiB, 10 seconds). The text answer stays available.',
      );
    } finally {
      release?.();
    }
  }

  async #launchSpec(
    server: ResolvedMcpServer,
    missing: Set<string>,
    used: Set<string>,
    name: Readonly<Record<string, string>>,
  ): Promise<McpProbeSpec> {
    const declaration = server.declaration;
    if (server.scope !== 'project' || declaration?.transport !== 'stdio')
      return this.#spec(server, missing, used, name);
    const root = server.project?.root;
    if (root === undefined)
      throw new McpInventoryRefusal(409, 'mcp_screens_untrusted', 'This repository server has no launch origin.');
    const places = server.screenRepo?.places ?? (await this.deps.screenPlaces?.(root)) ?? [root];
    const entry = server.screenRepo ?? {
      name: declaration.name,
      server: {
        repo: { root, name: server.project?.name ?? 'Repository' },
        file: server.source ?? '',
        format: 'json' as const,
        declaration,
        digest: definitionDigest(declaration),
      },
      neutral: !isPlaceOnly(declaration, places),
      places,
    };
    if (!entry.neutral) return this.#spec(server, missing, used, name);
    const config = z
      .object({
        command: z.string(),
        args: z.array(z.string()),
        env: z.record(z.string(), z.string()),
        cwd: z.string(),
      })
      .parse(await repoEntry(entry, 'toml', this.deps.neutral, name));
    return { transport: 'stdio', ...config };
  }

  #nameOf(asker: string | undefined, terminal: string | undefined): Readonly<Record<string, string>> {
    if (asker !== undefined) return this.deps.commandName(asker);
    return terminal !== undefined && parseTerminalName(terminal) !== undefined ? { [TERMINAL_NAME_ENV]: terminal } : {};
  }

  /**
   * @param asker the ferret that asked, when one did: a start in the server's command is that ferret's.
   * @param terminal the one it was typed in, where no ferret is known: a start is of whoever holds it.
   */
  async check(id: string, sessionId?: string, asker?: string, terminal?: string): Promise<McpCheckResult> {
    const server = await this.deps.inventory.resolve(id, sessionId);
    const declaration = server.declaration;
    if (declaration === null)
      throw new McpInventoryRefusal(
        409,
        'mcp_check_builtin',
        `“${FERRETRY_TOOLS_SERVER}” is Ferretry’s own tools server: every ferret starts its own, so there is nothing to check from here.`,
      );
    const started = this.deps.now();
    const base = { id: server.id, name: declaration.name, transport: declaration.transport as McpTransport };
    const finish = (rest: Omit<McpCheckResult, 'id' | 'name' | 'transport' | 'elapsedMs' | 'checkedAt'>) => ({
      ...base,
      ...rest,
      elapsedMs: Math.max(0, Math.round(this.deps.now() - started)),
      checkedAt: new Date(this.deps.now()).toISOString(),
    });

    const blocked = blockedBy(server);
    if (declaration.transport === 'stdio' && blocked !== undefined)
      return finish({ outcome: 'not-approved', message: NOT_RUN[blocked] });

    const missing = new Set<string>();
    const used = new Set<string>();
    const opaque = new Set(await this.deps.opaqueVariables?.(server.runtimes[0]?.runtime));
    let spec: McpProbeSpec;
    try {
      spec = await this.#launchSpec(server, missing, used, this.#nameOf(asker, terminal));
    } catch (error) {
      if (
        !(error instanceof SecretsNotAvailable) &&
        !(error instanceof LaunchPartsRefusal) &&
        !(error instanceof McpInventoryRefusal)
      )
        throw error;
      return finish({ outcome: 'error', message: clip(error.message) });
    }
    const deadline = AbortSignal.timeout(MCP_CHECK_TIMEOUT_MS);
    const release = spec.transport === 'stdio' ? this.deps.allowCommand?.(spec.command) : undefined;
    // Scrubbed against the kernel's secrets AND every value this check filled in from the launch environment.
    const scrub = async (text: string): Promise<string> => {
      let scrubbed: string;
      try {
        scrubbed = await this.deps.redactor.redact(text);
      } catch {
        throw new McpScrubFailed();
      }
      for (const value of used) scrubbed = scrubbed.split(value).join('[redacted]');
      return scrubbed;
    };
    try {
      const probed = await this.deps.probe.probe(spec, deadline);
      let answer: McpProbeAnswer;
      try {
        answer = {
          ...(probed.serverName === undefined ? {} : { serverName: clip(await scrub(probed.serverName), 256) }),
          // Every name is a stranger's string: the ones shown are scrubbed first, the count is the server's own count.
          tools: [
            ...(await Promise.all(
              probed.tools.slice(0, MCP_CHECK_TOOL_NAMES).map(async tool => clip(await scrub(tool), 256)),
            )),
            ...probed.tools.slice(MCP_CHECK_TOOL_NAMES).map(() => ''),
          ],
        };
      } catch (error) {
        if (!(error instanceof McpScrubFailed)) throw error;
        return finish({
          outcome: 'error',
          message: 'It answered, but Ferretry could not scrub what it said, so none of it is shown.',
        });
      }
      const note =
        blocked === undefined
          ? undefined
          : `It answers, but ${blocked === 'pending' ? 'it is not approved in this project yet' : 'it is disabled in this project'}, so this ferret does not use it.`;
      return finish({
        outcome: 'connected',
        ...(answer.serverName === undefined ? {} : { serverName: answer.serverName }),
        toolCount: answer.tools.length,
        tools: answer.tools.slice(0, MCP_CHECK_TOOL_NAMES),
        ...(note === undefined ? {} : { message: note }),
      });
    } catch (error) {
      if (!(error instanceof McpProbeFailure)) throw error;
      const lead = FAILURE_LEAD[error.kind];
      const stored = [...missing].filter(name => opaque.has(name)).sort();
      // A command's child is handed the runtime's stored secrets as its own environment (`#sealed`), so the check DOES present
      // them there; what it cannot do is copy one into another variable or an argument, which is the one thing a `${NAME}` is.
      const heldWords =
        spec.transport === 'stdio'
          ? `Held in a stored secret, which a check hands the command only as its own environment, never copied into another value or an argument: `
          : `Held in a stored secret, which a check does not present: `;
      const unsetNames = [...missing].filter(name => !opaque.has(name)).sort();
      const unset =
        (unsetNames.length === 0 ? '' : ` Not set for this check: ${unsetNames.join(', ')}.`) +
        (stored.length === 0 ? '' : ` ${heldWords}${stored.join(', ')}.`);
      let detail = '';
      try {
        detail = error.message === '' ? '' : ` ${await scrub(error.message)}`;
      } catch (failure) {
        if (!(failure instanceof McpScrubFailed)) throw failure;
        detail = ' Ferretry could not scrub what it said, so none of it is shown.';
      }
      return finish({
        outcome: error.kind === 'unauthorized' ? 'needs-sign-in' : 'error',
        message: clip(`${lead}${detail}${unset}`),
      });
    } finally {
      release?.();
    }
  }

  /**
   * The command's environment, with every `${secret:NAME}` resolved for that one child by the Vault and never seen here
   * (use, never read). Plain values go as they are. A secret the Vault does not hold refuses the check, by NAME.
   */
  async #sealed(
    env: Readonly<Record<string, string>>,
    runtime: string | undefined,
  ): Promise<Readonly<Record<string, string>> | ChildEnvironment> {
    const named = Object.values(env).flatMap(value => secretReferencesIn(value));
    if (named.length === 0) return env;
    if (this.deps.sealEnvironment === undefined)
      throw new SecretsNotAvailable(
        `This server's environment names a secret (${[...new Set(named)].sort().join(', ')}), and a check cannot open secrets on this machine.`,
      );
    const sealed = await this.deps.sealEnvironment(env, runtime);
    if (!sealed.ok)
      throw new SecretsNotAvailable(
        `Not stored on this machine (or not one this server may use), so the command was not started: ${[...sealed.unknown].sort().join(', ')}. Store each with fy secret set NAME.`,
      );
    return sealed.env;
  }

  async #spec(
    server: ResolvedMcpServer,
    missing: Set<string>,
    used: Set<string>,
    name: Readonly<Record<string, string>>,
  ): Promise<McpProbeSpec> {
    const declaration = server.declaration;
    if (declaration === null) throw new Error('unreachable: the tools server is refused before this');
    const runtime = server.runtimes[0]?.runtime;
    const launch = await this.deps.launchEnvironment(runtime);
    const base = this.deps.baseEnvironment();
    // A variable bound to a secret is a REFERENCE here: it fills no `${VAR}` (that would put the reference text in an
    // argument); it only reaches the child, sealed, as its environment.
    const plainLaunch = plainOnly(launch);
    const environment = { ...base, ...plainLaunch };
    // Values the launch environment supplied: anything a server reflects of them is masked from the answer.
    for (const value of Object.values(plainLaunch)) if (value.length >= 8) used.add(value);
    if (declaration.transport === 'stdio') {
      const env = Object.fromEntries(
        Object.entries(declaration.env).map(([name, value]) => [name, expandVariables(value, environment, missing)]),
      );
      const full = { ...base, ...launch, ...env, ...name };
      return {
        transport: 'stdio',
        command: expandVariables(declaration.command, environment, missing),
        args: declaration.args.map(argument => expandVariables(argument, environment, missing)),
        env: await this.#sealed(full, runtime),
        ...(server.cwd === undefined ? {} : { cwd: server.cwd }),
      };
    }
    const url = expandVariables(declaration.url, environment, missing);
    const held =
      server.signIn === undefined ? undefined : await this.deps.credential(server.signIn.subject, declaration.url);
    // The held sign-in's token is never filled in here: a header the harness fills with it (`${VARIABLE}`, or
    // `<scheme> ${VARIABLE}`) is the Vault's to place instead.
    let credential: { secret: string; header: string; scheme?: string } | undefined;
    const filled: [string, string][] = [];
    for (const [name, value] of Object.entries(declaration.headers)) {
      const placed = held === undefined ? undefined : placementOf(value, held.variable);
      if (held !== undefined && placed !== undefined && credential === undefined)
        credential = {
          secret: held.secret,
          header: name,
          ...(placed.scheme === undefined ? {} : { scheme: placed.scheme }),
        };
      else filled.push([name, expandVariables(value, environment, missing)]);
    }
    const headers: Record<string, string> = Object.fromEntries(filled);
    // Every header value this check actually sends is masked from the answer, a literal one and a short one included.
    for (const value of Object.values(headers)) maskable(value, used);
    if (declaration.bearerVariable !== undefined) {
      if (held !== undefined && declaration.bearerVariable === held.variable)
        credential ??= { secret: held.secret, header: 'Authorization', scheme: 'Bearer' };
      else {
        const token = environment[declaration.bearerVariable];
        if (token === undefined) missing.add(declaration.bearerVariable);
        else {
          headers.Authorization = `Bearer ${token}`;
          maskable(token, used);
        }
      }
    }
    const hasAuthorization = Object.keys(headers).some(name => name.toLowerCase() === 'authorization');
    if (credential === undefined && !hasAuthorization && held !== undefined)
      credential = { secret: held.secret, header: 'Authorization', scheme: 'Bearer' };
    // The Vault refuses a request that already carries the credential's header, so it is never set twice.
    const clash =
      credential !== undefined &&
      Object.keys(headers).some(name => name.toLowerCase() === credential?.header.toLowerCase());
    return {
      transport: declaration.transport,
      url,
      headers,
      ...(credential === undefined || clash ? {} : { credential }),
    };
  }
}

/**
 * Registers what a header carries with the scrubber: the whole value and, past a scheme word (`Bearer abc`), the token
 * alone, whatever the length. An opaque secret reference is no value and is never registered.
 */
function maskable(value: string, used: Set<string>): void {
  if (value === '' || secretReferencesIn(value).length > 0) return;
  used.add(value);
  const space = value.indexOf(' ');
  if (space > 0 && space < value.length - 1) used.add(value.slice(space + 1));
}

/** `${VARIABLE}` or `<scheme> ${VARIABLE}` as a header's whole value: where a held sign-in's token goes. */
function placementOf(value: string, variable: string): { readonly scheme?: string } | undefined {
  const found = /^(?:(\S+) )?\$\{([A-Za-z_][A-Za-z0-9_]*)\}$/u.exec(value.trim());
  if (found === null || found[2] !== variable) return undefined;
  return found[1] === undefined ? {} : { scheme: found[1] };
}

/** For a project server: the approval that keeps the checking runtime from running it, if any. */
function blockedBy(server: ResolvedMcpServer): 'pending' | 'trust' | 'disabled' | undefined {
  if (server.scope !== 'project') return undefined;
  const approvals = server.runtimes.map(use => use.approval);
  if (approvals.includes('approved')) return undefined;
  if (server.runtimes.some(use => use.awaitingTrust === true)) return 'trust';
  if (approvals.includes('pending')) return 'pending';
  return approvals.length === 0 ? 'pending' : 'disabled';
}

/** The variables of `env` whose value names no secret. */
const plainOnly = (env: Readonly<Record<string, string>>): Readonly<Record<string, string>> =>
  Object.fromEntries(Object.entries(env).filter(([, value]) => secretReferencesIn(value).length === 0));

const clip = (text: string, max = 1000): string => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

/** The inherited variables a checked command may see: enough to find a program and a home, and no token. */
const BASE_VARIABLES = ['PATH', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'LANG', 'LC_ALL', 'TMPDIR', 'TERM'] as const;

export const mcpCheckBaseEnvironment = (
  environment: Readonly<Record<string, string | undefined>>,
): Readonly<Record<string, string>> =>
  Object.fromEntries(
    BASE_VARIABLES.flatMap(name => {
      const value = environment[name];
      return value === undefined ? [] : [[name, value]];
    }),
  );
