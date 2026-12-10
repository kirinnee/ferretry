/**
 * The plugin's schema list while a format step is live (CORE-76b). A file at N was hashed with the plugin list and then
 * the step's `add`, so appending a CREATE to the PLUGIN list moves the `add` statements and makes every file at N
 * `damaged`. Until the next bump a new table or index goes at the END of `add`. A plugin whose def carries a sqlite
 * `add` step calls this from its own test with the length and hash of the list its last release shipped, so CI says it
 * before a user's file does (`scripts/validate/upgrade-fixture.ts` requires the call).
 */
import { schemaHash } from './ops.ts';

export interface SchemaPin {
  /** The plugin list's length when the step was written. */
  readonly length: number;
  /** `schemaHash(list)` at that moment (`bun -e` the list through `schemaHash`, or copy it from the failing test). */
  readonly hash: string;
}

export function pinPluginSchema(spec: {
  readonly name: string;
  readonly plugin: readonly string[];
  readonly pin: SchemaPin;
}): void {
  const { name, plugin, pin } = spec;
  if (pin.hash === '') throw new TypeError(`${name}: a schema pin carries the list's hash as well as its length`);
  if (plugin.length === pin.length && schemaHash(plugin) === pin.hash) return;
  throw new Error(
    `${name}: the plugin schema list changed (${pin.length} → ${plugin.length} statements, hash ${schemaHash(plugin)}) while its format step is live: ` +
      'append new CREATEs to the end of add, never to the plugin list (a file already at the new format was hashed with the old list). ' +
      'At the next format bump move the whole old add to the end of the plugin list and pin the new list.',
  );
}
