import { err, ok, type Result } from '@ferretry/std';
import type { JsonlRecords, StateDamage, StateFileDef } from '../../contract/index.ts';
import { damageOf, decodeJson, describeBytes, describeFault, jsonCapOf, openDocument, shapeOf } from './format.ts';
import type { HostFs } from './host-fs.ts';
import { JsonlScanner, MAX_JSONL_RECORD_BYTES, scanJsonl } from './jsonl-scan.ts';
import { JSONL_CHUNK_BYTES } from './stream-lines.ts';
import { checkSqlite, type SqliteFiles } from './sqlite-store.ts';

/**
 * Reading one declared file with its format check — no policy applied. The port turns a damage into an error or a
 * narrower reading; boot (`openPluginState`) only wants the damage.
 */

/** A JSON read+parse longer than this is a slice the log names (CORE-1b): the parse runs on the main thread. */
export const SLOW_JSON_READ_MS = 20;

/** Thrown inside the bounded read when the file turned out bigger than its cap; never leaves this module. */
class GrewPastCap extends Error {}

/** One JSON document whose read+parse took longer than {@link SLOW_JSON_READ_MS}. */
export interface SlowJsonRead {
  /** The declared store's name. */
  readonly store: string;
  /** `state/<plugin>/<path>`. */
  readonly label: string;
  readonly bytes: number;
  readonly ms: number;
}

/** What times a JSON read: a monotonic clock in milliseconds and where a slow one is told. */
export interface JsonReadMeter {
  readonly now: () => number;
  readonly slow: (event: SlowJsonRead) => void;
}

/**
 * A JSON document: `undefined` when the file does not exist and is not `required`. With a `meter`, the read and the
 * parse together are timed and one over {@link SLOW_JSON_READ_MS} is told to it, with the store id.
 *
 * A file over its store's cap (4 MiB unless the store declares another) is looked at, never read: this rejects with a
 * sentence naming the store, the size and the cap, and the file is left exactly as it was (a refusal is not damage).
 */
export async function readJsonDocument<Shape>(
  fs: HostFs,
  def: StateFileDef<string, Shape>,
  path: string,
  label: string,
  meter?: JsonReadMeter,
): Promise<Result<Shape | undefined, StateDamage>> {
  const began = meter?.now();
  let text: string | undefined;
  let size: number | undefined;
  try {
    size = (await fs.info(path))?.size;
  } catch (error) {
    return err(damageOf(label, 'io', describeFault(error)));
  }
  const cap = jsonCapOf(def);
  if (size !== undefined && size > cap)
    throw new RangeError(
      `${label} (state ${def.name}) holds ${describeBytes(size)}, over its ${describeBytes(cap)} limit, so Ferretry did not read it and will not use it. Nothing was changed or deleted. To use this part again, make the file smaller or move it out of the way, then restart Ferretry; everything else keeps running.`,
    );
  try {
    // Bounded: a file that grew (or was replaced by a bigger one) since the stat above is never read whole.
    const tail = await fs.readTail(path, cap + 1);
    if (tail === undefined) text = undefined;
    else if (tail.from > 0 || tail.bytes.byteLength > cap) throw new GrewPastCap();
    else text = new TextDecoder().decode(tail.bytes);
  } catch (error) {
    if (error instanceof GrewPastCap)
      throw new RangeError(
        `${label} (state ${def.name}) holds more than its ${describeBytes(cap)} limit (it grew while being read), so Ferretry did not read it and will not use it. Nothing was changed or deleted. To use this part again, make the file smaller or move it out of the way, then restart Ferretry; everything else keeps running.`,
      );
    return err(damageOf(label, 'io', describeFault(error)));
  }
  if (text === undefined) return def.required === true ? err(damageOf(label, 'missing')) : ok(undefined);
  const decoded = decodeJson(def, label, text);
  if (meter !== undefined && began !== undefined) {
    const ms = meter.now() - began;
    if (ms > SLOW_JSON_READ_MS) meter.slow({ store: def.name, label, bytes: size ?? 0, ms });
  }
  return decoded;
}

/** A JSONL file's records, format by format. A torn last line is ignored; any other bad line damages the file. */
export async function readJsonlRecords<Shape>(
  fs: HostFs,
  def: StateFileDef<string, Shape>,
  path: string,
  label: string,
): Promise<Result<readonly Shape[], StateDamage>> {
  let bytes: Uint8Array | undefined;
  try {
    bytes = await fs.readBytes(path);
  } catch (error) {
    return err(damageOf(label, 'io', describeFault(error)));
  }
  if (bytes === undefined) return def.required === true ? err(damageOf(label, 'missing')) : ok([]);
  const scan = scanJsonl(bytes);
  const problem = scan.problems[0];
  if (problem !== undefined) return err(damageOf(label, 'unparsable', `line ${problem.line}: ${problem.message}`));
  const shapes: Shape[] = [];
  for (const record of scan.records) {
    const opened = openDocument(def, `${label} line ${record.line}`, record.value);
    if (!opened.ok) return err({ ...opened.error, file: label });
    const shape = shapeOf(def, `${label} line ${record.line}`, opened.value);
    if (!shape.ok) return err({ ...shape.error, file: label });
    shapes.push(shape.value);
  }
  return ok(shapes);
}

