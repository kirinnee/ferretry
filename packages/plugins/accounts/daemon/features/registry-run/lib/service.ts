import { publishableArchive } from './archive.ts';
import type { SecretUseBoundary, SecretUseCommand, SecretUseResult } from '@ferretry/core-vault/contract';
import type { BoundProgram, HelperChannel, HelperChannelSpec, HelperRefusal } from '@ferretry/kernel/contract';
import { type AccountId, type AccountList, type SignInSummary, placeKeys } from '../../../../contract/routes/index.ts';
import {
  DEFAULT_REGISTRY,
  DEFAULT_REGISTRY_RUN_MS,
  type RegistryRunRequest,
  type RegistryRunResult,
  type RegistryTool,
} from '../../../../contract/registry-run.ts';
import type { AccountSwitch } from '../../../../contract/wire.ts';
import type { SignInChoicePort } from '../../../lib/sign-in-context.ts';
import { pickSignIn } from '../../../lib/sign-in-tool/pick.ts';
import type { RegistryAuthority, RegistryLease } from './authority.ts';
import { dockerConfigText, dockerCredential, dockerServerKey } from './docker-files.ts';
import { npmrcText, npmTokenVariable } from './files.ts';
import { DOCKER_SIGN_IN_WORDS, type DockerSignInState } from '../../../../contract/docker-sign-in.ts';
import { refusedArgument } from './guard.ts';

export interface RegistryProgram {
  readonly path: string;
  readonly args: readonly string[];
  readonly searchPath: string;
  verify(): Promise<boolean>;
}
export interface RunFolder {
  readonly path: string;
  makeDirectory(rel: string, mode?: number): Promise<void>;
  writeFile(rel: string, data: string | Uint8Array, mode?: number): Promise<void>;
  symlink(rel: string, target: string): Promise<void>;
  readFile(rel: string): Promise<Uint8Array>;
  /** `rel` (or the folder) named through the daemon's own descriptor of it: what a child is given, never `path`. */
  anchored(rel?: string): string;
  close(): Promise<void>;
}
interface DockerDeps {
  /** `DOCKER_HOST`: the one local Engine socket this build runs against. */
  readonly engine: string;
  /** The product client binary name: the helper is `docker-credential-<client>` and `credHelpers` names `<client>`. */
  readonly client: string;
  /** The product client, bound by the kernel; it is the helper program the peer must be running. */
  readonly helper: () => Promise<BoundProgram | undefined>;
  /** The account's plain username, which docker sends with the token. */
  readonly username: (account: AccountId) => Promise<string>;
  readonly channel: (folder: RunFolder, spec: HelperChannelSpec) => Promise<HelperChannel>;
  /** Docker sign-in as the owner left it, read each time (never cached): anything but `on` makes nothing and refuses. */
  readonly enabled: () => DockerSignInState;
  /** Where a failure that must not change a run's answer is written, by CODE only (never a path, a name or a value). */
  readonly log?: (code: 'channel_close_failed') => void;
}

export interface RegistryRunDeps {
  /** Docker runs through a peer-attested helper channel; absent, every docker run is refused and nothing starts. */
  readonly docker?: DockerDeps;
  readonly accounts: { listing(): Promise<Pick<AccountList, 'accounts' | 'signIns'>> };
  readonly choice: SignInChoicePort;
  readonly switchOf: (account: AccountId) => AccountSwitch | Promise<AccountSwitch>;
  readonly authority: Pick<RegistryAuthority, 'acquire'>;
  readonly token: (account: AccountId) => Promise<string>;
  /** The program for a tool: found, refused with a sentence (nothing ran, no fallback), or not found. */
  readonly program: (tool: RegistryTool) => Promise<RegistryProgram | { readonly refusal: string } | undefined>;
  readonly archive: (absolute: string) => Promise<Uint8Array | undefined>;
  readonly transport: (registry: string) => string;
  readonly folder: () => Promise<RunFolder>;
  /** Vault's existing use executor: opaque child environment, bounded output and scoped redaction. */
  readonly use: (
    ferret: string,
    command: SecretUseCommand,
    boundary: SecretUseBoundary,
  ) => Promise<SecretUseResult | undefined>;
  readonly audit: (entry: {
    readonly ferret: string;
    readonly account: string;
    readonly tool: RegistryTool;
    readonly registry: string;
    readonly outcome: 'succeeded' | 'failed';
    /** Docker only: how many times the helper was given the credential (a count, never a value). */
    readonly deliveries?: number;
    /** Docker only: each reason CODE the channel refused with its running count (`parent:3`), first seen first, comma-joined. */
    readonly helperRefusals?: string;
  }) => Promise<void>;
}
const refused = (why: string): RegistryRunResult => ({ status: 'refused', why });

