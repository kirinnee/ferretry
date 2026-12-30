/**
 * WHERE THE PERSON'S OWN CLAUDE CODE ALREADY RUNS, and taking that over with one press (no React). The machine's scan says it ("Amazon
 * Bedrock", "profile acme"); taking it over is the ONE import every other page uses (`setup.import`), for that one tool. Nothing new is
 * stored here, and no value of a setting ever reaches this page: a name, a profile's name and whether a key is missing are all it gets.
 */
import type { PluginClient } from '@ferretry/kernel/manifest';
import { LoginListSchema, type LoginView } from '@ferretry/plugin-logins/contract';
import {
  AccountChangeRequestSchema,
  ProposalApplyRequestSchema,
  type RunsOn,
} from '@ferretry/plugin-runtimes/contract';
import { z } from 'zod';
import { lookAtScanAhead } from '../setup-flow/machine-scan.ts';

type Client = Pick<PluginClient, 'call'>;

/** The one tool whose own settings can name a provider. */
export const FOUND_TOOL = 'claude-code';

export type FoundSetup = RunsOn;

/** What the setup's own one scan found, or nothing. It asks the machine nothing itself; REJECTS where that scan gave no answer. */
export const findSetup = async (client: PluginClient): Promise<FoundSetup | undefined> => {
  const models = await lookAtScanAhead(client);
  if (models === null) throw new Error('This computer has not said yet what it runs on.');
  return models[FOUND_TOOL]?.runsOn;
};

/** "Your Claude runs on Amazon Bedrock" */
export const foundTitle = (found: FoundSetup): string => `Your Claude runs on ${found.name}`;

const sentence = (words: string): string => `${words.slice(0, 1).toUpperCase()}${words.slice(1)}.`;

/** What a press does, in one line; with a key that is missing, what has to be done instead. */
export const foundLine = (found: FoundSetup): string => {
  const which = found.detail === undefined ? '' : `${sentence(found.detail)} `;
  if (found.lacksKey === undefined) return `${which}Use it here: your settings and skills come along.`;
  return `${which}${
    found.lacksKey === 'command' ? 'A command gives it its key, and we do not copy that.' : 'We found no key for it.'
  } Enter the key yourself.`;
};

const StagedSchema = z.object({ id: z.string().min(1) });
/** The daemon's own words for an import that has nothing it does not already hold: it was taken over before. */
const NOTHING_NEW = /nothing new to import/iu;

const loginsOf = async (client: Client): Promise<readonly LoginView[]> =>
  LoginListSchema.parse(await client.call('GET /v1/logins', { quiet: true })).logins.filter(
    login => login.harness === FOUND_TOOL && login.store === 'environment',
  );

/** Takes it over and answers the login it became. A failure is one sentence of the machine's own. */
export async function takeSetup(client: Client, found: FoundSetup): Promise<string> {
  const before = new Set((await loginsOf(client)).map(login => login.id));
  try {
    const change = { kind: 'setup.import' as const, include: [FOUND_TOOL] };
    const staged = StagedSchema.parse(
      await client.call('POST /v1/runtimes/proposals', { body: AccountChangeRequestSchema.parse({ change }) }),
    );
    await client.call('POST /v1/runtimes/proposals/:proposalId/apply', {
      params: { proposalId: staged.id },
      body: ProposalApplyRequestSchema.parse({}),
    });
  } catch (cause) {
    if (!(cause instanceof Error && NOTHING_NEW.test(cause.message))) throw cause;
  }
  const logins = (await loginsOf(client)).filter(login => login.disabled === undefined);
  // Taken over before: the login an import names after the provider, whatever the person calls it since.
  const named = `claude-${found.preset ?? 'gateway'}`;
  const login =
    logins.find(each => !before.has(each.id)) ??
    logins.find(each => each.id === named || each.id.startsWith(`${named}-`));
  if (login === undefined) throw new Error('It is set up here already. You find it in Settings, under Logins.');
  return login.id;
}
