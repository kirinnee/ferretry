/**
 * The rows of Settings › Plugins, joined from three things: what this machine runs now (its inventory, `GET /v1/plugins`),
 * what this app was built with (each plugin's title, core flag and what it needs) and who needs whom (`buildPluginGraph`).
 * Pure: no daemon, no screen.
 */
import { z } from 'zod';
import { buildPluginGraph, type GraphSubject } from '../../../contract/plugin-switch.ts';
import { purposeOf } from './purposes.ts';

/** `GET /v1/plugins`, as far as this screen reads it: which plugins the machine runs now. */
const InventorySchema = z.looseObject({
  plugins: z.array(z.looseObject({ id: z.string().min(1), on: z.boolean() })),
});

/** What this machine runs now, by plugin id; a body that is not an inventory reads as "not known" (`undefined`). */
export function runningOf(body: unknown): ReadonlyMap<string, boolean> | undefined {
  const parsed = InventorySchema.safeParse(body);
  return parsed.success ? new Map(parsed.data.plugins.map(entry => [entry.id, entry.on])) : undefined;
}

/** A plugin this app was built with: the part of a compiled surface this screen reads. */
export interface CompiledPlugin {
  readonly id: string;
  readonly title: string;
  readonly core: boolean;
  readonly manifest: GraphSubject;
}

export interface PluginRow {
  readonly id: string;
  readonly title: string;
  /** One plain line on what it is for; `undefined` when none is written. */
  readonly purpose: string | undefined;
  readonly core: boolean;
  /** What the machine runs now; `undefined` when it did not report this plugin (an older machine). */
  readonly on: boolean | undefined;
  /**
   * The titles of the plugins that need this one and run now, directly or through another (what turning it off stops),
   * in order: the same set the machine names when it asks to confirm. A plugin the machine did not report counts.
   */
  readonly neededBy: readonly string[];
}

const byTitle = (a: PluginRow, b: PluginRow): number => a.title.localeCompare(b.title) || a.id.localeCompare(b.id);

/**
 * One row per plugin this app knows OR this machine reports. A plugin only the machine reports is shown by its id (never
 * hidden, never claimed core: the machine refuses a core switch itself).
 */
export function buildRows(
  compiled: readonly CompiledPlugin[],
  running: ReadonlyMap<string, boolean> | undefined,
): readonly PluginRow[] {
  const graph = buildPluginGraph(compiled.map(plugin => plugin.manifest));
  const titleOf = new Map(compiled.map(plugin => [plugin.id, plugin.title]));
  const neededBy = (id: string): readonly string[] =>
    graph
      .dependentsOf(id)
      .filter(dependent => running?.get(dependent) !== false)
      .map(dependent => titleOf.get(dependent) ?? dependent)
      .sort((a, b) => a.localeCompare(b));
  const known: PluginRow[] = compiled.map(plugin => ({
    id: plugin.id,
    title: plugin.title,
    purpose: purposeOf(plugin.id),
    core: plugin.core,
    on: running?.get(plugin.id),
    neededBy: neededBy(plugin.id),
  }));
  const strangers: PluginRow[] = [...(running?.entries() ?? [])]
    .filter(([id]) => !titleOf.has(id))
    .map(([id, on]) => ({ id, title: id, purpose: purposeOf(id), core: false, on, neededBy: [] }));
  return [...known, ...strangers].sort(byTitle);
}

/** "Needed by: Speaker, Voice", or nothing to say. */
export const neededByWords = (row: PluginRow): string | undefined =>
  row.neededBy.length === 0 ? undefined : `Needed by: ${row.neededBy.join(', ')}`;