/** The credential-bearing phase is a constrained npm use. No route or verb returns a credential. */
export class RegistryRunService {
  constructor(private readonly deps: RegistryRunDeps) {}

  async run(ferret: string, request: RegistryRunRequest): Promise<RegistryRunResult> {
    const registry = request.registry ?? DEFAULT_REGISTRY[request.tool];
    if (request.tool === 'docker' && this.deps.docker === undefined)
      return refused(
        'Docker account runs are not available on this daemon: there is no authenticated credential-helper channel. Use your own signed-in Docker client in an owner terminal.',
      );
    const off = this.#dockerOff(request.tool);
    if (off !== undefined) return off;
    const bad = refusedArgument(request.tool, request.args, registry);
    if (bad !== undefined)
      return refused(
        request.tool === 'docker'
          ? `${bad} is not supported in the authenticated docker step. Use push <image> or pull <image> (--quiet; pull also --platform os/arch) for an image on ${registry}.`
          : `${bad} is not supported in the authenticated npm step. Use whoami, ping, or publish /absolute/prepared.tgz with --tag, --access, --json or --dry-run. Run npm pack and lifecycle hooks beforehand without the account token.`,
      );
    const picked = await this.#pick(ferret, registry);
    if (!('signIn' in picked)) return picked;
    const { signIn, label } = picked;
    const authorization = await this.deps.authority.acquire(ferret, signIn, label, registry);
    if (!('lease' in authorization)) return authorization;
    if (request.tool === 'docker')
      return await this.#runDocker(ferret, request, registry, signIn, label, authorization.lease);
    const program = await this.deps.program('npm');
    if (program !== undefined && 'refusal' in program) return refused(program.refusal);
    if (program === undefined) return refused('npm was not found in a trusted place on this machine, so nothing ran.');
    const folder = await this.deps.folder();
    let succeeded = false;
    try {
      await folder.makeDirectory('home', 0o700);
      let args = request.args;
      if (request.args[0] === 'publish') {
        const archive = await this.deps.archive(request.args[1] as string);
        if (archive === undefined || !publishableArchive(archive))
          return refused(
            'Publishing requires an ordinary npm-pack .tgz outside Ferretry’s private folders: at most 64 MiB compressed and 128 MiB unpacked, with no publishConfig, duplicate paths, links or PAX/GNU extensions. Remove publishConfig and run npm pack without the token first.',
          );
        await folder.writeFile('package.tgz', archive, 0o600);
        args = ['publish', `${folder.path}/package.tgz`, ...request.args.slice(2)];
      }
      await folder.writeFile('npmrc', npmrcText(registry, npmTokenVariable(0)), 0o600);
      await folder.writeFile('global-npmrc', '', 0o600);
      await folder.writeFile('transport.cjs', this.deps.transport(registry), 0o600);
      if (authorization.lease.registry !== registry || !(await authorization.lease.check()))
        return refused('The registry approval changed or ended, so nothing ran.');
      const token = await this.deps.token(signIn.account).catch(() => undefined);
      if (token === undefined || token === '' || token.includes('${secret'))
        return refused(`${label} has no usable registry token saved. Ask the owner to add one.`);
      const env = {
        PATH: program.searchPath,
        HOME: `${folder.path}/home`,
        NPM_CONFIG_USERCONFIG: `${folder.path}/npmrc`,
        NPM_CONFIG_GLOBALCONFIG: `${folder.path}/global-npmrc`,
        NPM_CONFIG_IGNORE_SCRIPTS: 'true',
        // npm retries unknown transport errors; a boundary refusal must surface immediately, without retry delays.
        NPM_CONFIG_FETCH_RETRIES: '0',
        NPM_CONFIG_REGISTRY: `https://${registry}/`,
        [npmTokenVariable(0)]: token,
      };
      const boundary: SecretUseBoundary = {
        program: program.path,
        secretVariables: [npmTokenVariable(0)],
        // The switch is re-read LAST before exec (program check first), so the only window left is this read to the spawn.
        verify: async () =>
          authorization.lease.registry === registry &&
          (await program.verify()) &&
          (await authorization.lease.check()) &&
          authorization.lease.holds(),
        holds: () => authorization.lease.registry === registry && authorization.lease.claim(),
      };
      const outcome = await this.deps.use(
        ferret,
        {
          command: [
            program.path,
            '--require',
            `${folder.path}/transport.cjs`,
            ...program.args,
            ...args,
            '--ignore-scripts=true',
            `--registry=https://${registry}/`,
          ],
          cwd: folder.path,
          secrets: [],
          env,
          timeoutMs: request.timeoutMs ?? DEFAULT_REGISTRY_RUN_MS.npm,
        },
        boundary,
      );
      if (outcome === undefined) return refused('The Vault could not authorize this registry use, so nothing ran.');
      succeeded = outcome.outcome === 'exited' && outcome.exitCode === 0;
      return {
        status: 'ran',
        outcome: outcome.outcome,
        ...(outcome.exitCode === undefined ? {} : { exitCode: outcome.exitCode }),
        stdout: outcome.stdout,
        stderr: succeeded
          ? outcome.stderr
          : `${outcome.stderr}\nThis registry step does not retry network requests. Try again if the failure was transient.\n`,
        truncated: outcome.truncated,
        account: label,
      };
    } catch {
      return refused('The registry use could not be completed. No credential or internal error is returned.');
    } finally {
      await folder.close().catch(() => undefined);
      await this.deps
        .audit({
          ferret,
          account: signIn.account,
          tool: request.tool,
          registry,
          outcome: succeeded ? 'succeeded' : 'failed',
        })
        .catch(() => undefined);
    }
  }

