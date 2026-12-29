import type { FerretId, FerretsApi } from '@ferretry/core-ferrets/contract';
import type { RuntimesApi } from '@ferretry/plugin-runtimes/contract';

/**
 * The lead's own mode, read NOW from its runtime's agent permissions: `skip` runs any command unasked and without a sandbox of its own (Claude's
 * bypass mode, Codex's `never` with full access). Auto, any other mode, a ferret without a named runtime, a runtime that cannot be read: `ask`.
 */
export const leadModeOf =
  (
    ferrets: Pick<FerretsApi, 'get' | 'launchDrift'>,
    runtimes: () => Pick<RuntimesApi, 'catalog'> | undefined,
  ): ((lead: FerretId) => Promise<'free' | 'ask' | 'unknown'>) =>
  async lead => {
    try {
      const catalog = runtimes();
      const record = await ferrets.get(lead);
      if (catalog === undefined || record === undefined || record.runtime === undefined) return 'unknown';
      const view = (await catalog.catalog()).find(each => each.name === record.runtime || each.id === record.runtime);
      if (view === undefined) return 'unknown';
      // Only a SURE "asks": the setting says Auto or any mode that asks.
      if (view.fixedLayer?.agentPermissions !== 'skip') return 'ask';
      // The mode of the ferret that RUNS, not only the setting of this minute: a process keeps the permission mode it was launched with until its restart.
      // Another section of its settings (a hook, an update) changes nothing here; a harness that cannot say is not known.
      const drift = await ferrets.launchDrift?.(lead);
      return drift === 'current' || drift === 'other' ? 'free' : drift === 'mode' ? 'ask' : 'unknown';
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
