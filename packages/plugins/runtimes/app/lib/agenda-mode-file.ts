/**
 * "Agenda mode for new ferrets" (Settings › Agents) THROUGH THE FILE THAT HOLDS IT, `agenda.yaml`
 * (`contract/agenda-mode-file.ts` says why and owns the reading and the edit): like What agents may control and Keep in
 * sync, the page reads and writes the owner's file, so Save is never a `machine.settings` change Runtimes would refuse.
 * The routes are the kernel's (`GET`/`PUT /v1/config/file`); the etag travels in the body and the daemon refuses a file
 * that moved.
 */

import { AGENDA_FILE, agendaModeOf, withAgendaMode } from '../../contract/index.ts';
import type { RuntimesClient } from './client.ts';
import { readConfigFile, writeConfigFile } from './config-files.ts';

/** What `agenda.yaml` says now; `null` when it cannot be read. */
export async function readAgendaMode(client: RuntimesClient): Promise<boolean | null> {
  return agendaModeOf((await readConfigFile(client, AGENDA_FILE)).text);
}

export type AgendaModeSave = 'applied' | 'broken' | 'held';

/** Sets the switch against the etag the file was read at. */
export async function saveAgendaMode(client: RuntimesClient, on: boolean): Promise<AgendaModeSave> {
  const file = await readConfigFile(client, AGENDA_FILE);
  const edited = withAgendaMode(file.text, on);
  if (edited === null) return 'broken';
  if (edited === file.text) return 'applied';
  const written = await writeConfigFile(client, AGENDA_FILE, edited, file.etag);
  return written.outcome === 'pending' ? 'held' : 'applied';
}
