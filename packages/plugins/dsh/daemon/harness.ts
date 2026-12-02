import type { KernelPorts } from '@ferretry/kernel/contract';
import {
  LaunchRefusal,
  type Harness,
  type LaunchSpec,
  type Runner,
  type RunSpec,
  type TranscriptEntry,
} from '@ferretry/core-ferrets/contract';
import type { AcpApi } from '@ferretry/plugin-acp/contract';
import { milliseconds, ok, seconds, type JsonValue } from '@ferretry/std';
import { DSH_NODE_VERSION, DSH_VERSION, HarnessConfigSchema, type HarnessConfig } from '../contract/index.ts';
import { acpArgv, versionArgv } from './lib/argv.ts';
import {
  DSH_HOME_ENV,
  DSH_TELEMETRY_ENV,
  isolatedCommand,
  isolatedEnvironment,
  SETTABLE_NAMES,
} from './lib/environment.ts';
import { DSH_FACTS, dshHomes } from './lib/home.ts';
import { installDsh, installedPaths } from './lib/install.ts';
import { mcpServers } from './lib/mcp.ts';
import { DSH_EFFORTS, DSH_MODELS } from './lib/models.ts';
import { transcriptEntries, transcriptUsage } from './lib/transcript.ts';

/** One sentence for a missing dsh, whether a person asks which runtimes exist or launches directly. */
const DSH_MISSING = `dsh ${DSH_VERSION} is not installed: install the pinned dsh and its Node 24.23, or set their paths`;

/** The Node release dsh runs on (see `DSH_NODE_VERSION`): `v24.23.x` only, since a different Node crashes dsh at boot. */
const NODE_VERSION = /^v24\.23\.\d+$/u;

const POLL = milliseconds(1000);

const scrub = (value: JsonValue, mask: (text: string) => string): JsonValue => {
  if (typeof value === 'string') return mask(value);
  if (Array.isArray(value)) return value.map(item => scrub(item, mask));
  if (typeof value === 'object' && value !== null)
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, scrub(item, mask)]));
  return value;
};

/** The records one read of the transcript holds: the runner keeps them in a bounded tail, so this is its whole window. */
const WINDOW = 5000;

export function dshHarness(kernel: KernelPorts, config: () => HarnessConfig, acp: () => AcpApi | undefined): Harness {
  const homes = dshHomes(kernel);
  const probe = async () => {
    const configured = HarnessConfigSchema.parse(config());
    const placed = await installedPaths(kernel);
    const node = configured.node ?? placed.node;
    const entry = configured.entry ?? placed.entry;
    if (node === undefined || entry === undefined) return undefined;
    const root = kernel.roots.root('agent-homes');
    const at = root.resolve('probe');
    if (!at.ok) return undefined;
    await root.ensurePrivateDirectory(at.value);
    const env = { ...isolatedEnvironment(at.value), ...DSH_TELEMETRY_ENV };
    // A path that no longer exists makes the spawn throw (ENOENT): that is "not installed", not a failure.
    const runtime = await kernel.spawn
      .run(node, ['--version'], { env, cwd: at.value, sealed: true, timeout: seconds(5) })
      .catch(() => undefined);
    if (runtime === undefined || runtime.exitCode !== 0 || !NODE_VERSION.test(runtime.stdout.trim())) return undefined;
    const printed = await kernel.spawn
      .run(node, versionArgv(entry), { env, cwd: at.value, sealed: true, timeout: seconds(20) })
      .catch(() => undefined);
    // Pinned exactly: a developer preview's ACP surface may change between builds, so only the release this plugin was built for runs.
    return printed?.exitCode === 0 && printed.stdout.trim() === DSH_VERSION
      ? { node, entry, binary: node, version: DSH_VERSION }
      : undefined;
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
        ...(spec.effort === undefined ? {} : { config: { reasoning_effort: spec.effort } }),
      },
    };
    const running = resume === undefined ? await runner.start(run) : await runner.resume(run, resume);
    if (!running.ok) return running;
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
    return await kernel.redaction.read(scope =>
      entries.map(entry => ({
        ...entry,
        ...(entry.text === undefined ? {} : { text: scope.text(entry.text) }),
        ...(entry.data === undefined ? {} : { data: scrub(entry.data, value => scope.text(value)) }),
      })),
    );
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
      // No package manager of its own: setup installs the pinned Node release, then the exact dsh release with the host's npm.
      installer: {
        command: `download Node ${DSH_NODE_VERSION} from nodejs.org (size and SHA-256 are checked first), then npm install dsh ${DSH_VERSION} with scripts off`,
        run: async () => await installDsh(kernel),
      },
      models: async () => DSH_MODELS,
    },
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
    inject: async (ferret, text) => (await acp()?.send(ferret, text)) ?? 'unavailable',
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
    conversations: { list: async () => [] },
  };
}
