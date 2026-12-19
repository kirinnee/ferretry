import type { StateDamage, StateFileDef } from '../../contract/index.ts';
import { stateLabel } from './format.ts';
import type { HostFs } from './host-fs.ts';
import { inspectStateFile } from './readers.ts';
import { listCollection, pluginStateRoot } from './state-port.ts';
import { nodeSqliteFiles, type SqliteFiles } from './sqlite-store.ts';

export interface OpenPluginStateOptions {
  readonly home: string;
  readonly pluginId: string;
  readonly files: readonly StateFileDef[];
  readonly fs: HostFs;
  /**
   * `all` (the default): every declared file and every member of every collection, the whole check (a doctor, a test).
   * `top-level`: only the declared single files; a collection's members are checked at their first read and by the
   * background job (CORE-70), so a boot over 10,000 ferrets answers at once. Never used to skip a file for good.
   */
  readonly members?: 'all' | 'top-level';
  readonly sqliteFiles?: SqliteFiles;
  /**
   * What the open already did about the files that have an upgrade step (CORE-76, `port.upgradeAtOpen`): those still
   * being upgraded are not looked at (a journal at the previous format is not damaged while it is being upgraded), and
   * those that could not be upgraded are reported with the damage that says why, instead of being looked at again.
   */
  readonly upgrade?: {
    readonly running: ReadonlySet<string>;
    readonly failed: readonly { readonly def: StateFileDef; readonly damage: StateDamage }[];
  };
}

export interface PluginStateOpening {
  /** Every declared file that cannot be used; empty when the plugin may start. */
  readonly damaged: readonly StateDamage[];
  /** Unusable files whose declared refusal is narrower than subsystem damage. */
  readonly narrowed: readonly StateDamage[];
}

/**
 * Boot's look at one plugin's folder (§9.3 "One file at a time"): every declared single file, and, unless `members` is
 * `top-level`, every file of a declared collection, checked for its format and its schema. Reads nothing it need not (a
 * secret is only looked for), changes nothing, and answers what is damaged. A file in an older format is never moved
 * aside: with an upgrade step it was upgraded before this look (CORE-76), and without one it is damaged by sentence and
 * stays for the owner (`fy plugin reset`). Boot passes `top-level`: the members are checked on first read and by the
 * background job (`state-check`), with the same checks and the same damage.
 */
export async function openPluginState(options: OpenPluginStateOptions): Promise<PluginStateOpening> {
  const { home, pluginId, fs } = options;
  const sqliteFiles = options.sqliteFiles ?? nodeSqliteFiles;
  const root = pluginStateRoot(home, pluginId);
  const damaged: StateDamage[] = [];
  const narrowed: StateDamage[] = [];
  const skipped = new Set(options.upgrade?.failed.map(found => found.damage.file));
  for (const found of options.upgrade?.failed ?? [])
    (found.def.onDamaged === 'subsystem' ? damaged : narrowed).push(found.damage);
  for (const def of options.files) {
    const collection = def.path.includes('*');
    if (collection && options.members === 'top-level') continue;
    const relatives = collection
      ? (await listCollection(fs, root, def)).map(name => def.path.replace('*', name))
      : [def.path];
    for (const relative of relatives) {
      const label = stateLabel(pluginId, relative);
      if (skipped.has(label) || options.upgrade?.running.has(label) === true) continue;
      const damage = await inspectStateFile(fs, def, `${root}/${relative}`, label, sqliteFiles);
      if (damage !== undefined) (def.onDamaged === 'subsystem' ? damaged : narrowed).push(damage);
    }
  }
  return { damaged, narrowed };
}
