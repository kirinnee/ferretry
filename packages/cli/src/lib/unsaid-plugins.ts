/**
 * A PLUGIN THAT IS OFF IS NOT TALKED ABOUT. A verb or an option of another plugin may speak of a plugin (`withPlugin`: Board's
 * `task triage --loop` speaks of Loops). While that one is off on the machine this `fy` talks to, no help lists the verb, the option or the
 * plugin's own verbs, and no help lists the verbs of any plugin that is off, and an option given all the same is left out. When nobody answers, everything is listed as built.
 */
import type { VerbInvocation } from '@ferretry/kernel/manifest';
import { flagNames } from './argv.ts';
import type { InventoryCache } from './client.ts';
import type { VerbEntry, VerbTable } from './verbs.ts';
import type { CliWorld } from './world.ts';

const NONE: ReadonlySet<string> = new Set();

/** The plugins an entry speaks of; with `owners` also the one it belongs to (only help asks that: a typed command that speaks of none connects to nothing). */
const spokenOf = (entry: VerbEntry, owners: boolean): readonly string[] =>
  [
    owners ? entry.owner : undefined,
    entry.withPlugin,
    ...(entry.options ?? []).map(option => option.withPlugin),
  ].filter(id => id !== undefined);

/** Of the plugins these verbs speak of (and, for help, belong to), the ones that are off. An inventory that cannot be read names none. */
export async function offAmong(
  entries: readonly VerbEntry[],
  inventory: () => Promise<Pick<InventoryCache, 'current'>>,
  owners = false,
): Promise<ReadonlySet<string>> {
  const spoken = new Set(entries.flatMap(entry => spokenOf(entry, owners)));
  if (spoken.size === 0) return NONE;
  try {
    const { plugins } = await (await inventory()).current();
    return new Set(plugins.filter(each => !each.on && spoken.has(each.id)).map(each => each.id));
  } catch {
    return NONE;
  }
}

/** The table as help lists it here. It asks only a daemon that already answers: help never starts one. */
export async function helpTable(
  table: VerbTable,
  world: CliWorld,
  asOwner: boolean,
  /** A list counts the owners of its verbs; one verb's own help asks only for what it speaks of, as before. */
  owners = true,
): Promise<VerbTable> {
  const off = await offAmong(
    table.entries,
    async () => {
      if ((await world.probe()).state !== 'up') throw new Error('no daemon answers');
      return (await world.connect({ asOwner })).inventory;
    },
    owners,
  );
  if (off.size === 0) return table;
  const said = (plugin: string | undefined): boolean => plugin === undefined || !off.has(plugin);
  return {
    ...table,
    entries: table.entries
      .filter(entry => said(entry.owner) && said(entry.withPlugin))
      .map(entry =>
        entry.options === undefined
          ? entry
          : {
              ...entry,
              options: entry.options.flatMap(option =>
                said(option.withPlugin)
                  ? [option]
                  : option.helpWithout === undefined
                    ? []
                    : [{ ...option, help: option.helpWithout }],
              ),
            },
      ),
  };
}

/** The options given that speak of a plugin in `off`, and the words without them. */
export function leaveOut(
  entry: VerbEntry,
  invocation: VerbInvocation,
  off: ReadonlySet<string>,
): {
  readonly invocation: VerbInvocation;
  readonly left: readonly { readonly name: string; readonly plugin: string }[];
} {
  const left = (entry.options ?? []).flatMap(({ flag, withPlugin, helpWithout }) =>
    withPlugin === undefined || helpWithout !== undefined || !off.has(withPlugin)
      ? []
      : flagNames(flag)
          .filter(name => invocation.options[name] !== undefined)
          .map(name => ({ name, plugin: withPlugin })),
  );
  if (left.length === 0) return { invocation, left };
  const names = new Set(left.map(each => each.name));
  const options = Object.fromEntries(Object.entries(invocation.options).filter(([name]) => !names.has(name)));
  return { invocation: { ...invocation, options }, left };
}
