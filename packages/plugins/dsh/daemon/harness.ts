import type { KernelPorts, RedactionScope } from '@ferretry/kernel/contract';
import {
  LaunchRefusal,
  type Harness,
  type LaunchSpec,
  type Runner,
  type RunSpec,
  type TailFileHarness,
  type TranscriptEntry,
} from '@ferretry/core-ferrets/contract';
import { acpDirectSwitch, acpTailFile, type AcpApi } from '@ferretry/plugin-acp/contract';
import { milliseconds, ok, type JsonValue } from '@ferretry/std';
import { DSH_NODE_VERSION, DSH_VERSION, HarnessConfigSchema, type HarnessConfig } from '../contract/index.ts';
import { acpArgv } from './lib/argv.ts';
import { DSH_HOME_ENV, isolatedCommand, SETTABLE_NAMES } from './lib/environment.ts';
import { DSH_FACTS, dshHomes } from './lib/home.ts';
import { installDsh, installedPaths, runtimeFolderOf } from './lib/install.ts';
import { mcpServers } from './lib/mcp.ts';
import { DSH_EFFORTS, DSH_MODELS } from './lib/models.ts';
import { transcriptEntries, transcriptUsage } from './lib/transcript.ts';
import { runsPinnedDsh } from './lib/verify.ts';
import { SHELL_PLUGIN_TEXT } from './shell-plugin.ts';

/** One sentence for a missing dsh, whether a person asks which runtimes exist or launches directly. */
const DSH_MISSING = `dsh ${DSH_VERSION} is not installed: install the pinned dsh and its Node 24.23, or set their paths`;

const POLL = milliseconds(1000);
/** How long a dsh may take to load the shell's plugin after its start has answered, before the log calls it missing. */
const SECOND_LOOK = milliseconds(10_000);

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

/** The records one read of the transcript holds: the runner keeps them in a bounded tail, so this is its whole window. */
const WINDOW = 5000;