/**
 * A JSONL file's records line by line: a line that does not parse or check is counted in `unreadable` and skipped.
 * With `maxBytes`, only the end of the file is read, and a line the window cut at its start is dropped. Only an io
 * fault (or a `required` file that is missing) is a damage.
 */
export async function readJsonlLines<Shape>(
  fs: HostFs,
  def: StateFileDef<string, Shape>,
  path: string,
  label: string,
  maxBytes?: number,
): Promise<Result<JsonlRecords<Shape>, StateDamage>> {
  let bytes: Uint8Array | undefined;
  try {
    if (maxBytes === undefined) bytes = await fs.readBytes(path);
    else {
      // One byte of lookbehind distinguishes a cut line from a window starting exactly after a newline.
      const tail = await fs.readTail(path, maxBytes + 1);
      if (tail !== undefined) {
        const skip = tail.from === 0 ? Math.max(0, tail.bytes.byteLength - maxBytes) : 1;
        const window = tail.bytes.subarray(skip);
        const completeStart = skip === 0 || tail.bytes[skip - 1] === 0x0a;
        const firstBreak = completeStart ? -1 : window.indexOf(0x0a);
        bytes = completeStart ? window : firstBreak < 0 ? new Uint8Array() : window.subarray(firstBreak + 1);
      }
    }
  } catch (error) {
    return err(damageOf(label, 'io', describeFault(error)));
  }
  if (bytes === undefined)
    return def.required === true ? err(damageOf(label, 'missing')) : ok({ records: [], unreadable: 0 });
  const scan = scanJsonl(bytes);
  let unreadable = scan.problems.length;
  const records: Shape[] = [];
  for (const record of scan.records) {
    const opened = openDocument(def, `${label} line ${record.line}`, record.value);
    const shape = opened.ok ? shapeOf(def, `${label} line ${record.line}`, opened.value) : opened;
    if (shape.ok) records.push(shape.value);
    else unreadable += 1;
  }
  return ok({ records, unreadable });
}

/** Opaque bytes (`secret`, `opaque`): present or not, never parsed. */
export async function readBytesFile(
  fs: HostFs,
  def: StateFileDef,
  path: string,
  label: string,
): Promise<Result<Uint8Array | undefined, StateDamage>> {
  try {
    const bytes = await fs.readBytes(path);
    if (bytes === undefined && def.required === true) return err(damageOf(label, 'missing'));
    return ok(bytes);
  } catch (error) {
    return err(damageOf(label, 'io', describeFault(error)));
  }
}

/**
 * What {@link readJsonlRecords} would say about a JSONL file, without holding it: the file streams through the line
 * scan and each record is checked and dropped, so a journal of any size costs one chunk and one record. The verdict
 * is the same: a bad line anywhere wins over a record that fails its schema, whichever comes first.
 */
async function inspectJsonlFile(
  fs: HostFs,
  def: StateFileDef,
  path: string,
  label: string,
): Promise<StateDamage | undefined> {
  let problem: string | undefined;
  let rejected: StateDamage | undefined;
  const scanner = new JsonlScanner({
    record: record => {
      if (rejected !== undefined) return;
      const at = `${label} line ${record.line}`;
      const opened = openDocument(def, at, record.value);
      const shape = opened.ok ? shapeOf(def, at, opened.value) : opened;
      if (!shape.ok) rejected = { ...shape.error, file: label };
    },
    problem: found => {
      problem ??= `line ${found.line}: ${found.message}`;
    },
    tornTail: () => undefined,
  });
  try {
    const found = await fs.streamBytes(path, JSONL_CHUNK_BYTES, chunk => scanner.push(chunk), MAX_JSONL_RECORD_BYTES);
    if (!found) return def.required === true ? damageOf(label, 'missing') : undefined;
  } catch (error) {
    return damageOf(label, 'io', describeFault(error));
  }
  scanner.end();
  return problem === undefined ? rejected : damageOf(label, 'unparsable', problem);
}

/** Whatever is wrong with one file on disk, or `undefined`: what boot asks of each declared file. */
export async function inspectStateFile(
  fs: HostFs,
  def: StateFileDef,
  path: string,
  label: string,
  sqliteFiles: SqliteFiles,
): Promise<StateDamage | undefined> {
  switch (def.store) {
    case 'json': {
      // A document over its cap is refused unread (it rejects); at boot that is the file's damage, never a crash.
      try {
        const read = await readJsonDocument(fs, def, path, label);
        return read.ok ? undefined : read.error;
      } catch (error) {
        // The refusal already says the store, the size, the cap and the way out; it is the whole sentence.
        return { file: label, reason: 'io', sentence: describeFault(error) };
      }
    }
    case 'jsonl':
      return inspectJsonlFile(fs, def, path, label);
    case 'sqlite': {
      if ((await fs.info(path)) === undefined) return def.required === true ? damageOf(label, 'missing') : undefined;
      return checkSqlite(def, path, label, sqliteFiles);
    }
    case 'sqlite-cache':
      return undefined;
    case 'secret':
    case 'opaque': {
      // Presence only: a secret is never read just to be checked.
      try {
        const info = await fs.info(path);
        return info === undefined && def.required === true ? damageOf(label, 'missing') : undefined;
      } catch (error) {
        return damageOf(label, 'io', describeFault(error));
      }
    }
  }
}
