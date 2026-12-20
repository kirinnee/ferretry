import type { SyncChange } from '@ferretry/kernel/contract';
import type { JsonValue } from '@ferretry/std';

/** A change the held value cannot take (a patch to a path that is not there, an append to something that is not a list). */
export class SyncApplyError extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = 'SyncApplyError';
  }
}

type Json = JsonValue;
type Operation =
  | { readonly kind: 'add'; readonly tokens: readonly string[]; readonly value: Json }
  | { readonly kind: 'replace'; readonly tokens: readonly string[]; readonly value: Json }
  | { readonly kind: 'remove'; readonly tokens: readonly string[] };

const isRecord = (value: unknown): value is Record<string, Json> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * What one change does to the value a device holds for an object. Pure: the held value is never changed, a new one is
 * returned. `text` replaces the whole value, `append` adds to the end of a list, `gap` changes nothing (the store
 * records it), and `patch` runs RFC 6902 `add`, `replace` and `remove` in order — all or none.
 */
export function applyChange(value: Json | undefined, change: SyncChange): Json | undefined {
  switch (change.op) {
    case 'text':
      return change.text;
    case 'gap':
      return value;
    case 'append':
      if (value === undefined) return [...change.items];
      if (!Array.isArray(value)) throw new SyncApplyError('an append to a value that is not a list');
      return [...value, ...change.items];
    case 'patch':
      return change.patch.reduce<Json | undefined>((held, raw) => applyOperation(held, parseOperation(raw)), value);
  }
}

function parseOperation(raw: Json): Operation {
  if (!isRecord(raw) || typeof raw.path !== 'string') throw new SyncApplyError('a patch operation without a path');
  const tokens = pointer(raw.path);
  if (raw.op === 'remove') return { kind: 'remove', tokens };
  if ((raw.op === 'add' || raw.op === 'replace') && 'value' in raw)
    return { kind: raw.op, tokens, value: raw.value as Json };
  throw new SyncApplyError('a patch operation this protocol does not carry');
}

/** RFC 6901: `""` is the whole value, `/a/0` its path; `~1` is `/` and `~0` is `~`. */
function pointer(path: string): readonly string[] {
  if (path === '') return [];
  if (!path.startsWith('/')) throw new SyncApplyError('a patch path that is not a pointer');
  return path
    .slice(1)
    .split('/')
    .map(token => token.replaceAll('~1', '/').replaceAll('~0', '~'));
}

function applyOperation(held: Json | undefined, operation: Operation): Json | undefined {
  if (operation.tokens.length === 0) return operation.kind === 'remove' ? undefined : operation.value;
  if (held === undefined) throw new SyncApplyError('a patch to a value that is not there');
  return edit(held, operation.tokens, operation);
}

function edit(node: Json, tokens: readonly string[], operation: Operation): Json {
  const [head = '', ...rest] = tokens;
  if (Array.isArray(node)) return editList(node, head, rest, operation);
  if (isRecord(node)) return editObject(node, head, rest, operation);
  throw new SyncApplyError('a patch through a value that holds nothing');
}

function editList(list: readonly Json[], token: string, rest: readonly string[], operation: Operation): Json {
  const append = token === '-' && rest.length === 0 && operation.kind === 'add';
  const index = append ? list.length : Number(token);
  if (!append && !/^(0|[1-9][0-9]*)$/u.test(token)) throw new SyncApplyError('a patch index that is not a number');
  if (rest.length > 0) {
    const child = list[index];
    if (child === undefined) throw new SyncApplyError('a patch through an index that is not there');
    return list.map((item, at) => (at === index ? edit(child, rest, operation) : item));
  }
  if (operation.kind === 'add') {
    if (index > list.length) throw new SyncApplyError('a patch index past the end of the list');
    return [...list.slice(0, index), operation.value, ...list.slice(index)];
  }
  if (index >= list.length) throw new SyncApplyError('a patch index that is not there');
  return operation.kind === 'replace'
    ? list.map((item, at) => (at === index ? operation.value : item))
    : list.filter((_, at) => at !== index);
}

function editObject(node: Record<string, Json>, key: string, rest: readonly string[], operation: Operation): Json {
  const present = Object.hasOwn(node, key);
  if (rest.length > 0) {
    if (!present) throw new SyncApplyError('a patch through a key that is not there');
    return { ...node, [key]: edit(node[key] as Json, rest, operation) };
  }
  if (operation.kind === 'add') return { ...node, [key]: operation.value };
  if (!present) throw new SyncApplyError('a patch to a key that is not there');
  if (operation.kind === 'replace') return { ...node, [key]: operation.value };
  const { [key]: _removed, ...kept } = node;
  return kept;
}
