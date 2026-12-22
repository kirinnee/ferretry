import { readArchive } from './adapters/archive.ts';
import { npmTransportGuard } from './adapters/transport.ts';
import type { FerretId, PathsPort, ScratchDirectory } from '@ferretry/kernel/contract';
import type { AccountList } from '../../../contract/routes/index.ts';
import type { AccountsContext, AccountsCore } from '../../accounts.ts';
import { stampedProjectOfFerret } from '../../adapters/pending-reads.ts';
import type { AuditSink } from '../../lib/local-ports.ts';
import type { JustInTimeGrants } from '../../lib/just-in-time/service.ts';
import type { SignInRuleService } from '../../lib/sign-in-rules/service.ts';
import { locateProgram } from './adapters/program.ts';
import { RegistryAuthority } from './lib/authority.ts';
import { RegistryRunService } from './lib/service.ts';
import { registryRunRoutes } from './routes.ts';

/** `DOCKER_HOST` for every docker run: the local Engine socket only. */
const DOCKER_ENGINE = 'unix:///var/run/docker.sock';

/** Compose the npm policy over Vault's one use executor. Docker stays refused until its helper channel is attested. */
export function buildRegistryRun(
  ctx: AccountsContext,
  core: AccountsCore,
  grants: JustInTimeGrants,
  rules: SignInRuleService,
  audit: AuditSink,
  list: () => Promise<Pick<AccountList, 'accounts' | 'signIns'>>,
) {
  const { kernel } = ctx;
  const ports = {
    daemonPath: () => kernel.hostFacts.launchGuard().searchPath,
    which: (name: string, options: { readonly directories: readonly string[] }) => kernel.paths.which(name, options),
    stateHomeHolding: (path: string) => kernel.paths.stateHomeHolding(path),
    bindProgram: (path: string, options?: Parameters<PathsPort['bindProgram']>[1]) =>
      kernel.paths.bindProgram(path, options),
  };
  const service = new RegistryRunService({
    accounts: { listing: list },
    choice: core.choice,
    switchOf: core.switchOf,
    authority: new RegistryAuthority({
      grants,
      rules,
      switchOf: core.switchOf,
      projectOf: async ferret => await stampedProjectOfFerret(ctx.uses.ferrets, ferret),
      listing: list,
      now: () => kernel.clock.nowMs(),
    }),
    token: async account => {
      if (core.vault === undefined) throw new Error('no vault');
      return await core.vault.fill(account, 'password', kernel.clock.nowMs());
    },
    program: async tool => await locateProgram(tool, ports),
    archive: async absolute => await readArchive(kernel.roots, absolute),
    transport: npmTransportGuard,
    folder: async () => await kernel.scratch.open(),
    docker: {
      // The one Engine this build runs against (decision D3): the local socket, never a TCP, SSH or context address.
      engine: DOCKER_ENGINE,
      client: kernel.identity.binaries.client,
      helper: async () => {
        const client = await ports.which(kernel.identity.binaries.client, {
          directories: (ports.daemonPath() ?? '').split(':').filter(folder => folder.startsWith('/')),
        });
        if (client === undefined || !client.startsWith('/') || (await ports.stateHomeHolding(client)) !== undefined)
          return undefined;
        return await ports.bindProgram(client);
      },
      username: async account => {
        if (core.vault === undefined) throw new Error('no vault');
        return await core.vault.fill(account, 'username', kernel.clock.nowMs());
      },
      channel: async (folder, spec) => await kernel.helperChannel.open(folder as ScratchDirectory, spec),
    },
    use: async (ferret, command, boundary) => {
      const result = await ctx.needs.vault.run(command, ferret as FerretId, boundary);
      return result.ok ? result.value : undefined;
    },
    audit: async entry => {
      await audit.record({
        event: 'agent.tool',
        actor: { kind: 'host' },
        cause: 'daemon',
        subject: 'account run',
        outcome: entry.outcome,
        detail: {
          session: entry.ferret.slice(0, 64),
          account: entry.account,
          tool: entry.tool,
          registry: entry.registry,
          ...(entry.deliveries === undefined ? {} : { deliveries: entry.deliveries }),
          ...(entry.helperRefusals === undefined ? {} : { helperRefusals: entry.helperRefusals }),
        },
      });
    },
  });
  return { service, routes: registryRunRoutes(service) };
}
