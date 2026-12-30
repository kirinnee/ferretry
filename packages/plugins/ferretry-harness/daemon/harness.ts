import type { KernelPorts, RedactionScope } from '@ferretry/kernel/contract';
import {
  LaunchRefusal,
  type Harness,
  type HarnessInstall,
  type HarnessMissing,
  type HarnessRuntimeModels,
  type LaunchSpec,
  type Runner,
  type RunSpec,
  type TailFileHarness,
  type TranscriptEntry,
} from '@ferretry/core-ferrets/contract';
import {
  acpDirectSwitch,
  acpTailFile,
  FERRETRY_ACP_RECORDS,
  type AcpApi,
  type AcpRecord,
} from '@ferretry/plugin-acp/contract';
import { milliseconds, ok, type JsonValue } from '@ferretry/std';
import {
  FERRETRY_HARNESS_NOT_OFFERED,
  FERRETRY_HARNESS_OFFERED,
  HARNESS_KEYS,
  SUBSCRIPTION_REFUSAL,
  type AgentMode,
  type ProviderPlan,
} from '../contract/index.ts';
import { agentCommand, SETTABLE_NAMES } from './lib/environment.ts';
import { FERRETRY_FACTS, ferretryHomes } from './lib/home.ts';
import { mcpServers } from './lib/mcp.ts';
import { CHOICE, FERRETRY_EFFORTS, modelsFromLogin } from './lib/models.ts';
import { stampOf, transcriptEntries, transcriptTail, transcriptUsage } from './lib/transcript.ts';

const POLL = milliseconds(1000);

/** The records one read of the transcript holds: the runner keeps them in a bounded tail, so this is its whole window. */
const WINDOW = 5000;

/** What looking up a login's provider plan came to: the plan, or the one sentence a person reads. */
export type PlanAnswer =
  | { readonly ok: true; readonly plan: ProviderPlan }
  | { readonly ok: false; readonly reason: string };

export interface HarnessDeps {
  readonly kernel: KernelPorts;
  readonly mode: AgentMode;
  readonly acp: () => AcpApi | undefined;
  /** `LoginsApi.providerPlan`, names only; a login it cannot plan is a sentence. */
  readonly plan: (login: string) => Promise<PlanAnswer>;
  /** The model ids the login's provider listed (ids only), and the preset's default. */
  readonly modelIds: (login: string) => Promise<{ readonly ids: readonly string[]; readonly defaultModel?: string }>;
  /** The absolute path of the `fy` client beside this daemon, bound by the kernel; `undefined` when it cannot be placed. */
  readonly fy: () => Promise<string | undefined>;
  /** The release this build carries: what `fy` is. */
  readonly version: () => string;
  /** The owner's choice of `ask` or `allow-once` for this harness; `undefined` takes the mode's own default. */
  readonly permissions: () => 'ask' | 'allow-once' | undefined;
  /** Whether the harness is offered to a person: `FERRETRY_HARNESS_OFFERED` unless a test injects the other value. */
  readonly offered?: boolean;
}

const FY_MISSING = 'The Ferretry agent program (the fy client beside the daemon) could not be found';
const NO_ACP = 'The ACP runner is not available for the Ferretry harness';
const NO_STATE_HOME = 'The Ferretry home this ferret belongs to could not be named, so it was not started';

const scrub = async (value: JsonValue, mask: (text: string) => Promise<string>): Promise<JsonValue> => {
  if (typeof value === 'string') return await mask(value);
  if (Array.isArray(value)) {
    const items: JsonValue[] = [];
    for (const item of value) items.push(await scrub(item, mask));
    return items;
  }
  if (typeof value === 'object' && value !== null) {
    const fields: Array<[string, JsonValue]> = [];
    for (const [key, item] of Object.entries(value)) fields.push([key, await scrub(item, mask)]);
    return Object.fromEntries(fields);
  }
  return value;
};

/** The scope's sliced `textAsync` when it has one (the event loop gets a turn between slices), else its `text`. */
const asyncMask =
  (scope: RedactionScope) =>
  async (text: string): Promise<string> =>
    scope.textAsync === undefined ? scope.text(text) : await scope.textAsync(text);

/** What a mode asks of a person when nothing says otherwise: strict asks, free (which has no permission layer upstream) allows once. */
const defaultPermissions = (mode: AgentMode): 'ask' | 'allow-once' => (mode === 'strict' ? 'ask' : 'allow-once');

