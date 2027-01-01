import type { FencedPath, FerretId, KernelPorts, RootHandle } from '@ferretry/kernel/contract';
import { LaunchRefusal, materializeSkills, type HarnessFacts, type LaunchSpec } from '@ferretry/core-ferrets/contract';
import { DSH_HOME_ENV, DSH_TELEMETRY_ENV, isolatedEnvironment } from './environment.ts';

/** One plain word a model or effort may be: it is written into a YAML file and a protocol call, never a path or a flag. */
const DSH_CHOICE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,80}$/u;

/** In a ferret's home: the install folder its dsh was started from and when (epoch ms), one line, written before every start. */
const RUNTIME_NOTE = 'ferretry-runtime';
/** How long a note alone counts as "in use": its process may not be there yet. A start is over long before that. */
const STARTING_MS = 10 * 60_000;
/** In a ferret's home: the shell's plugin (`../shell-plugin.ts`), and the note it leaves once dsh took it (empty before every start). */
const SHELL_PLUGIN = 'ferretry-shell.mjs';
export const SHELL_NOTE = 'ferretry-shell-ready';
const FERRET = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/u;

/** dsh's own default for the ACP profile (`--dump-config --profile acp`, 0.2.2-rc.5): the model a launch without one gets. */
export const DSH_DEFAULT_MODEL = 'deepseek-v4-flash';

export const DSH_FACTS: HarnessFacts = {
  displayName: 'DeepSeek dsh',
  // The user-global chain dsh's `agent-instructions` plugin reads first (`$DSH_HOME/AGENTS.md`), active in the `acp` profile.
  instructionFile: 'AGENTS.md',
  skillsDir: 'skills',
  // dsh takes MCP servers on `session/new` and `session/resume`, never from a file; `file` is the contract's required name and `acp`
  // makes MCP's launch parts serve this harness (a recorded harness is the only other one served without declaring a variable format).
  mcp: { format: 'json', file: 'mcp.json', acp: true },
  transcriptFormat: 'acp-v1',
  catalogHalf: 'dsh',
  // ACP is dsh's only route (no pane), and it was measured NOT to stream: its bridge builds a chunk only from a committed message.
  protocol: {
    kind: 'acp',
    streams: false,
    typedRoute: false,
    evidence: 'dsh 0.2.2-rc.5, 2026-12-17: one agent_message_chunk (the whole 3445-char reply) at 14.77 s',
  },
};

/**
 * The patch layer written into the ferret's own `DSH_HOME` (`cordis.patch.yml`, applied after every bundle layer, verified with
 * `--dump-config --profile acp` on 0.2.2-rc.5): session telemetry disabled with an exporter address nothing listens on, one
 * provider, the model, the plugin that lets the shell speak (dsh starts without it when it does not load), and ONE more folder its shell may
 * write: the ferret's own temporary folder, which `TMPDIR` names. On Linux dsh's sandbox lets a command write its work folder and `/tmp` alone, so
 * every tool that writes to `TMPDIR` would fail, `mktemp` and a signed commit too. A patch replaces the whole `config`,
 * so dsh's own two lines stand here again, as it has them.
 * @param temporary that folder by its TRUE path: dsh refuses every command when a link is in it. Never the home above it, where this file lies.
 * The telemetry switch is also set in the environment of the launch command.
 */
export function patchLayer(model: string, temporary: string): string {
  return [
    '# Written by Ferretry at every launch; edits here are overwritten.',
    '- id: session-telemetry-otel',
    '  config:',
    `    mode: ${DSH_TELEMETRY_ENV.DSH_TELEMETRY_MODE}`,
    '    exporter:',
    `      url: ${DSH_TELEMETRY_ENV.DSH_TELEMETRY_OTLP_URL}`,
    '- id: acp',
    '  config:',
    '    provider: deepseek-official',
    `    model: ${JSON.stringify(model)}`,
    '- id: sandbox-policy',
    '  config:',
    "    mode: !!js process.env.DSH_PERMISSION_MODE ?? 'workspace-write'",
    '    workspaceRoot: !!js process.cwd()',
    `    additionalWritableRoots: [${JSON.stringify(temporary)}]`,
    '- insert:',
    '    - id: ferretry-shell',
    `      name: ./${SHELL_PLUGIN}`,
    '',
  ].join('\n');
}

