/**
 * THE RUNTIME OF A TOOL THAT WAS SIGNED IN FROM THE APP (Kiro), made once, so that a ferret can start on it at once.
 *
 * A login with a key gets its runtime by itself; a tool's own sign-in is no login record (its runtime's credential is the tool), so nobody
 * would make one. This is Runtimes' ONE create path (stage a `runtime.put`, apply exactly that change), and every refusal stays the
 * daemon's. The tool's own sign-in card calls it, and so does the setup's Next: a phone may have thrown the card away meanwhile.
 */
import { z } from 'zod';
import { AccountChangeRequestSchema, ProposalApplyRequestSchema } from './wire/index.ts';

/** The plain profile: nothing of anybody's setup is copied in. */
const PROFILE = 'plain';

const RuntimesSchema = z.object({
  runtimes: z.array(z.object({ name: z.string(), harness: z.string(), credential: z.object({ id: z.string() }) })),
});
const ProfilesSchema = z.object({ profiles: z.array(z.object({ name: z.string() })) });
const StagedSchema = z.object({ id: z.string().min(1) });
const OutcomeSchema = z.object({ outcome: z.string(), apply: z.object({ outcome: z.string() }).optional() });

/** One machine's client, as the app half holds it. */
export interface RuntimeMaker {
  call(
    route: string,
    options?: {
      readonly quiet?: boolean;
      readonly params?: Readonly<Record<string, string>>;
      readonly body?: unknown;
    },
  ): Promise<unknown>;
}

/** Answers the runtime's name, made now or there already; throws what the machine refused with. */
export async function ensureOwnSignInRuntime(
  client: RuntimeMaker,
  tool: { readonly key: string; readonly label: string },
): Promise<string> {
  const { runtimes } = RuntimesSchema.parse(await client.call('GET /v1/runtimes', { quiet: true }));
  const mine = runtimes.find(runtime => runtime.harness === tool.key && runtime.credential.id === tool.key);
  if (mine !== undefined) return mine.name;
  const { profiles } = ProfilesSchema.parse(await client.call('GET /v1/runtimes/profiles', { quiet: true }));
  // The name of a runtime a key login made stays that one's: this one is told apart by a number, as Runtimes' own form does.
  const taken = new Set(runtimes.map(runtime => runtime.name));
  let name = tool.key;
  for (let next = 2; taken.has(name); next += 1) name = `${tool.key}-${next}`;
  const change = {
    kind: 'runtime.put' as const,
    name,
    credential: tool.key,
    profile: PROFILE,
    ...(profiles.some(profile => profile.name === PROFILE) ? {} : { createPlainProfile: true as const }),
    harness: tool.key,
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
  throw new Error(`The ${tool.label} runtime could not be made. Add it in Settings, Runtimes.`);
}
