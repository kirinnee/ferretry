import { implementCli } from '@ferretry/kernel/manifest';
import manifest from '../manifest.ts';
import { remoteVerbs } from './machines.ts';

/**
 * Remotes (cli half): `fy remote list` and `fy remote revoke <machine>`. The worker program has its own binary (`fyw`).
 * Both verbs go through this machine's client, which is the owner's at the host: revoking asks unless `--yes`.
 */
export default implementCli(manifest, {
  build: ctx => ({ verbs: remoteVerbs({ client: ctx.client, io: ctx.io, nowMs: () => ctx.clock?.nowMs() }) }),
});
