import { publishableArchive } from './archive.ts';
import type { SecretUseBoundary, SecretUseCommand, SecretUseResult } from '@ferretry/core-vault/contract';
import { type AccountId, type AccountList, type SignInSummary, placeKeys } from '../../../../contract/routes/index.ts';
import {
  DEFAULT_REGISTRY,
  type RegistryRunRequest,
  type RegistryRunResult,
  type RegistryTool,
} from '../../../../contract/registry-run.ts';
import type { AccountSwitch } from '../../../../contract/wire.ts';
import type { SignInChoicePort } from '../../../lib/sign-in-context.ts';
import { pickSignIn } from '../../../lib/sign-in-tool/pick.ts';
import type { RegistryAuthority } from './authority.ts';
import { npmrcText, npmTokenVariable } from './files.ts';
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
  close(): Promise<void>;
}
export interface RegistryRunDeps {
  readonly accounts: { listing(): Promise<Pick<AccountList, 'accounts' | 'signIns'>> };
  readonly choice: SignInChoicePort;
  readonly switchOf: (account: AccountId) => AccountSwitch | Promise<AccountSwitch>;
  readonly authority: Pick<RegistryAuthority, 'acquire'>;
  readonly token: (account: AccountId) => Promise<string>;
  readonly program: (tool: RegistryTool) => Promise<RegistryProgram | undefined>;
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
  }) => Promise<void>;
}
const refused = (why: string): RegistryRunResult => ({ status: 'refused', why });

/** The credential-bearing phase is a constrained npm use. No route or verb returns a credential. */
export class RegistryRunService {
  constructor(private readonly deps: RegistryRunDeps) {}

  async run(ferret: string, request: RegistryRunRequest): Promise<RegistryRunResult> {
    if (request.tool === 'docker')
      return refused(
        'Docker account runs are not supported yet: there is no authenticated credential-helper channel. Use your own signed-in Docker client in an owner terminal. npm account runs are available.',
      );
    const bad = refusedArgument(request.tool, request.args);
    if (bad !== undefined)
      return refused(
        `${bad} is not supported in the authenticated npm step. Use whoami, ping, or publish /absolute/prepared.tgz with --tag, --access, --json or --dry-run. Run npm pack and lifecycle hooks beforehand without the account token.`,
      );
    const registry = request.registry ?? DEFAULT_REGISTRY.npm;
    const picked = await this.#pick(ferret, registry);
    if (!('signIn' in picked)) return picked;
    const { signIn, label } = picked;
    const authorization = await this.deps.authority.acquire(ferret, signIn, label, registry);
    if (!('lease' in authorization)) return authorization;
    const program = await this.deps.program('npm');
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
          timeoutMs: request.timeoutMs ?? 120_000,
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
