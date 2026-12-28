import type { FencedPath, FerretId, KernelPorts, RootHandle } from '@ferretry/kernel/contract';
import { LaunchRefusal, materializeSkills, type HarnessFacts, type LaunchSpec } from '@ferretry/core-ferrets/contract';
import {
  OWN_SCRATCH,
  PROVIDER_PLAN_FILE,
  SUBSCRIPTION_REFUSAL,
  type AgentMode,
  type HarnessKeyName,
  type ProviderPlan,
} from '../../contract/index.ts';
import { CHOICE } from './models.ts';

/** Where the agent keeps what it stores by hash: MCP App HTML, `<sha256>.html`. The daemon reads ONLY from here. */
export const APPS_FOLDER = 'apps';
/** Where the agent keeps one folder per ACP session, each holding its append-only `journal.jsonl`. */
const SESSIONS_FOLDER = 'sessions';

/** A session id as `session/resume` takes it: one plain token, never a path. */
const SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u;

export const FERRETRY_FACTS: Readonly<Record<AgentMode, HarnessFacts>> = {
  free: facts('Ferretry Free'),
  strict: facts('Ferretry Strict'),
};

function facts(displayName: string): HarnessFacts {
  return {
    displayName,
    instructionFile: 'AGENTS.md',
    skillsDir: 'skills',
    // The agent takes MCP servers on `session/new` and `session/resume`, never from a file; `file` is the contract's required
    // name and `acp` makes MCP's launch parts serve this harness.
    mcp: { format: 'json', file: 'mcp.json', acp: true },
    transcriptFormat: 'acp-v1',
    catalogHalf: 'ferretry',
    // ACP is this harness's only route (no pane), and it was measured to stream.
    protocol: {
      kind: 'acp',
      streams: true,
      typedRoute: false,
      evidence: 'fy acp v5, 2026-12-17: 139 chunks over 14.7 s, the first at 0.14 s (free mode; strict 141)',
    },
  };
}

/**
 * One ferret's home is `agent-homes/<key>/<ferret>`: the harness KEY is a folder of its own, so the two Ferretry harnesses never name
 * the same home for one ferret (the Ferrets clash check refuses a start when two harnesses overlap).
 */
export function ferretryHomes(kernel: Pick<KernelPorts, 'roots'>, key: HarnessKeyName) {
  const root = (ferret: FerretId): RootHandle => {
    if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/u.test(ferret))
      throw new LaunchRefusal('The Ferretry harness needs a plain ferret ID');
    return kernel.roots.root('agent-homes', { ferret, subfolder: `${key}/${ferret}` });
  };
  const resolve = (home: RootHandle, relative: string): FencedPath => {
    const at = home.resolve(relative);
    if (!at.ok) throw new LaunchRefusal('The private Ferretry harness home could not be placed');
    return at.value;
  };
  const homeFor = async (ferret: FerretId) => resolve(root(ferret), '');
  return {
    root,
    resolve,
    homeFor,
    /**
     * Writes what the agent reads at its start, inside this ferret's home only: the instruction file, the skills, the names-only
     * provider plan and the two folders the agent writes into. The plan holds variable NAMES and a wire, never a value: the value
     * reaches the child through the Vault's launch environment.
     */
    async prepareHome(spec: LaunchSpec, plan: ProviderPlan | undefined) {
      if (spec.home !== (await homeFor(spec.ferret)))
        throw new LaunchRefusal('The launch home is not this ferret’s Ferretry harness home');
      if (spec.credential !== undefined) throw new LaunchRefusal(SUBSCRIPTION_REFUSAL);
      if (spec.model !== undefined && !CHOICE.test(spec.model))
        throw new LaunchRefusal('Choose a Ferretry harness model by its plain id');
      const home = root(spec.ferret);
      const all = kernel.roots.root('agent-homes');
      // Both levels, outermost first, so neither the key folder nor the ferret's own is ever wider than 0700.
      await all.ensurePrivateDirectory(resolve(all, key));
      await all.ensurePrivateDirectory(resolve(all, `${key}/${spec.ferret}`));
      for (const folder of [APPS_FOLDER, SESSIONS_FOLDER, OWN_SCRATCH])
        await home.makeDirectory(resolve(home, folder), { mode: 0o700 });
      await materializeSkills(home, spec.parts, []);
      const instruction = resolve(home, 'AGENTS.md');
      const text = [
        ...spec.instructions.map(item => item.text),
        ...spec.parts.flatMap(part => (part.kind === 'instruction' ? [part.text] : [])),
      ].join('\n\n');
      await home.writeText(instruction, `${text}\n`);
      const files = [instruction];
      if (plan !== undefined) {
        const planFile = resolve(home, PROVIDER_PLAN_FILE);
        await home.writeText(planFile, `${JSON.stringify(plan, null, 2)}\n`, { mode: 0o600 });
        files.push(planFile);
      }
      return { files, args: [] };
    },
    /** The ferrets that have a home of this harness on this computer. */
    async ferrets(): Promise<readonly string[]> {
      const all = kernel.roots.root('agent-homes');
      const at = all.resolve(key);
      return at.ok && (await all.lstat(at.value))?.kind === 'directory' ? await all.list(at.value) : [];
    },
    /** The names in a ferret's own folder for things thrown away; none when the folder is no plain folder. */
    async scratchOf(ferret: string): Promise<readonly string[]> {
      const home = root(ferret as FerretId);
      const at = resolve(home, OWN_SCRATCH);
      return (await home.lstat(at))?.kind === 'directory' ? await home.list(at) : [];
    },
    /** Empties that folder: it goes whole and stands there again, empty. */
    async clearScratch(ferret: string): Promise<void> {
      const home = root(ferret as FerretId);
      const at = resolve(home, OWN_SCRATCH);
      await home.remove(at);
      await home.makeDirectory(at, { mode: 0o700 });
    },
    /** Whether a session is in this ferret's own home (`sessions/<id>/journal.jsonl`): `false` only when proved absent. */
    async hasSession(ferret: FerretId, session: string): Promise<boolean | undefined> {
      try {
        if (!SESSION_ID.test(session)) return false;
        const home = root(ferret);
        const at = home.resolve(`${SESSIONS_FOLDER}/${session}/journal.jsonl`);
        if (!at.ok) return false;
        return (await home.lstat(at.value))?.kind === 'file';
      } catch {
        return undefined;
      }
    },
  };
}
