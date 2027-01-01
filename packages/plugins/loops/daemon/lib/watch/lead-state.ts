import type { FerretId, FerretsApi } from '@ferretry/core-ferrets/contract';
import type { RuntimesApi } from '@ferretry/plugin-runtimes/contract';
import type { WatchSpec } from '../../../contract/index.ts';
import type { LeadMode } from './look.ts';

/**
 * The lead's own mode, read NOW from its runtime's agent permissions: `skip` runs any command unasked and without a sandbox of its own (Claude's
 * bypass mode, Codex's `never` with full access). Auto, any other mode, a ferret without a named runtime, a runtime that cannot be read: `ask`.
 * A read of GitHub through Ferretry's account needs no shell and no sandbox: the PERSON's setting for reading is the question, not the ferret's mode.
 */
export const leadModeOf =
  (
    ferrets: Pick<FerretsApi, 'get' | 'launchDrift'>,
    runtimes: () => Pick<RuntimesApi, 'catalog'> | undefined,
    looks: () => { readonly lookSetting?: () => Promise<'on' | 'ask' | 'off' | 'unknown'> } | undefined,
  ): ((lead: FerretId, spec: Pick<WatchSpec, 'probe'>) => Promise<LeadMode>) =>
  async (lead, spec) => {
    try {
      if (spec.probe.kind === 'github') {
        const setting = await looks()?.lookSetting?.();
        return setting === 'on' ? 'free' : setting === 'ask' || setting === 'off' ? 'ask' : 'unknown';
      }
      const catalog = runtimes();
      const record = await ferrets.get(lead);
      if (catalog === undefined || record === undefined || record.runtime === undefined) return 'unknown';
      const view = (await catalog.catalog()).find(each => each.name === record.runtime || each.id === record.runtime);
      if (view === undefined) return 'unknown';
      // Only a SURE "asks": the setting says Auto or any mode that asks.
      if (view.fixedLayer?.agentPermissions !== 'skip') return 'ask';
      // The mode of the ferret that RUNS, not only the setting of this minute: a process keeps the permission mode it was launched with until its restart.
      // Another section of its settings (a hook, an update) changes nothing here; a harness that cannot say is not known until a restart writes it down.
      const drift = await ferrets.launchDrift?.(lead);
      return drift === 'current' || drift === 'other' ? 'free' : drift === 'mode' ? 'ask' : 'restart';
    } catch {
      return 'unknown';
    }
  };

/** Whether the lead's SESSION lives: any state but `stopped` (starting, working or idle all wait for a wake). */
export const leadAliveOf =
  (
    ferrets: Pick<FerretsApi, 'get' | 'rosterComplete'>,
  ): ((lead: FerretId) => Promise<'alive' | 'ended' | 'waiting' | 'unknown'>) =>
  async lead => {
    try {
      const complete = (await ferrets.rosterComplete?.()) === true;
      const record = await ferrets.get(lead);
      if (record === undefined) return complete ? 'ended' : 'unknown';
      if (record.state !== 'stopped') return 'alive';
      // Somebody chose these ends; a crash, a restart of the computer or a login that ended is brought back, so the watch waits for it.
      const kind = record.cause?.kind;
      return kind === 'stopped' || kind === 'completed' || kind === 'clean_exit' ? 'ended' : 'waiting';
    } catch {
      return 'unknown';
    }
  };

/** What a runtime's walls are: `walls` (a check the daemon spawns runs outside them), `open` (none), `unknown` (it cannot be read just now). */
export type Walls = 'walls' | 'open' | 'unknown';

/**
 * Whether the lead's runtime has WALLS the check does not run inside: its commands are judged or sandboxed when typed, and the daemon spawns the check outside
 * them. Claude's own judge sees the whole command with the watch's command in it, so it has none; a runtime that runs anything unasked (skip, and launched so)
 * has no walls to be outside of. Every other runtime on Auto (Codex) has them. What cannot be read is `unknown`: a start waits as it always did, and nothing already running is ended on it.
 */
export const leadWallsOf =
  (
    ferrets: Pick<FerretsApi, 'get' | 'launchDrift' | 'harnessFacts'>,
    runtimes: () => Pick<RuntimesApi, 'catalog'> | undefined,
  ): ((lead: FerretId) => Promise<Walls>) =>
  async lead => {
    try {
      const catalog = runtimes();
      const record = await ferrets.get(lead);
      if (catalog === undefined || record === undefined || record.runtime === undefined) return 'unknown';
      const view = (await catalog.catalog()).find(each => each.name === record.runtime || each.id === record.runtime);
      if (view === undefined) return 'unknown';
      // What the harness says of ITSELF, never its name: a harness nobody knows is not known to be open.
      const facts = ferrets.harnessFacts(view.harness);
      if (facts === undefined) return 'unknown';
      // A harness whose own Auto check judges the whole command (`checksAutoLaunch`) has no walls a command could slip past; any other harness not on skip does.
      if (facts.checksAutoLaunch === true) return 'open';
      if (view.fixedLayer?.agentPermissions !== 'skip') return 'walls';
      const drift = await ferrets.launchDrift?.(lead);
      return drift === 'current' || drift === 'other' ? 'open' : drift === 'mode' ? 'walls' : 'unknown';
    } catch {
      return 'unknown';
    }
  };

/**
 * The walls a watch runs behind: those of the ferret it wakes AND of the ferret that started it. The starter typed the command, so the check of the one it wakes
 * never saw it: a starter with walls would else run outside them through a ferret below it.
 *
 * `runs`: a COMMAND that started already, which it did only because the starter's walls were known to be open. From then on only walls that are SURE count of the
 * starter: it may be deleted or its runtime renamed, and a watch that waits for an answer nobody can give would stand active and never look again. A look is
 * never asked so: it starts behind walls too, and has to stay bounded for as long as nobody can say that there are none.
 */
export const wallsOfBoth = async (
  walled: ((ferret: FerretId) => Promise<Walls>) | undefined,
  lead: FerretId,
  starter: string,
  runs = false,
): Promise<{ readonly walls: Walls; readonly of: 'woken' | 'starter' }> => {
  const ask = async (ferret: FerretId): Promise<Walls> =>
    walled === undefined ? 'open' : await walled(ferret).catch(() => 'unknown' as const);
  const alone = starter === 'owner' || starter === lead;
  const [woken, started] = await Promise.all([ask(lead), alone ? 'open' : ask(starter as FerretId)]);
  if (woken !== 'walls' && (started === 'walls' || (started === 'unknown' && woken === 'open' && !runs)))
    return { walls: started, of: 'starter' };
  return { walls: woken, of: 'woken' };
};

/** How many steps up the lineage of a ferret are followed: a chain longer than this is no lineage. */
const MAX_LINEAGE_DEPTH = 16;

/** Whether this ferret IS one of the holders or started one of them, however far down within {@link MAX_LINEAGE_DEPTH}: `parentOf` names who started a ferret. */
export const lineageHolds = async (
  holders: readonly (string | null | undefined)[],
  ferret: string,
  parentOf: (id: string) => Promise<string | undefined>,
): Promise<boolean> => {
  for (const holder of holders) {
    let current: string | undefined = holder ?? undefined;
    for (let depth = 0; current !== undefined && depth <= MAX_LINEAGE_DEPTH; depth += 1) {
      if (current === ferret) return true;
      current = await parentOf(current);
    }
  }
  return false;
};
