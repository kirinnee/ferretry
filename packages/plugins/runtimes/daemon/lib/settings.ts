/**
 * Layered harness settings — parse, deep-merge, serialize.
 *
 * A profile may declare settings as a stack: file references (a shared template) with inline
 * objects layered on top. Layering concatenates those stacks (see `./account/layering.ts`), so by the time
 * they reach here the ordering is already the contract: later layers win.
 *
 * Reading a referenced file is IO and therefore an adapter's job. This module takes the *contents*
 * and decides what the resulting file says. That split is what makes the merge rules testable
 * without a filesystem.
 */
import { parse as parseToml, stringify as stringifyToml } from 'smol-toml';
import type { RuntimesHarnessKit } from '../../contract/harness-kit.ts';
import { kindOrUndefined } from './harness-kind.ts';
import type { HarnessKind } from './manifest.ts';

/** The config formats the supported harnesses read. */
export type SettingsFormat = 'json' | 'toml';

export type SettingsObject = Readonly<Record<string, unknown>>;

/** What a settings document needs of a harness plugin: the file it reads and its format (`kit.settingsFile`). */
export type SettingsKits = ReadonlyMap<HarnessKind, Pick<RuntimesHarnessKit, 'settingsFile'>>;

/**
 * The document format a harness's settings file is in: its plugin's word (`kit.settingsFile`), or `undefined` when Runtimes has no
 * behaviour for the harness or its plugin gives none (the caller says so by name, and no other harness's format is borrowed).
 */
export function settingsFormatOf(kits: SettingsKits | undefined, harness: string): SettingsFormat | undefined {
  const kind = kindOrUndefined(harness);
  return kind === undefined ? undefined : kits?.get(kind)?.settingsFile?.format;
}

const isPlainObject = (value: unknown): value is SettingsObject =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * Merge `overlay` onto `base`. Nested plain objects merge key by key; every other value — scalar,
 * array, null — is replaced wholesale. Arrays deliberately do not concatenate: a settings list
 * such as `permissions.allow` is a complete statement, and appending to it would make an override
 * unable to *remove* anything.
 */
export function deepMergeSettings(base: SettingsObject, overlay: SettingsObject): SettingsObject {
  const merged: Record<string, unknown> = { ...base };
  for (const [key, overlayValue] of Object.entries(overlay)) {
    const baseValue = merged[key];
    merged[key] =
      isPlainObject(baseValue) && isPlainObject(overlayValue)
        ? deepMergeSettings(baseValue, overlayValue)
        : overlayValue;
  }
  return merged;
}

/** The list at `path`, or `undefined` where something else or nothing stands. */
export const listAt = (document: SettingsObject, path: readonly string[]): readonly unknown[] | undefined => {
  const value = path.reduce<unknown>((at, key) => (isPlainObject(at) ? at[key] : undefined), document);
  return Array.isArray(value) ? value : undefined;
};

/**
 * `overlay` with the lists at `paths` holding what `base` has there as well, once each and the earlier first: for the few lists a
 * harness adds up itself, where the later list must not take the place of the earlier one.
 */
export function withAddedUp(
  base: SettingsObject,
  overlay: SettingsObject,
  paths: readonly (readonly string[])[],
): SettingsObject {
  return paths.reduce<SettingsObject>((document, path) => {
    const earlier = listAt(base, path);
    const later = listAt(document, path);
    if (earlier === undefined || later === undefined) return document;
    const both = path.reduceRight<unknown>((value, key) => ({ [key]: value }), [...new Set([...earlier, ...later])]);
    return deepMergeSettings(document, both as SettingsObject);
  }, overlay);
}

/** Collapse a whole layer stack, left to right. An empty stack is an empty object. */
export function mergeSettingsLayers(layers: readonly SettingsObject[]): SettingsObject {
  return layers.reduce<SettingsObject>((merged, layer) => deepMergeSettings(merged, layer), {});
}

/** Raised when a settings layer is not a document the harness could have read. */
export class SettingsParseError extends Error {
  constructor(
    readonly format: SettingsFormat,
    readonly reason: string,
    /** Where a TOML document stopped (1-based), when the parser said: numbers only, never the line it quoted. */
    readonly line?: number,
    readonly column?: number,
  ) {
    super(`cannot parse ${format} settings: ${reason}`);
    this.name = 'SettingsParseError';
  }
}

/**
 * Parse one settings document. A document whose root is not a table is rejected: a bare array or
 * scalar cannot be merged with anything, and silently discarding it is how a settings layer goes
 * missing without a word.
 */
export function parseSettings(text: string, format: SettingsFormat): SettingsObject {
  let parsed: unknown;
  try {
    parsed = format === 'toml' ? parseToml(text) : JSON.parse(text);
  } catch (error) {
    const at = error as { codeblock?: unknown; line?: unknown; column?: unknown } | null;
    // Only smol-toml's own error says where in the DOCUMENT it stopped; a `SyntaxError` from `JSON.parse` has a `line` of the
    // engine's own source.
    const located = typeof at?.codeblock === 'string' && typeof at.line === 'number' && typeof at.column === 'number';
    // The parser's own message quotes text of the document, so it is never kept: a message names the format and, when the
    // parser said, the line and column. `import.ts` reads the same numbers.
    throw new SettingsParseError(
      format,
      located ? `not valid ${format} (line ${String(at.line)}, column ${String(at.column)})` : `not valid ${format}`,
      ...(located ? [at.line as number, at.column as number] : []),
    );
  }
  if (!isPlainObject(parsed)) {
    throw new SettingsParseError(format, 'the document root must be an object');
  }
  return parsed;
}

/** Serialize merged settings, always with exactly one trailing newline. */
export function serializeSettings(settings: SettingsObject, format: SettingsFormat): string {
  const text = format === 'toml' ? stringifyToml(settings) : JSON.stringify(settings, null, 2);
  return text.endsWith('\n') ? text : `${text}\n`;
}

/** Canonical text of a JSON value (keys sorted), so a member hashes the same however its keys were ordered. */
export function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if (typeof value === 'object' && value !== null) {
    return `{${Object.entries(value)
      .toSorted(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
      .map(([key, member]) => `${JSON.stringify(key)}:${stableJson(member)}`)
      .join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}
