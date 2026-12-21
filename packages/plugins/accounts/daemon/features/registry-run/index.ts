import { milliseconds } from '@ferretry/std';
import type { AccountList } from '../../../contract/routes/index.ts';
import type { AccountsContext, AccountsCore } from '../../accounts.ts';
import type { AuditSink } from '../../lib/local-ports.ts';
import type { JustInTimeGrants } from '../../lib/just-in-time/service.ts';
import { collect } from './adapters/child.ts';
import { locateProgram } from './adapters/program.ts';
import { RunNonces } from './lib/nonces.ts';
import { RegistryRunService } from './lib/service.ts';
import { registryRunRoutes } from './routes.ts';

/** The variables a registry child is passed on as they are: the docker socket and the state home the helper finds the daemon by. */
const PASS_ON = ['DOCKER_HOST', 'XDG_RUNTIME_DIR', 'FY_HOME', 'LANG', 'LC_ALL', 'TZ'] as const;

/** Composition of `fy account run npm|docker` (W3-3a): the service over the kernel's ports, and its two routes. */
export function buildRegistryRun(
  ctx: AccountsContext,
  core: AccountsCore,
  grants: JustInTimeGrants,
  audit: AuditSink,
  list: () => Promise<Pick<AccountList, 'accounts' | 'signIns'>>,
) {
  const { kernel } = ctx;
  const ports = {
    daemonPath: () => kernel.hostFacts.launchGuard().searchPath,
    which: (name: string, options: { readonly directories: readonly string[] }) => kernel.paths.which(name, options),
    stateHomeHolding: (path: string) => kernel.paths.stateHomeHolding(path),
    bindProgram: (path: string) => kernel.paths.bindProgram(path),
  };
  const service = new RegistryRunService({
    accounts: { listing: list },
    choice: core.choice,
    switchOf: core.switchOf,
    need: async (ferret, chain) => await grants.need(ferret, chain),
    token: async account => {
      if (core.vault === undefined) throw new Error('no vault');
      return await core.vault.fill(account, 'password', kernel.clock.nowMs());
    },
    program: async tool => await locateProgram(tool, ports),
    client: async () => (await locateProgram(kernel.identity.binaries.client, ports))?.path,
    folder: async () => await kernel.scratch.open(),
    spawn: async (program, args, options) =>
      await collect(
        () =>
          kernel.spawn.start(program, args, {
            env: options.env,
            cwd: options.cwd as never,
            sealed: true,
            inheritEnv: false,
            timeout: milliseconds(options.timeoutMs),
          }),
        options.started,
      ),
    nonces: new RunNonces(pid => {
      try {
        process.kill(pid, 0);
        return true;
      } catch {
        return false;
      }
    }),
    passThrough: () =>
      Object.fromEntries(PASS_ON.flatMap(name => (process.env[name] === undefined ? [] : [[name, process.env[name]]]))),
    mask: (text, token) => text.replaceAll(token, '[token]'),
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
        },
      });
    },
  });
  return { service, routes: registryRunRoutes(service) };
}
