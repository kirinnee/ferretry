import type { SecretName } from '@ferretry/core-vault/contract';
import { milliseconds } from '@ferretry/std';
import { LOGINS_CONFIG } from '../../../contract/index.ts';
import { spawnSetupToken } from './pty-child.ts';
import { loginFiles } from '../../lib/config.ts';
import type { LocatedProgram } from '../../lib/shared/located-program.ts';
import type { LoginsDaemonContext } from '../../lib/health/index.ts';
import { tokenRoutes } from '../../lib/token-login/routes.ts';
import { TokenLoginService } from '../../lib/token-login/service.ts';

/**
 * The routes of the Claude 1-year token login (`POST /v1/logins/:loginId/token/start` and `.../token/code`). The service
 * is built once here over the kernel's own ports: its spawn, the Vault's `put` (the token's only destination), the
 * config writer and the clock. One flow at a time; every flow ends with the daemon.
 */
export function tokenLoginRoutes(context: LoginsDaemonContext, locate: () => Promise<LocatedProgram>) {
  const { needs, kernel } = context;
  const { clock, config, lifecycle, log } = kernel;
  const service = new TokenLoginService({
    spawn: spawnSetupToken(kernel.spawn, kernel.roots.root('credentials')),
    locate,
    putSecret: async (name, value) => {
      await needs.vault.put(name as SecretName, value);
    },
    existing: loginId => {
      const file = loginFiles(config).get(loginId);
      return file === undefined
        ? undefined
        : { harness: file.harness, ...(file.token === undefined ? {} : { token: file.token }) };
    },
    writeLogin: async (loginId, patch) => {
      const outcome = await config.writeAsCaller(
        LOGINS_CONFIG,
        loginId,
        { patch },
        { ifMatch: await config.etag(LOGINS_CONFIG, loginId) },
      );
      return outcome.kind === 'written'
        ? 'written'
        : outcome.kind === 'held'
          ? 'held'
          : outcome.kind === 'conflict'
            ? 'conflict'
            : 'refused';
    },
    now: () => clock.nowMs(),
    after: (ms, run) => clock.after(milliseconds(ms), run),
    // Ids and counts only: never a link, a code or a token.
    note: (loginId, what, detail) => {
      log.info(`token login ${what}`, { loginId, ...(detail ?? {}) });
    },
  });
  lifecycle.onStop(() => {
    service.shutdown();
  });
  return tokenRoutes(service);
}