  /**
   * `docker push|pull`: the token never enters docker's environment. Docker is started with a config that names ONE helper
   * for ONE registry, and the daemon answers that helper over a peer-attested channel (kernel `helperChannel`: this user's,
   * a child of THIS docker, running the bound client, no loader variable, asking `get` for this registry, under the
   * delivery cap). The approval is checked again at the start of each delivery; revoking or stopping the ferret wins.
   */
  async #runDocker(
    ferret: string,
    request: RegistryRunRequest,
    registry: string,
    signIn: SignInSummary,
    label: string,
    lease: RegistryLease,
  ): Promise<RegistryRunResult> {
    const docker = this.deps.docker as DockerDeps;
    const program = await this.deps.program('docker');
    if (program !== undefined && 'refusal' in program) return refused(program.refusal);
    if (program === undefined)
      return refused('docker was not found in a trusted place on this machine, so nothing ran.');
    const helper = await docker.helper();
    if (helper === undefined)
      return refused('The product client was not found in a trusted place on this machine, so nothing ran.');
    const folder = await this.deps.folder();
    const refusals = new Map<HelperRefusal, number>();
    let deliveries = 0;
    let succeeded = false;
    let channel: HelperChannel | undefined;
    let ended = false;
    try {
      for (const directory of ['home', 'bin', 'docker-config']) await folder.makeDirectory(directory, 0o700);
      const config = dockerConfigText(registry, docker.client);
      if (lease.registry !== registry || !(await lease.check()))
        return refused('The registry approval changed or ended, so nothing ran.');
      const token = await this.deps.token(signIn.account).catch(() => undefined);
      const username = await docker.username(signIn.account).catch(() => undefined);
      if (token === undefined || token === '' || token.includes('${secret'))
        return refused(`${label} has no usable registry token saved. Ask the owner to add one.`);
      if (username === undefined || username === '')
        return refused(`${label} has no username saved, and Docker sends one with the token. Ask the owner to add it.`);
      // Every name has an EXACT value (a name without one would accept anything): the socket is the folder's own `h.sock`, named
      // through the daemon's descriptor like every other path docker is given.
      const socketPath = folder.anchored('h.sock');
      // ONE record is both what docker is started with and what the channel is told: a name without a value cannot exist here,
      // and a name in one and not the other cannot either.
      const dockerEnvironment: Readonly<Record<string, string>> = {
        PATH: folder.anchored('bin'),
        HOME: folder.anchored('home'),
        DOCKER_CONFIG: folder.anchored('docker-config'),
        DOCKER_HOST: docker.engine,
        FY_HELPER_SOCKET: socketPath,
      };
      const timeoutMs = request.timeoutMs ?? DEFAULT_REGISTRY_RUN_MS.docker;
      const opened = await docker.channel(folder, {
        helper,
        server: dockerServerKey(registry),
        maxDeliveries: 4,
        deadlineMs: timeoutMs + 5_000,
        // The exact argument list and the only names docker's environment may hold: anything else is refused by the kernel.
        arguments: [`docker-credential-${docker.client}`, 'get'],
        environment: Object.entries(dockerEnvironment).map(([name, value]) => ({ name, value })),
        refused: (reason, count) => void refusals.set(reason, count),
      });
      channel = opened;
      if (opened.path !== socketPath)
        return refused('The helper channel is not where this run expects it, so nothing ran.');
      opened.serve(async () => {
        // The approval is read again right before each delivery; a revoke or a ferret stop is "not found" to docker.
        if (
          ended ||
          docker.enabled() !== 'on' ||
          lease.registry !== registry ||
          !(await lease.check()) ||
          !lease.holds()
        )
          return undefined;
        deliveries += 1;
        return new TextEncoder().encode(dockerCredential(registry, username, token));
      });
      // The helper entry is a link whose text is EXACTLY the channel's own read-only descriptor of the bound client (the seal refuses any other).
      const entry = `bin/docker-credential-${docker.client}`;
      await folder.symlink(entry, opened.program);
      // The last write is done: the kernel makes the sealed in-memory config.json and its link itself, records the folder, checks
      // what is there and waits out the clock tick. Docker starts only after. HOME is sealed too: docker writes nothing there.
      await opened.seal({
        directories: ['bin', 'docker-config', 'home'],
        helper: entry,
        files: [{ rel: 'docker-config/config.json', bytes: new TextEncoder().encode(config) }],
      });
      const boundary: SecretUseBoundary = {
        program: program.path,
        // The token is in no variable: docker gets it from the helper, and its output is masked all the same.
        secretVariables: [],
        masks: [token],
        started: child => opened.parent(child),
        verify: async () =>
          docker.enabled() === 'on' &&
          lease.registry === registry &&
          (await program.verify()) &&
          (await helper.verify()) &&
          (await lease.check()) &&
          lease.holds(),
        holds: () => lease.registry === registry && lease.claim(),
      };
      const outcome = await this.deps.use(
        ferret,
        {
          command: [program.path, ...program.args, ...request.args],
          cwd: folder.anchored(),
          secrets: [],
          env: dockerEnvironment,
          timeoutMs,
        },
        boundary,
      );
      if (outcome === undefined) return refused('The Vault could not authorize this registry use, so nothing ran.');
      succeeded = outcome.outcome === 'exited' && outcome.exitCode === 0;
      return {
        status: 'ran',
        outcome: outcome.outcome,
        ...(outcome.exitCode === undefined ? {} : { exitCode: outcome.exitCode }),
        stdout: outcome.stdout,
        // The kernel refused the helper because docker's environment held a name nobody gave it: say so in plain words, so the
        // ferret and the person do not read a bare "credentials not found" (the check itself is not loosened).
        stderr: refusals.has('environment')
          ? `${outcome.stderr}${outcome.stderr === '' || outcome.stderr.endsWith('\n') ? '' : '\n'}${DOCKER_SIGN_IN_WORDS.refusedAddsSettings}\n`
          : outcome.stderr,
        truncated: outcome.truncated,
        account: label,
      };
    } catch {
      return refused('The registry use could not be completed. No credential or internal error is returned.');
    } finally {
      // From here no delivery is made, whatever asks (a run that timed out, or is over).
      ended = true;
      // A close that rejects (the socket file could not be removed, after every descriptor was closed) never hides or replaces
      // docker's own result and never skips the folder below: it is written to the log by code.
      await channel?.close().catch(() => docker.log?.('channel_close_failed'));
      await folder.close().catch(() => undefined);
      await this.deps
        .audit({
          ferret,
          account: signIn.account,
          tool: request.tool,
          registry,
          outcome: succeeded ? 'succeeded' : 'failed',
          deliveries,
          ...(refusals.size === 0
            ? {}
            : { helperRefusals: [...refusals].map(([code, count]) => `${code}:${String(count)}`).join(',') }),
        })
        .catch(() => undefined);
    }
  }

  /** The refusal while docker sign-in is not on (checked before anything is made), or none. */
  #dockerOff(tool: RegistryTool): RegistryRunResult | undefined {
    if (tool !== 'docker') return undefined;
    const state = this.deps.docker?.enabled() ?? 'off';
    if (state === 'on') return undefined;
    return refused(state === 'linux-only' ? DOCKER_SIGN_IN_WORDS.refusedLinuxOnly : DOCKER_SIGN_IN_WORDS.refusedOff);
  }

  async #pick(ferret: string, registry: string): Promise<{ signIn: SignInSummary; label: string } | RegistryRunResult> {
    const list = await this.deps.accounts.listing();
    const apiKeys = new Set(list.accounts.filter(each => each.kind === 'api-key').map(each => each.id));
    const matched = list.signIns.filter(
      each =>
        apiKeys.has(each.account) &&
        each.method.kind === 'password' &&
        each.via === undefined &&
        each.place.kind === 'site' &&
        placeKeys(each.place).includes(registry),
    );
    // The switch is read once per account up front; the pick itself stays pure.
    const switches = new Map(
      await Promise.all(
        [...new Set(matched.map(each => each.account))].map(
          async account => [account, await this.deps.switchOf(account)] as const,
        ),
      ),
    );
    const picked = pickSignIn({
      key: registry,
      matched,
      list,
      context: await this.deps.choice.of(ferret),
      switchOf: account => switches.get(account) ?? 'ask-first',
      place: registry,
    });
    if (!picked.ok) return refused(picked.why);
    return {
      signIn: picked.signIn,
      label: list.accounts.find(each => each.id === picked.signIn.account)?.label ?? picked.signIn.account,
    };
  }
}
