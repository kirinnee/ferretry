import { err, ok, type Result } from '@ferretry/std';
import { stepOf, type StateDamage, type StateFileDef } from '../../contract/index.ts';

/**
 * The one-format rule (§9.3 "One file at a time"): a reader accepts EXACTLY the format its definition names. Every
 * JSON document and every JSONL line is an object whose first key is `"format": <n>`; the port stamps it on write
 * and strips it on read, so a schema describes the document WITHOUT `format` (a schema that names `format` itself
 * is tried second and works too).
 *
 * Pure.
 */

type Reason = StateDamage['reason'];

/** The folder-relative label every damage names: `state/<id>/<path>`. */
export const stateLabel = (pluginId: string, relativePath: string): string => `state/${pluginId}/${relativePath}`;

const SENTENCES: Readonly<Record<Reason, (label: string, detail: string) => string>> = {
  unparsable: (label, detail) =>
    `${label} cannot be read (${detail}), so Ferretry will not use it. Nothing was changed or deleted: restore the file from a backup.`,
  no_format: label =>
    `${label} has no "format" number, so Ferretry will not use it. Nothing was changed or deleted: restore the file from a backup.`,
  lower_format: (label, detail) =>
    `${label} was written in an older format (${detail}), so Ferretry will not use it. Nothing was changed or deleted.`,
  higher_format: (label, detail) =>
    `${label} was written by a newer Ferretry (format ${detail}), so this one will not use it. Update Ferretry to read it.`,
  schema: (label, detail) =>
    `${label} does not hold what Ferretry expects (${detail}), so Ferretry will not use it. Nothing was changed or deleted: restore the file from a backup.`,
  missing: label =>
    `${label} is missing, and Ferretry cannot start this part without it. Nothing was changed: restore the file from a backup.`,
  io: (label, detail) => `${label} could not be read (${detail}), so Ferretry will not use it. Nothing was changed.`,
  upgrade_failed: (label, detail) =>
    `${label} could not be upgraded to this version's format (${detail}), so Ferretry will not use it. Nothing was changed or deleted: the file is exactly as it was.`,
  too_old: (label, detail) =>
    `${label} was written in a format too old to upgrade (${detail}), so Ferretry will not use it. Nothing was changed or deleted. Run the Ferretry release in between once so it can upgrade the file, or restore a newer backup.`,
};

export function damageOf(label: string, reason: Reason, detail = ''): StateDamage {
  return { file: label, reason, sentence: SENTENCES[reason](label, detail) };
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export const describeFault = (error: unknown): string =>
  error instanceof Error ? error.message.split('\n')[0] || error.name : String(error);

/** Check the `format` of a decoded document and hand back the rest of it. */
export function openDocument(
  def: StateFileDef,
  label: string,
  decoded: unknown,
): Result<Record<string, unknown>, StateDamage> {
  if (!isRecord(decoded)) return err(damageOf(label, 'no_format'));
  const { format, ...rest } = decoded;
  if (typeof format !== 'number' || !Number.isInteger(format)) return err(damageOf(label, 'no_format'));
  if (format < def.format) {
    const step = stepOf(def);
    // One step reaches N from N-1 only: a file older than that is too old to upgrade, and is never touched.
    if (step !== undefined && format < step.from)
      return err(
        damageOf(label, 'too_old', `format ${format}; this release upgrades from ${step.from} and reads ${def.format}`),
      );
    return err(damageOf(label, 'lower_format', `format ${format}; this release reads ${def.format}`));
  }
  if (format > def.format) return err(damageOf(label, 'higher_format', String(format)));
  return ok(rest);
}

/** The schema's reading of a document body, or the damage that says why it was refused. */
export function shapeOf<Shape>(
  def: StateFileDef<string, Shape>,
  label: string,
  body: Record<string, unknown>,
): Result<Shape, StateDamage> {
  const shaped = shapeFault(def, body);
  return shaped.ok ? ok(shaped.value) : err(damageOf(label, 'schema', shaped.error));
}

/** {@link shapeOf} with the fault as its words (the first issue, with its path) rather than as a damage. */
export function shapeFault<Shape>(
  def: StateFileDef<string, Shape>,
  body: Record<string, unknown>,
): Result<Shape, string> {
  if (def.schema === undefined) return ok(body as Shape);
  const bare = def.schema.safeParse(body);
  if (bare.success) return ok(bare.data);
  const stamped = def.schema.safeParse({ format: def.format, ...body });
  if (stamped.success) return ok(stamped.data);
  // `openDocument` strips `format`, so a schema that NAMES it always fails the bare attempt on `format` itself and
  // hides the real fault. Then the stamped attempt is the honest one: report ITS first issue (path and message).
  const namesFormat = bare.error.issues.some(issue => issue.path.length === 1 && issue.path[0] === 'format');
  const first = (namesFormat ? stamped.error : bare.error).issues[0];
  const where = first === undefined || first.path.length === 0 ? '' : `${first.path.join('.')}: `;
  return err(`${where}${first?.message ?? 'invalid'}`);
}

/** Decode one JSON document's text: parse, then format, then schema. */
export function decodeJson<Shape>(
  def: StateFileDef<string, Shape>,
  label: string,
  text: string,
): Result<Shape, StateDamage> {
  let decoded: unknown;
  try {
    decoded = JSON.parse(text);
  } catch (error) {
    return err(damageOf(label, 'unparsable', describeFault(error)));
  }
  const opened = openDocument(def, label, decoded);
  return opened.ok ? shapeOf(def, label, opened.value) : opened;
}

/** The most bytes one JSON document may hold when its store declares no `maxBytes` (CORE-1b): the host parses it on the main thread. */
export const DEFAULT_MAX_JSON_BYTES = 4 * 1024 * 1024;

/** The most bytes one document of this store may hold. */
export const jsonCapOf = (def: StateFileDef): number => def.maxBytes ?? DEFAULT_MAX_JSON_BYTES;

/** A size in words a person reads: `4 MiB`, `1 KiB`, `300 bytes`. */
export function describeBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${Math.round((bytes / (1024 * 1024)) * 10) / 10} MiB`;
  if (bytes >= 1024) return `${Math.round((bytes / 1024) * 10) / 10} KiB`;
  return `${bytes} bytes`;
}

/** The document text a write lands: `"format"` first, then the value's own keys, one record per line for JSONL. A json document over its store's cap is refused. */
export function encodeDocument(def: StateFileDef, value: unknown, pretty: boolean): string {
  if (!isRecord(value)) throw new TypeError(`state ${def.name}: a JSON document is an object (it carries "format")`);
  if (def.schema !== undefined) {
    const { format: _own, ...bare } = value;
    if (!def.schema.safeParse(bare).success && !def.schema.safeParse({ format: def.format, ...bare }).success)
      throw new TypeError(`state ${def.name}: the value does not satisfy its schema`);
  }
  const { format: _dropped, ...rest } = value;
  const text = JSON.stringify({ format: def.format, ...rest }, null, pretty ? 2 : undefined);
  if (def.store === 'json') {
    const cap = jsonCapOf(def);
    // A JSON document is mostly ASCII, so the length is a floor: only a text that might be over the cap is counted exactly.
    // The file is the text plus the newline every json write ends with, so that byte counts: what lands must read back.
    const size = (text.length > cap / 4 ? new TextEncoder().encode(text).byteLength : text.length) + 1;
    if (size > cap)
      throw new RangeError(
        `state ${def.name} (${def.path}) would hold ${describeBytes(size)}, over its ${describeBytes(cap)} limit, so Ferretry did not write it. Nothing was changed: keep less in this one document, or split it into several.`,
      );
  }
  return text;
}
