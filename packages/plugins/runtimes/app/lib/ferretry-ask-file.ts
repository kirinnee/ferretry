/**
 * How the questions of Ferretry Free and Ferretry Strict are met (Settings › Agents), through the file that holds it
 * (`contract/ferretry-ask-file.ts` owns the reading and the edit). The routes are the kernel's; the daemon refuses a file
 * that moved, and holds an edit that asks less until the owner confirms it.
 */

import {
  FERRETRY_ASK_FILE,
  type FerretryAgent,
  type FerretryAsk,
  type FerretryAsks,
  ferretryAsksOf,
  withFerretryAsk,
} from '../../contract/index.ts';
import type { RuntimesClient } from './client.ts';
import { alreadySaid, noSuchFile, readConfigFile, writeConfigFile } from './config-files.ts';

/** `off`: the Ferretry agents are switched off here. `broken`: the file cannot be read as a choice. */
export type FerretryAskView =
  | 'off'
  | 'broken'
  | { readonly asks: FerretryAsks /** The file on disk waits for the owner. */; readonly held: boolean };

export async function readFerretryAsks(client: RuntimesClient): Promise<FerretryAskView> {
  try {
    const file = await readConfigFile(client, FERRETRY_ASK_FILE);
    const asks = ferretryAsksOf(file.text);
    return asks === null ? 'broken' : { asks, held: file.state === 'pending' };
  } catch (error) {
    if (noSuchFile(error)) return 'off';
    throw error;
  }
}

/** Sets the word for one of the two against the etag the file was read at. */
export async function saveFerretryAsk(
  client: RuntimesClient,
  agent: FerretryAgent,
  way: FerretryAsk,
): Promise<'applied' | 'broken' | 'held'> {
  const file = await readConfigFile(client, FERRETRY_ASK_FILE);
  const edited = withFerretryAsk(file.text, agent, way);
  if (edited === null) return 'broken';
  if (edited === file.text) return alreadySaid(file);
  const written = await writeConfigFile(client, FERRETRY_ASK_FILE, edited, file.etag);
  return written.outcome === 'pending' ? 'held' : 'applied';
}
