import { serveEndpoints } from '@ferretry/kernel/manifest';
import { type SessionAttachTarget, TerminalsEndpoints } from '../../../../contract/index.ts';
import { type FerretDirectory, paneFerret } from './ferret-path.ts';
import { restate } from './refusals.ts';
import { rowsOf } from './rows.ts';

/** The daemon-authoritative attach proof. */
export interface SessionAttachSubsystem {
  resolve(sessionId: string): Promise<SessionAttachTarget>;
}

/**
 * `GET /v1/ferrets/:ferretId/attach` — the only route that reveals a host tmux address.
 *
 * An operator credential and privileged arrival are both required (the manifest's descriptor): this hands a human
 * an interactive terminal, and the path is meaningful only on the machine whose daemon proved the process identity.
 * `noStore` because the proof is short-lived — a resume replaces the pane and invalidates it immediately.
 */
export function attachRoutes(attach: SessionAttachSubsystem, ferrets: FerretDirectory) {
  return serveEndpoints(
    rowsOf(TerminalsEndpoints, 'attach'),
    {
      attach: async ({ params }) => {
        await paneFerret(ferrets, params.ferretId);
        return await attach.resolve(params.ferretId);
      },
    },
    restate,
  );
}
