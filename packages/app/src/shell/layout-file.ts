/**
 * HOW `layout.yaml` IS READ AND EDITED for the layout settings' "On all my devices" press and its Undo.
 *
 * Its own file, loaded by `import()` only when a person presses (or undoes), because the YAML reader weighs far more than
 * everything else the chat's first load needs: a static import here would put it into every chat page (a size test holds
 * that load to a limit). `layout-setting-bindings.ts` loads it once per press and says so, with nothing changed, when it
 * cannot.
 */
import { editConfigText, readConfigText } from '@ferretry/std/yaml';

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const fileValue = (text: string): Record<string, unknown> => {
  const read = readConfigText(text);
  if (!read.ok) throw new Error('The machine’s layout file does not parse, so nothing was changed.');
  return isRecord(read.read.value) ? read.read.value : {};
};

/** @public docs/chat-settings.md: What `layout.yaml` holds for one override key (`nav.side` is `overrides: { nav: { side } }`), or `undefined`. */
export function overrideIn(text: string, path: string): string | undefined {
  let cursor: unknown = fileValue(text).overrides;
  for (const key of path.split('.')) cursor = isRecord(cursor) ? cursor[key] : undefined;
  return typeof cursor === 'string' ? cursor : undefined;
}

/** @public docs/chat-settings.md: The text of `layout.yaml` with one override key set, or removed (`undefined`) with every other key and comment as it was. */
export function withOverride(text: string, path: string, value: string | undefined): string {
  const now = fileValue(text);
  const target = structuredClone(now);
  const keys = ['overrides', ...path.split('.')];
  const trail: Record<string, unknown>[] = [target];
  let cursor = target;
  for (const key of keys.slice(0, -1)) {
    if (!isRecord(cursor[key])) {
      if (value === undefined) return text;
      cursor[key] = {};
    }
    cursor = cursor[key] as Record<string, unknown>;
    trail.push(cursor);
  }
  const last = keys[keys.length - 1] as string;
  if (value === undefined) delete cursor[last];
  else cursor[last] = value;
  // What this left empty goes too (`nav: {}`, `overrides: {}`), deepest first.
  for (let depth = keys.length - 1; depth > 0; depth -= 1) {
    const emptied = trail[depth];
    if (emptied !== undefined && Object.keys(emptied).length === 0)
      delete (trail[depth - 1] as Record<string, unknown>)[keys[depth - 1] as string];
  }
  return editConfigText(text, target, now, undefined);
}
