import { err, ok } from '@ferretry/std';
import type { JsonlRecords, StateFileDef, StateRead } from '../../contract/index.ts';
import { MAX_STATE_TAIL_BYTES } from '../../contract/index.ts';
import { damageOf, describeFault, openDocument, shapeOf } from './format.ts';
import type { HostFs } from './host-fs.ts';
import { scanJsonl } from './jsonl-scan.ts';

/** A decision read sees the WHOLE bounded log, including torn records; it never narrows faults into emptiness. */
export function checkedJsonlBytes<Shape>(
  def: StateFileDef<string, Shape>,
  label: string,
  bytes: Uint8Array | undefined,
  maxBytes: number,
  from = 0,
): StateRead<JsonlRecords<Shape>> {
  if (def.store !== 'jsonl') throw new TypeError(`state ${def.name}: only a jsonl file has checked records`);
  if (!Number.isInteger(maxBytes) || maxBytes < 1 || maxBytes > MAX_STATE_TAIL_BYTES)
    throw new TypeError(`state ${def.name}: checked records read 1 to ${MAX_STATE_TAIL_BYTES} bytes`);
  if (bytes === undefined) return def.required === true ? err(damageOf(label, 'missing')) : ok(undefined);
  if (from > 0 || bytes.byteLength > maxBytes)
    return err(damageOf(label, 'io', `the log exceeds its ${maxBytes} byte checked-read limit`));
  const scan = scanJsonl(bytes);
  let unreadable = scan.problems.length + Number(scan.tornTail);
  const records: Shape[] = [];
  for (const record of scan.records) {
    const at = `${label} line ${record.line}`;
    const opened = openDocument(def, at, record.value);
    const shape = opened.ok ? shapeOf(def, at, opened.value) : opened;
    if (shape.ok) records.push(shape.value);
    else unreadable += 1;
  }
  return ok({ records, unreadable, ...(scan.tornTail ? { tornTail: true as const } : {}) });
}

/** One bounded filesystem read also establishes absence, avoiding a separate version/read race. */
export async function readCheckedJsonl<Shape>(
  fs: HostFs,
  def: StateFileDef<string, Shape>,
  path: string,
  label: string,
  maxBytes: number,
): Promise<StateRead<JsonlRecords<Shape>>> {
  // Validate before touching the filesystem, including for an absent file.
  checkedJsonlBytes(def, label, undefined, maxBytes);
  let tail: Awaited<ReturnType<HostFs['readTail']>>;
  try {
    tail = await fs.readTail(path, maxBytes + 1);
  } catch (error) {
    return err(damageOf(label, 'io', describeFault(error)));
  }
  return checkedJsonlBytes(def, label, tail?.bytes, maxBytes, tail?.from);
}
