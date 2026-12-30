import type { AcpLaunch, Harness, LaunchSpec, Runner, RunSpec, TailFileHarness } from '@ferretry/core-ferrets/contract';
import { LaunchRefusal } from '@ferretry/core-ferrets/contract';
import { err, ok } from '@ferretry/std';
import { AcpHarnessEntrySchema, type AcpHarnessLaunches, type AcpHarnessEntry } from '../../contract/harness-entry.ts';
import { acpTailFile, type AcpApi } from '../../contract/index.ts';
import { launchRegistration } from './registered-launch.ts';
import type { AcpHarnessQuirk } from '../../contract/harness-quirks.ts';

export interface AcpHarnessDeps extends Pick<Harness, 'homeFor' | 'prepareHome' | 'transcript' | 'usage'> {
  readonly acp: () => AcpApi | undefined;
  readonly commands: AcpHarnessLaunches;
  /** Resolves a program name without executing it. Absolute paths are checked by the same resolver. */
  readonly locate: (program: string) => Promise<string | undefined>;
  readonly quirks: ReadonlyMap<string, AcpHarnessQuirk>;
  readonly mcp: (spec: LaunchSpec) => AcpLaunch['mcpServers'];
  /** Current registry approval, re-read before every launch. */
  readonly approved: (spec: LaunchSpec) => boolean | Promise<boolean>;
}

/** One approved registry entry becomes the same Harness interface the built-in adapters implement. */
export function acpHarness(input: AcpHarnessEntry, deps: AcpHarnessDeps): Harness & TailFileHarness {
  const entry = AcpHarnessEntrySchema.parse(input);
  const key = `acp:${entry.key}`;
  const quirk = entry.quirk === undefined ? undefined : deps.quirks.get(entry.quirk);
  if (entry.quirk !== undefined && quirk === undefined)
    throw new LaunchRefusal('The ACP harness needs a quirk plugin that is not installed');
  if (quirk?.fileCredentials === true && quirk.prepareHome === undefined)
    throw new LaunchRefusal('The ACP sign-in quirk must prepare its own credential files');
  const prepareHome = quirk?.prepareHome ?? deps.prepareHome;
  const discover: Harness['discover'] =
    quirk?.discover ??
    (async () => {
      const binary = await deps.locate(entry.command[0]);
      return binary === undefined
        ? { found: false, reason: 'The registry ACP harness program could not be found' }
        : { found: true, binary, version: entry.version, source: 'configured' };
    });
  const launch = async (spec: LaunchSpec, runner: Runner, env: RunSpec['env'], resume?: string) => {
    if (!(await deps.approved(spec))) throw new LaunchRefusal('This registry harness entry is no longer approved');
    if (spec.harness !== key) throw new LaunchRefusal('This launch is for a different ACP harness');
    if (runner.key !== 'acp') throw new LaunchRefusal('This harness needs the ACP runner');
    if (
      (spec.credential !== undefined || Object.keys(spec.credentialFiles ?? {}).length > 0) &&
      quirk?.fileCredentials !== true
    )
      throw new LaunchRefusal('This ACP harness needs an environment login; sign-in files need a quirk plugin');
    if (spec.home !== (await deps.homeFor(spec.ferret)))
      throw new LaunchRefusal('The launch home is not this ACP ferret’s private home');
    const port = deps.acp();
    if (port === undefined) throw new LaunchRefusal('The ACP runner is not available');
    const binary = await deps.locate(entry.command[0]);
    if (binary === undefined) return err('unavailable' as const);
    const command = [binary, ...entry.command.slice(1)] as [string, ...string[]];
    // Only this exact argv is granted, under this harness key. A later entry replaces it instead of adding a shape.
    await prepareHome(spec);
    const config =
      quirk?.config === undefined
        ? {
            ...(spec.model === undefined ? {} : { model: spec.model }),
            ...(spec.effort === undefined ? {} : { reasoning_effort: spec.effort }),
          }
        : quirk.config(spec);
    const servers = (quirk?.mcp ?? deps.mcp)(spec);
    // The descriptor is made immediately after this approval read, after every home/quirk preparation.
    if (!(await deps.approved(spec))) throw new LaunchRefusal('This registry harness entry is no longer approved');
    const registration = launchRegistration(spec, command, env);
    const run: RunSpec = {
      ferret: spec.ferret,
      harness: key,
      command: Object.freeze([registration.program, ...registration.args]),
      cwd: registration.cwd,
      env: registration.env,
      acp: {
        mcpServers: servers,
        resume: entry.resume,
        permissions: 'ask',
        ...(config === undefined ? {} : { config }),
      },
    };
    deps.commands.registerLaunch(registration, () => deps.approved(spec));
    const running = resume === undefined ? await runner.start(run) : await runner.resume(run, resume);
    if (!running.ok) return running;
    const harnessConversation = resume ?? (await port.session(spec.ferret));
    return ok({
      running: running.value,
      ...(harnessConversation === undefined ? {} : { harnessConversation }),
    });
  };
  return {
    key,
    runner: 'acp',
    stagesRelaunch: true,
    facts: {
      displayName: entry.title,
      instructionFile: 'AGENTS.md',
      skillsDir: 'skills',
      mcp: { format: 'json', file: 'mcp.json', acp: true },
      transcriptFormat: 'acp-v1',
      catalogHalf: entry.key,
    },
    accepts: quirk?.accepts ?? ['api-key', 'proxy', 'endpoint'],
    discover,
    homeFor: deps.homeFor,
    prepareHome,
    start: (spec, runner, env) => launch(spec, runner, env),
    resume: (spec, runner, env, conversation) => launch(spec, runner, env, conversation),
    turnStop: { key: 'Escape', safeWhenIdle: true },
    stop: async (ferret, handle, runner, how) => {
      await runner.stop(handle, how, ferret);
    },
    deliver: async (_ferret, _handle, message) => ({
      status: 'refused',
      id: message.id,
      reason: 'This harness receives messages over ACP',
    }),
    inject: async (ferret, text, sendId) => (await deps.acp()?.send(ferret, text, sendId)) ?? 'unavailable',
    replyDraft: ferret => Promise.resolve(deps.acp()?.draft(ferret)),
    tailFile: ferret => acpTailFile(deps.acp(), ferret),
    transcript: deps.transcript,
    usage: deps.usage,
    conversations: { list: async () => [] },
  };
}
