/**
 * A KIRO RUNTIME ON THIS COMPUTER'S OWN SIGN-IN, made once a person has signed in, so that a Kiro ferret can start at once.
 *
 * A login with a key gets its runtime from Runtimes by itself; a tool's own sign-in is no login record, so nobody would make one. This
 * uses Runtimes' ONE create path (stage a `runtime.put`, apply exactly that change) and leaves every refusal to it. Nothing is made twice.
 */
import type { PluginClient } from '@ferretry/kernel/manifest';
import { AccountChangeRequestSchema, ProposalApplyRequestSchema } from '@ferretry/plugin-runtimes/contract';
import { z } from 'zod';
import { KIRO } from '../../contract/index.ts';

/** The plain profile: nothing of anybody's setup is copied in. */
const PROFILE = 'plain';

const RuntimesSchema = z.object({
  runtimes: z.array(z.object({ name: z.string(), harness: z.string(), credential: z.object({ id: z.string() }) })),
});
const ProfilesSchema = z.object({ profiles: z.array(z.object({ name: z.string() })) });
const StagedSchema = z.object({ id: z.string().min(1) });
const OutcomeSchema = z.object({ outcome: z.string(), apply: z.object({ outcome: z.string() }).optional() });

/** Answers the runtime's name, made now or there already; throws what the machine refused with. */
export async function ensureKiroRuntime(client: Pick<PluginClient, 'call'>): Promise<string> {
  const { runtimes } = RuntimesSchema.parse(await client.call('GET /v1/runtimes', { quiet: true }));
  const mine = runtimes.find(runtime => runtime.harness === KIRO && runtime.credential.id === KIRO);
  if (mine !== undefined) return mine.name;
  const { profiles } = ProfilesSchema.parse(await client.call('GET /v1/runtimes/profiles', { quiet: true }));
  // The name of a runtime a key login made stays that one's: this one is told apart by a number, as Runtimes' own form does.
  const taken = new Set(runtimes.map(runtime => runtime.name));
  let name = KIRO;
  for (let next = 2; taken.has(name); next += 1) name = `${KIRO}-${next}`;
  const change = {
    kind: 'runtime.put' as const,
    name,
    credential: KIRO,
    profile: PROFILE,
    ...(profiles.some(profile => profile.name === PROFILE) ? {} : { createPlainProfile: true as const }),
    harness: KIRO,
    create: true,
  };
  const staged = StagedSchema.parse(
    await client.call('POST /v1/runtimes/proposals', { body: AccountChangeRequestSchema.parse({ change }) }),
  );
  const outcome = OutcomeSchema.parse(
    await client.call('POST /v1/runtimes/proposals/:proposalId/apply', {
      params: { proposalId: staged.id },
      body: ProposalApplyRequestSchema.parse({}),
    }),
  );
  if (outcome.outcome === 'executed' || (outcome.outcome === 'applied' && outcome.apply?.outcome === 'committed'))
    return name;
  throw new Error('The Kiro runtime could not be made. Add it in Settings, Runtimes.');
}
