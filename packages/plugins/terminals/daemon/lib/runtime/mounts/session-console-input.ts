import { serveEndpoints } from '@ferretry/kernel/manifest';
import { TerminalsEndpoints } from '../../../../contract/index.ts';
import { type FerretDirectory, paneFerret } from './ferret-path.ts';
import { restate } from './refusals.ts';
import { rowsOf } from './rows.ts';

/** Typing into one ferret's own pane; the pane is proved the way an attach proves it. */
export interface SessionConsoleSubsystem {
  write(sessionId: string, bytes: Uint8Array): Promise<number>;
}

/**
 * `POST /v1/ferrets/:ferretId/console/input` — the Console, typeable from wherever the reader is.
 *
 * GOVERNED EXACTLY AS A TERMINAL IS, because it is one: `terminal.use`, at the `operator` minimum (the manifest's
 * descriptor). UNLIKE `/attach` it reveals nothing about the host: no socket path, no pane id, no pid. The answer
 * is a byte count. Audited as `terminal.input` (`detail.mode: 'console'`) by the descriptor, folded per window, and
 * never with what was typed (G30).
 */
export function consoleInputRoutes(pane: SessionConsoleSubsystem, ferrets: FerretDirectory) {
  return serveEndpoints(
    rowsOf(TerminalsEndpoints, 'consoleInput'),
    {
      consoleInput: async ({ params, body }) => {
        await paneFerret(ferrets, params.ferretId);
        return { written: await pane.write(params.ferretId, new TextEncoder().encode(body.data)) };
      },
    },
    restate,
  );
}