export function dshHarness(
  kernel: KernelPorts,
  config: () => HarnessConfig,
  acp: () => AcpApi | undefined,
): Harness & TailFileHarness {
  const homes = dshHomes(kernel, SHELL_PLUGIN_TEXT);
  const probe = async () => {
    const configured = HarnessConfigSchema.parse(config());
    const placed = await installedPaths(kernel);
    const node = configured.node ?? placed.node;
    const entry = configured.entry ?? placed.entry;
    if (node === undefined || entry === undefined) return undefined;
    return (await runsPinnedDsh(kernel, node, entry)) ? { node, entry, binary: node, version: DSH_VERSION } : undefined;
  };
  /** dsh starts without a plugin it cannot load, so a miss is said and never silent; a slow computer gets a second look before it is one. */
  const sayWhenMute = async (ferret: LaunchSpec['ferret']): Promise<void> => {
    try {
      if (await homes.shellSpeaks(ferret)) return;
      // read-scoped: none — sleeps on the clock; reads no text
      await kernel.clock.sleep(SECOND_LOOK);
      if (await homes.shellSpeaks(ferret)) return;
      kernel.log.warn('dsh did not take the plugin that lets its shell speak: fy refuses in this ferret', { ferret });
    } catch {
      // The daemon is stopping, or the home is gone with its ferret: there is nobody to say it of.
    }
  };
  const launch = async (spec: LaunchSpec, runner: Runner, env: RunSpec['env'], resume?: string) => {
    if (spec.harness !== 'dsh') throw new LaunchRefusal('This launch is not for dsh');
    if (spec.credential !== undefined)
      throw new LaunchRefusal('dsh takes a DeepSeek API-key login only; subscription sign-ins are not supported');
    if (spec.effort !== undefined && !(DSH_EFFORTS as readonly string[]).includes(spec.effort))
      throw new LaunchRefusal('dsh takes the reasoning efforts off, low, high or max');
    const port = acp();
    if (port === undefined) throw new LaunchRefusal('The ACP runner is not available for dsh');
    const installed = await probe();
    if (installed === undefined) throw new LaunchRefusal(DSH_MISSING);
    // The runner starts only programs and variables a harness named: these, exactly.
    port.trust([installed.node, installed.entry]);
    port.trustEnvironment(SETTABLE_NAMES);
    await homes.prepareHome(spec);
    // Before the start: an install that tidies up from now on finds the folder this agent runs from.
    await homes.noteRuntime(spec.ferret, runtimeFolderOf([installed.node, installed.entry]));
    const settings = config();
    const run: RunSpec = {
      ferret: spec.ferret,
      command: isolatedCommand(spec.home, acpArgv(installed.node, installed.entry)),
      cwd: spec.folder,
      env,
      harness: 'dsh',
      acp: {
        mcpServers: mcpServers(spec.parts),
        // dsh restores a session without replaying it; it has no `session/load`.
        resume: 'session/resume',
        permissions: settings.permissionMode === 'skip' ? 'allow-once' : 'ask',
        // Tried with the real pinned dsh over a restart, a kill and a second build (`agents-go-on.realworld.test.ts`).
        runsOn: true,
        ...(spec.effort === undefined ? {} : { config: { reasoning_effort: spec.effort } }),
      },
    };
    const running = resume === undefined ? await runner.start(run) : await runner.resume(run, resume);
    if (!running.ok) return running;
    // The start does not wait for it: whether the shell can speak is no reason to hold a ferret back.
    void sayWhenMute(spec.ferret);
    const harnessConversation = resume ?? (await port.session(spec.ferret));
    return ok({ running: running.value, ...(harnessConversation === undefined ? {} : { harnessConversation }) });
  };
  const discover = async () => {
    const found = await probe();
    return found === undefined
      ? { found: false as const, reason: DSH_MISSING }
      : { found: true as const, binary: found.binary, version: found.version };
  };
  const records = async (ferret: string) => (await acp()?.records(ferret, WINDOW)) ?? [];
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
    key: 'dsh',
    // No pane: the ferret runs on the ACP runner, reached through its record's `runner`.
    runner: 'acp',
    facts: DSH_FACTS,
    stagesRelaunch: true,
    accepts: ['api-key'],
    runtime: {
      get binary() {
        return config().node ?? 'node';
      },
      homeEnv: DSH_HOME_ENV,
      detect: discover,
      // No package manager of its own: setup installs the pinned Node release, then dsh from a checksum-pinned lockfile with THAT Node's npm.
      installer: {
        optIn: true,
        command: `about 1.3 GB on disk (measured for dsh and its packages; the private Node 24 comes on top): download Node ${DSH_NODE_VERSION} from nodejs.org (size and SHA-256 are checked first), then npm ci dsh ${DSH_VERSION} from Ferretry's lockfile (every package's sha512 is checked before it is run) with scripts off`,
        run: async () => await installDsh(kernel, undefined, undefined, homes.runtimeInUse),
      },
      models: async () => DSH_MODELS,
    },
    asksFirst: () => config().permissionMode === 'auto',
    discover,
    homeFor: homes.homeFor,
    prepareHome: homes.prepareHome,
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
        reason: 'dsh messages are sent over its ACP session, not typed',
      };
    },
    // A message is a `session/prompt`: held in the runner's own queue while a turn runs.
    inject: async (ferret, text, sendId) => (await acp()?.send(ferret, text, sendId)) ?? 'unavailable',
    // The reply the agent is writing now, straight from the ACP runner's memory (reply streaming).
    async replyDraft(ferret) {
      return acp()?.draft(ferret);
    },
    tailFile: ferret => acpTailFile(acp(), ferret),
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
    // dsh's sessions live in each ferret's own home; none is the owner's own history to import.
    // Only dsh's effort is an ACP option; a model it is asked for is not, so that is a restart. What counts is what dsh reports back.
    directSwitch: acpDirectSwitch(acp, {
      to: ({ model, effort }) =>
        model !== undefined || effort === undefined ? undefined : { reasoning_effort: effort },
      from: confirmed => (confirmed.reasoning_effort === undefined ? {} : { effort: confirmed.reasoning_effort }),
    }),
    conversations: { list: async () => [] },
  };
}
