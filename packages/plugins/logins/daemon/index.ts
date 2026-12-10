/**
 * Logins' daemon half (§2.3): the AI provider sign-ins, API keys, proxies and endpoints ferrets spend.
 *
 * Each feature lives in its own file under `./features/` (`NN-<feature>.feature.ts`, listed by the generator into
 * `./generated/features.ts`) and wires the services it owns — the harness sign-in flows, the logins list with Check now
 * and Test, the provider presets, the model catalogs and the local-models read — over the kernel's ports, adding its own
 * routes, port members, hooks and provided ports. This file composes them and keeps what is shared by all: the context,
 * and the `logins` port each needer is handed. Nothing here holds a token: a harness writes its own sign-in into its own
 * store, and an environment login names its secrets as `${secret:NAME}` in a file.
 */
import { type DaemonHalf, implementDaemon, perNeeder } from '@ferretry/kernel/manifest';
import manifest from '../manifest.ts';
import { HOUSEKEEPING_WORKER_URL } from './adapters/credentials/housekeeping-client.ts';
import { loginFiles } from './lib/config.ts';
import { composeLogins } from './features/compose.ts';
import { loginsPortFor } from './features/spend-port.ts';
import type { LoginsContext, SharedLoginsApi } from './features/types.ts';
import features from './generated/features.ts';

type Half = DaemonHalf<typeof manifest>;

export { CODEX_PASSIVE_USAGE_JOB } from './features/25-codex-passive.feature.ts';

export function buildLoginsDaemon() {
  return implementDaemon(manifest, {
    // The sign-in read's thread: `fyd --check` starts and stops it, so a binary that did not carry it is seen at once.
    workers: { housekeeping: HOUSEKEEPING_WORKER_URL },
    build(context) {
      const { kernel } = context;
      const f: LoginsContext = {
        daemon: context,
        kernel,
        needs: context.needs,
        uses: context.uses,
        hooks: context.hooks,
        files: () => loginFiles(kernel.config),
        late: {},
      };
      const served = composeLogins(features, f);
      // Every member of the port is some feature's; the kernel's own check refuses a declared route, hook or port nobody serves.
      const shared = served.port as SharedLoginsApi;
      return {
        routes: served.routes as Half['routes'],
        provides: {
          ...served.provides,
          logins: perNeeder(loginsPortFor(f, shared)),
        } as Half['provides'],
        hooks: served.hooks as Half['hooks'],
      };
    },
  });
}

export default buildLoginsDaemon();
