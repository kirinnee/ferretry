import { MAX_SECRET_VALUE_LENGTH } from '@ferretry/core-vault/contract';
import { type AcpRecord, MAX_TOOL_PAYLOAD } from '../../contract/index.ts';

/**
 * A TOOL'S INPUT OR OUTPUT ON ITS WAY INTO THE CHAT'S FILE. The fold keeps the beginning of the VALUE ({@link Payload}) and the record
 * carries it; the one place that writes makes the text of it ({@link finishedRecord}). What the walk does not reach is not held in
 * memory, so a tool that answers megabytes costs what a record costs.
 */
type Payload =
  | { readonly kind: 'text'; readonly text: string; readonly cut: boolean }
  /** A number, `true`, `false` or `null`, as JSON writes it. */
  | { readonly kind: 'plain'; readonly json: string }
  | { readonly kind: 'list'; readonly items: readonly Payload[]; readonly cut: boolean }
  | {
      readonly kind: 'object';
      readonly fields: readonly (readonly [name: string, value: Payload])[];
      readonly cut: boolean;
    };

/** How many characters of a value are kept until its text is made. */
export const PAYLOAD_BUDGET = MAX_TOOL_PAYLOAD + MAX_SECRET_VALUE_LENGTH;
/** How deep lists and objects are followed: the walk ends there, as it does at the budget. */
const MAX_DEPTH = 200;
const SHORTENED = '…[truncated]';

/** A copy of its own: a slice would keep the whole text it was taken from in memory. */
const copied = (text: string): string => JSON.parse(JSON.stringify(text)) as string;

/** The beginning of a value, walked once and in the order JSON writes it, until {@link PAYLOAD_BUDGET} characters are together. */
function payloadOf(value: unknown): Payload | undefined {
  if (value === undefined || value === null) return undefined;
  let left = PAYLOAD_BUDGET;
  const textOf = (text: string): Payload => {
    const cut = text.length > left;
    const kept = cut ? copied(text.slice(0, left)) : text;
    left -= kept.length;
    return { kind: 'text', text: kept, cut };
  };
  // Every node costs a character more than its text, so a value of nothing but empty lists ends too.
  const walk = (node: unknown, depth: number): Payload => {
    left = depth > MAX_DEPTH ? 0 : left - 1;
    if (typeof node === 'string') return textOf(node);
    if (Array.isArray(node)) {
      const items: Payload[] = [];
      for (const item of node) {
        if (left <= 0) break;
        items.push(walk(item, depth + 1));
      }
      return { kind: 'list', items, cut: left <= 0 };
    }
    if (typeof node === 'object' && node !== null) {
      const fields: (readonly [string, Payload])[] = [];
      for (const [name, field] of Object.entries(node)) {
        if (field === undefined) continue;
        if (left <= name.length) {
          left = 0;
          break;
        }
        left -= name.length;
        fields.push([name, walk(field, depth + 1)]);
      }
      return { kind: 'object', fields, cut: left <= 0 };
    }
    const json = JSON.stringify(node) ?? 'null';
    left -= json.length;
    return { kind: 'plain', json };
  };
  return typeof value === 'string' ? textOf(value) : walk(value, 0);
}

/** The runner's own mask, which knows its values before the vault is asked: `draft` also leaves out an end that could be the start of one. */
export interface Scrub {
  readonly text: (input: string) => string;
  readonly draft: (input: string) => string;
}

/** The same value with every text and name in it scrubbed. */
function scrubbed(payload: Payload, scrub: Scrub): Payload {
  switch (payload.kind) {
    case 'text':
      return { ...payload, text: payload.cut ? scrub.draft(payload.text) : scrub.text(payload.text) };
    case 'plain':
      return payload;
    case 'list':
      return { ...payload, items: payload.items.map(item => scrubbed(item, scrub)) };
    case 'object':
      return { ...payload, fields: payload.fields.map(([name, value]) => [scrub.text(name), scrubbed(value, scrub)]) };
  }
}

/** What finishing asks of a mask. */
export interface PayloadMask {
  readonly text: (input: string) => Promise<string>;
  /** `masked` without its end where that could be the start of a secret: `input` is the text it was made of, and goes on where nobody sees. */
  readonly held: (input: string, masked: string) => string;
}

/** Whether the walk ended inside this value: what comes after it is not written, not even the brackets that would close it. */
const isCut = (payload: Payload): boolean => payload.kind !== 'plain' && payload.cut;