export function ferretryHarness(deps: HarnessDeps): Harness & TailFileHarness {
  const { kernel, mode, acp } = deps;
  const key = HARNESS_KEYS[mode];
  const homes = ferretryHomes(kernel, key);
  const planOf = async (spec: LaunchSpec): Promise<ProviderPlan> => {
    if (spec.login === undefined)
      throw new LaunchRefusal('The Ferretry harness needs an API-key, proxy or endpoint login');
    const answer = await deps.plan(spec.login);
    if (!answer.ok) throw new LaunchRefusal(answer.reason);
    return answer.plan;
  };
  const prepareHome = async (spec: LaunchSpec) => homes.prepareHome(spec, await planOf(spec));
  const offered = deps.offered ?? FERRETRY_HARNESS_OFFERED;
  const discover = async (): Promise<HarnessInstall | HarnessMissing> => {
    // Not offered yet: say so, and let nothing list it. The launch below does not look at this.
    if (!offered) return { found: false, reason: FERRETRY_HARNESS_NOT_OFFERED };
    // Built in: it is `fy` itself. Nothing is spawned to find out; the path is only looked up, and a daemon that cannot place it
    // still reports the harness found (the launch is what refuses, in one sentence).
    const fy = await deps.fy();
    return { found: true, binary: fy ?? kernel.identity.binaries.client, version: deps.version(), source: 'builtin' };
  };
  const launch = async (spec: LaunchSpec, runner: Runner, env: RunSpec['env'], resume?: string) => {
    if (spec.harness !== key) throw new LaunchRefusal(`This launch is not for ${FERRETRY_FACTS[mode].displayName}`);
    if (spec.credential !== undefined) throw new LaunchRefusal(SUBSCRIPTION_REFUSAL);
    if (spec.effort !== undefined && !(FERRETRY_EFFORTS as readonly string[]).includes(spec.effort))
      throw new LaunchRefusal('The Ferretry harness takes the reasoning efforts low, medium or high');
    if (spec.model !== undefined && !CHOICE.test(spec.model))
      throw new LaunchRefusal('Choose a Ferretry harness model by its plain id');
    const port = acp();
    if (port === undefined) throw new LaunchRefusal(NO_ACP);
    const fy = await deps.fy();
    if (fy === undefined) throw new LaunchRefusal(FY_MISSING);
    // The runner starts only programs and variables a harness named: this program, these names.
    port.trust([fy]);
    port.trustEnvironment(SETTABLE_NAMES);
    await prepareHome(spec);
    // Without it the client in the ferret's shell would look for its daemon in the default home: refused, never guessed.
    const stateHome = await kernel.paths.stateHomeHolding(spec.home).catch(() => undefined);
    if (stateHome === undefined) throw new LaunchRefusal(NO_STATE_HOME);
    const model = spec.model;
    const run: RunSpec = {
      ferret: spec.ferret,
      command: agentCommand(mode, spec.home, fy, spec.readable ?? [], stateHome),
      cwd: spec.folder,
      env,
      harness: key,
      acp: {
        mcpServers: mcpServers(spec.parts),
        // The agent rebuilds a session from its own journal; it has no `session/load`.
        resume: 'session/resume',
        permissions: deps.permissions() ?? defaultPermissions(mode),
        // Tried with the real agent (Runtimes' goes-on.sit.test.ts): it goes on while Ferretry restarts.
        runsOn: true,
        ...(model === undefined && spec.effort === undefined
          ? {}
          : {
              config: {
                ...(model === undefined ? {} : { model }),
                ...(spec.effort === undefined ? {} : { reasoning_effort: spec.effort }),
              },
            }),
      },
    };
    const running = resume === undefined ? await runner.start(run) : await runner.resume(run, resume);
    if (!running.ok) return running;
    const harnessConversation = resume ?? (await port.session(spec.ferret));
    return ok({ running: running.value, ...(harnessConversation === undefined ? {} : { harnessConversation }) });
  };
  const records = async (ferret: string): Promise<readonly AcpRecord[]> => (await acp()?.records(ferret, WINDOW)) ?? [];
  /** The ferret's entries, masked as they leave: the runner hides what it handed the agent, the kernel hides every other secret. */
  const entriesOf = async (ferret: string): Promise<readonly TranscriptEntry[]> => {
    const entries = transcriptEntries(await records(ferret));
    return await kernel.redaction.read(async scope => {
      const text = asyncMask(scope);
      const masked: TranscriptEntry[] = [];
      for (const entry of entries)
        masked.push({
          ...entry,
          ...(entry.text === undefined ? {} : { text: await text(entry.text) }),
          ...(entry.data === undefined ? {} : { data: await scrub(entry.data, text) }),
        });
      return masked;
    });
  };
  return {
    key,
    // No pane: the ferret runs on the ACP runner, reached through its record's `runner`.
    runner: 'acp',
    facts: FERRETRY_FACTS[mode],
    stagesRelaunch: true,
    accepts: ['api-key', 'proxy', 'endpoint'],
    subscriptionRefusal: SUBSCRIPTION_REFUSAL,
    runtime: {
      binary: kernel.identity.binaries.client,
      // The agent's own home is the one variable it reads; a ferret's home is made by the launch, never by setup.
      homeEnv: { FY_AGENT_HOME: '.' },
      detect: discover,
      models: async (login): Promise<HarnessRuntimeModels> => {
        const listed = await deps.modelIds(login);
        return modelsFromLogin(listed.ids, listed.defaultModel);
      },
    },
    discover,
    homeFor: homes.homeFor,
    prepareHome,
    start: (spec, runner, env) => launch(spec, runner, env),
    resume: (spec, runner, env, conversation) => launch(spec, runner, env, conversation),
    hasConversation: async (spec, session) => homes.hasSession(spec.ferret, session),
    // `session/cancel`, never a key: the contract's closed stop only has to exist, the ACP runner presses nothing.
    turnStop: { key: 'Escape', safeWhenIdle: true },
    async stop(ferret, handle, runner, how) {
      await runner.stop(handle, how, ferret);
    },
    async deliver(_ferret, _handle, message) {
      return {
        status: 'refused',
        id: message.id,
        reason: 'Ferretry harness messages are sent over its ACP session, not typed',
      };
    },
    // A message is a `session/prompt`: held in the runner's own queue while a turn runs.
    inject: async (ferret, text, sendId) => (await acp()?.send(ferret, text, sendId)) ?? 'unavailable',
    async transcriptStamp(ferret) {
      const port = acp();
      if (port === undefined) return undefined;
      return stampOf(ferret, await port.session(ferret), await records(ferret));
    },
    // The runner's record file, in Ferretry's own dialect: its MCP Apps and compactions are rows too.
    tailFile: ferret => acpTailFile(acp(), ferret, FERRETRY_ACP_RECORDS),
    async transcriptTail(ferret, limit) {
      const port = acp();
      if (port === undefined) return { kind: 'unresolved' };
      if ((await port.session(ferret)) === undefined) return { kind: 'unresolved' };
      return { kind: 'read', records: transcriptTail(await records(ferret)).slice(-Math.max(0, Math.floor(limit))) };
    },
    // The reply the agent is writing now, straight from the ACP runner's memory (reply streaming).
    async replyDraft(ferret) {
      return acp()?.draft(ferret);
    },
    transcript: {
      async read(ferret, after, limit) {
        const entries = await entriesOf(ferret);
        const cursor = after === undefined ? -1 : entries.findIndex(entry => entry.id === after);
        if (after !== undefined && cursor === -1) return [];
        const rest = entries.slice(cursor + 1);
        return limit === undefined ? rest : rest.slice(0, Math.max(0, Math.floor(limit)));
      },
      async find(ferret, id) {
        return (await entriesOf(ferret)).find(entry => entry.id === id);
      },
      async *follow(ferret, signal) {
        const seen = new Set<string>();
        while (!signal.aborted) {
          for (const entry of await entriesOf(ferret)) {
            if (signal.aborted) return;
            if (seen.has(entry.id)) continue;
            seen.add(entry.id);
            yield entry;
          }
          if (signal.aborted) return;
          try {
            // read-scoped: none — sleeps on the clock; reads no text
            await kernel.clock.sleep(POLL, signal);
          } catch (error) {
            if (!signal.aborted) throw error;
          }
        }
      },
    },
    usage: {
      async turns(ferret, since) {
        return transcriptUsage(await records(ferret)).filter(turn => since === undefined || turn.at >= since);
      },
    },
    // The model and effort of a running agent are its own `model` and `reasoning_effort` options; it answers what it now runs.
    directSwitch: acpDirectSwitch(acp, {
      to: ({ model, effort }) => ({
        ...(model === undefined ? {} : { model }),
        ...(effort === undefined ? {} : { reasoning_effort: effort }),
      }),
      from: confirmed => ({
        ...(confirmed.model === undefined ? {} : { model: confirmed.model }),
        ...(confirmed.reasoning_effort === undefined ? {} : { effort: confirmed.reasoning_effort }),
      }),
    }),
    // The agent's sessions live in each ferret's own home; none is the owner's own history to import.
    conversations: { list: async () => [] },
  };
}