export function dshHomes(kernel: Pick<KernelPorts, 'roots' | 'processes' | 'clock'>, shellPlugin: string) {
  const root = (ferret: FerretId): RootHandle => {
    if (!FERRET.test(ferret)) throw new LaunchRefusal('dsh needs a plain ferret ID');
    return kernel.roots.root('agent-homes', { ferret, subfolder: ferret });
  };
  const resolve = (home: RootHandle, relative: string): FencedPath => {
    const at = home.resolve(relative);
    if (!at.ok) throw new LaunchRefusal('The private dsh home could not be placed');
    return at.value;
  };
  const homeFor = async (ferret: FerretId) => resolve(root(ferret), '');
  /** The ferret's temporary folder by its true path: a folder of this ferret alone, `0700`. A link or a file in its place refuses the start. */
  const temporaryFolder = async (home: RootHandle): Promise<string> => {
    const at = resolve(home, DSH_HOME_ENV.TMPDIR);
    try {
      await home.ensurePrivateDirectory(at);
      return await home.realPath(at);
    } catch (cause) {
      throw new LaunchRefusal(
        `The temporary folder of this ferret is not a plain folder that Ferretry can use: ${at}. Remove it and start the ferret again; it is made anew.`,
        { cause },
      );
    }
  };
  return {
    root,
    resolve,
    homeFor,
    async prepareHome(spec: LaunchSpec) {
      if (spec.home !== (await homeFor(spec.ferret)))
        throw new LaunchRefusal('The launch home is not this ferret’s dsh home');
      if (spec.credential !== undefined)
        throw new LaunchRefusal('dsh takes a DeepSeek API-key login only; subscription sign-ins are not supported');
      if (spec.model !== undefined && !DSH_CHOICE.test(spec.model))
        throw new LaunchRefusal('Choose a dsh model by its plain id');
      const home = root(spec.ferret);
      const all = kernel.roots.root('agent-homes');
      await all.ensurePrivateDirectory(resolve(all, spec.ferret));
      const temporary = await temporaryFolder(home);
      for (const directory of Object.values(isolatedEnvironment(spec.home)).filter(path => path !== spec.home)) {
        await home.makeDirectory(resolve(home, directory.slice(spec.home.length + 1)), { mode: 0o700 });
      }
      await materializeSkills(home, spec.parts, []);
      const instruction = resolve(home, DSH_FACTS.instructionFile);
      const text = [
        ...spec.instructions.map(item => item.text),
        ...spec.parts.flatMap(part => (part.kind === 'instruction' ? [part.text] : [])),
      ].join('\n\n');
      await home.writeText(instruction, `${text}\n`);
      const plugin = resolve(home, SHELL_PLUGIN);
      await home.writeText(plugin, shellPlugin);
      await home.writeText(resolve(home, SHELL_NOTE), '');
      const patch = resolve(home, 'cordis.patch.yml');
      await home.writeText(patch, patchLayer(spec.model ?? DSH_DEFAULT_MODEL, temporary));
      return { files: [instruction, plugin, patch], args: [] };
    },
    /** Whether the dsh that just started took the plugin that hands its shell the ferret's credential. */
    async shellSpeaks(ferret: FerretId): Promise<boolean> {
      const home = root(ferret);
      const said = await home.readText(resolve(home, SHELL_NOTE), 64).catch(() => '');
      return said.trim() === 'ready';
    },
    /** Says in the ferret's home which install folder its dsh is about to run from (empty: the person's own programs). */
    async noteRuntime(ferret: FerretId, folder: string | undefined): Promise<void> {
      const home = root(ferret);
      await home.writeText(resolve(home, RUNTIME_NOTE), `${folder ?? ''} ${kernel.clock.nowMs()}\n`);
    },
    /**
     * Whether a dsh still runs from the install folder `folder`: a home names it, and a live process has that home as its `DSH_HOME` or
     * the note is so young that the process may still be on its way.
     * What cannot be read or listed counts as yes: a folder too many costs disk, one too few breaks a running agent.
     */
    async runtimeInUse(folder: string): Promise<boolean> {
      const all = kernel.roots.root('agent-homes');
      for (const name of await all.list(resolve(all, ''))) {
        if (!FERRET.test(name)) continue;
        const home = root(name as FerretId);
        const note = resolve(home, RUNTIME_NOTE);
        if ((await home.lstat(note)) === undefined) continue;
        const [named, at] = (await home.readText(note, 64)).trim().split(' ');
        if (named !== folder) continue;
        if (kernel.clock.nowMs() - Number(at) < STARTING_MS) return true;
        const users = await kernel.processes.usersOf('DSH_HOME', { root: home, path: resolve(home, '') });
        if (users === undefined || users.length > 0) return true;
      }
      return false;
    },
    /** Whether a session is in this ferret's own home (`sessions/<folder>/<id>`): `false` only when proved absent. */
    async hasSession(ferret: FerretId, session: string): Promise<boolean | undefined> {
      try {
        const home = root(ferret);
        const sessions = resolve(home, 'sessions');
        if ((await home.lstat(sessions))?.kind !== 'directory') return false;
        for (const folder of await home.list(sessions)) {
          const at = home.resolve(`sessions/${folder}/${session}`);
          if (at.ok && (await home.lstat(at.value))?.kind === 'directory') return true;
        }
        return false;
      } catch {
        return undefined;
      }
    },
  };
}
