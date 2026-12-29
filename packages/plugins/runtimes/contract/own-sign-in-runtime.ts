/**
 * THE RUNTIME OF A TOOL THAT WAS SIGNED IN FROM THE APP (Kiro), made once, so that a ferret can start on it at once.
 *
 * A login with a key gets its runtime by itself; a tool's own sign-in is no login record (its runtime's credential is the tool), so nobody
 * would make one. This is Runtimes' ONE create path (stage a `runtime.put`, apply exactly that change), and every refusal stays the
 * daemon's. The tool's own sign-in panel calls it, and so does the setup's Next: a phone may have thrown the panel away meanwhile.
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

interface OwnTool {
  readonly key: string;
  readonly label: string;
}
type Runtimes = z.infer<typeof RuntimesSchema>['runtimes'];

const readRuntimes = async (client: RuntimeMaker): Promise<Runtimes> =>
  RuntimesSchema.parse(await client.call('GET /v1/runtimes', { quiet: true })).runtimes;
const ownOf = (runtimes: Runtimes, tool: OwnTool): string | undefined =>
  runtimes.find(runtime => runtime.harness === tool.key && runtime.credential.id === tool.key)?.name;

/** Answers the runtime's name, made now or there already; throws what the machine refused with. */
export async function ensureOwnSignInRuntime(client: RuntimeMaker, tool: OwnTool): Promise<string> {
  const runtimes = await readRuntimes(client);
  const mine = ownOf(runtimes, tool);
  if (mine !== undefined) return mine;
  try {
    return await make(client, tool, runtimes);
  } catch (refusal) {
    // The panel and the setup's Next, or two devices, in the same second: the other one made it, so nothing was refused that matters.
    const made = ownOf(await readRuntimes(client).catch(() => []), tool);
    if (made !== undefined) return made;
    throw refusal;
  }
}

async function make(client: RuntimeMaker, tool: OwnTool, runtimes: Runtimes): Promise<string> {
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