/** The value as JSON writes it, each text masked by itself first; one the walk ended in stays open. */
async function jsonOf(payload: Payload, mask: PayloadMask): Promise<string> {
  switch (payload.kind) {
    case 'plain':
      return payload.json;
    case 'text': {
      const masked = await mask.text(payload.text);
      return payload.cut ? JSON.stringify(mask.held(payload.text, masked)).slice(0, -1) : JSON.stringify(masked);
    }
    case 'list': {
      const parts: string[] = [];
      for (const item of payload.items) parts.push(await jsonOf(item, mask));
      return `[${parts.join(',')}${payload.cut ? '' : ']'}`;
    }
    case 'object': {
      const parts: string[] = [];
      for (const [name, value] of payload.fields)
        parts.push(`${JSON.stringify(await mask.text(name))}:${await jsonOf(value, mask)}`);
      return `{${parts.join(',')}${payload.cut ? '' : '}'}`;
    }
  }
}

/** What a tool's record carries until it is finished: its value, and the runner's masks that went over it. */
interface Carried {
  readonly payload: Payload;
  readonly scrubs: readonly Scrub[];
}

/** The text of a record, the last step of all being its length. Text alone is itself; anything else is the JSON of it. */
async function finished({ payload, scrubs }: Carried, mask: PayloadMask): Promise<string> {
  const cut = isCut(payload);
  const text =
    payload.kind === 'text'
      ? payload.text
      : scrubs.reduce((json, scrub) => (cut ? scrub.draft(json) : scrub.text(json)), await jsonOf(payload, mask));
  const masked = await mask.text(text);
  const shown = cut ? mask.held(text, masked) : masked;
  return cut || shown.length > MAX_TOOL_PAYLOAD ? `${shown.slice(0, MAX_TOOL_PAYLOAD)}${SHORTENED}` : shown;
}

const CARRIED = Symbol('carried');
/** A tool's record whose text is not finished: the text it has is the kept value as it came, and may be longer than a file takes. */
type Unfinished = AcpRecord & { readonly [CARRIED]?: Carried };

const rawJson = (payload: Payload): string => {
  switch (payload.kind) {
    case 'plain':
      return payload.json;
    case 'text':
      return JSON.stringify(payload.text);
    case 'list':
      return `[${payload.items.map(rawJson).join(',')}]`;
    case 'object':
      return `{${payload.fields.map(([name, value]) => `${JSON.stringify(name)}:${rawJson(value)}`).join(',')}}`;
  }
};
const rawText = (payload: Payload): string => (payload.kind === 'text' ? payload.text : rawJson(payload));

/** The part of a tool's record that `value` is: nothing, or its text (not finished) with the value beside it. */
export function unfinished(field: 'input' | 'output', value: unknown): Partial<Record<'input' | 'output', string>> {
  const payload = payloadOf(value);
  if (payload === undefined) return {};
  const carried: Carried = { payload, scrubs: [] };
  const text = rawText(payload);
  return Object.assign(field === 'input' ? { input: text } : { output: text }, { [CARRIED]: carried });
}

/** `change` over a record, and `scrub` over the value it carries. */
export function scrubRecord(record: AcpRecord, change: (record: AcpRecord) => AcpRecord, scrub: Scrub): AcpRecord {
  const carried = (record as Unfinished)[CARRIED];
  if (carried === undefined) return change(record);
  const next: Carried = { payload: scrubbed(carried.payload, scrub), scrubs: [...carried.scrubs, scrub] };
  return Object.assign({}, change(record), { [CARRIED]: next });
}

/** Whether a record of a file says that its text goes on. */
export const goesOn = (record: AcpRecord): boolean =>
  (record.kind === 'tool' ? record.input : record.kind === 'tool-update' ? record.output : undefined)?.endsWith(
    SHORTENED,
  ) === true;

/** A record of a file as it is read: one whose text says that it goes on ends where nothing could be the start of a secret. */
export async function shownRecord(record: AcpRecord, mask: PayloadMask): Promise<AcpRecord> {
  const shown = async (text: string): Promise<string> => {
    const kept = text.slice(0, -SHORTENED.length);
    return `${mask.held(kept, await mask.text(kept))}${SHORTENED}`;
  };
  if (!goesOn(record)) return record;
  if (record.kind === 'tool' && record.input !== undefined) return { ...record, input: await shown(record.input) };
  if (record.kind === 'tool-update' && record.output !== undefined)
    return { ...record, output: await shown(record.output) };
  return record;
}

/** The record as a file holds it: its text finished, the value beside it gone. One that carries none is itself. */
export async function finishedRecord(record: AcpRecord, mask: PayloadMask): Promise<AcpRecord> {
  const { [CARRIED]: carried, ...rest } = record as Unfinished;
  if (carried === undefined) return record;
  const text = await finished(carried, mask);
  return { ...rest, ...(record.kind === 'tool' ? { input: text } : { output: text }) } as AcpRecord;
}
