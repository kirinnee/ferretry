import { z } from 'zod';
import { FORWARD_NAME_MAX_CHARS, splitId, validForwardName } from '../../contract/bus/forward-id.ts';
import { PluginIdSchema } from '../../contract/ids.ts';
import {
  BUS_ERROR_SENTENCES,
  BUS_HEARTBEAT_RANGE,
  BUS_LIMITS,
  BUS_PROTOCOL,
  HELLO_REFUSALS,
  HOST_METHODS,
  type BusError,
  type BusErrorCode,
  type BusLimits,
  type HostToProcessFrame,
  type ProcessToHostFrame,
} from '../../contract/bus/index.ts';

/**
 * THE BUS'S ONE PARSE POINT. Every inbound frame is `unknown` until it passes here; a frame that does not parse closes
 * the bus `malformed` (docs/process-bus.md "Frames"). Strict objects: an unknown key is a malformed frame, so a process
 * cannot smuggle a `principal` onto its own request (its schema has none).
 *
 * Strings are bounded because what a caller names is what the answer memory keeps: an id or a method may not be
 * a megabyte. The brands on the frame types are compile-time only, so the parsed value is cast to them once, here.
 */
const word = (max: number) => z.string().min(1).max(max);
/** One namespace is separate from the full raw id budget, bounded and unambiguous on the first slash. */
const exchangeId = (rawMax: number) =>
  word(rawMax + FORWARD_NAME_MAX_CHARS + 1).refine(id => {
    if (id.length <= rawMax) return true;
    const split = splitId(id);
    return split !== undefined && validForwardName(split.name) && split.id.length <= rawMax;
  });
const requestId = exchangeId(128);
const methodName = word(128);
const streamId = exchangeId(64);
const payload = z.custom<unknown>(value => value !== undefined);
const count = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);

const CODES = Object.keys(BUS_ERROR_SENTENCES) as [BusErrorCode, ...BusErrorCode[]];

/** An error from the wire: a fixed code gets its FIXED sentence back, so no peer's text rides in on one (rule 5). */
const error = z
  .strictObject({ code: z.enum(CODES), reason: word(64).optional(), sentence: z.string().max(500) })
  .transform((raw): BusError => {
    if (raw.code === 'refused') return { code: 'refused', reason: raw.reason ?? 'refused', sentence: raw.sentence };
    return { code: raw.code, sentence: BUS_ERROR_SENTENCES[raw.code] };
  });

const result = z.union([
  z.strictObject({ ok: z.literal(true), value: payload }),
  z.strictObject({ ok: z.literal(false), error }),
]);

const version = z.strictObject({ epoch: count, seq: count });
// The same union as `HostPrincipal`: a kind names exactly its own id, so a `host` without a host id does not parse.
const principal = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('owner') }),
  z.strictObject({ kind: z.literal('device'), deviceId: word(128) }),
  z.strictObject({ kind: z.literal('agent'), ferretId: word(128) }),
  z.strictObject({ kind: z.literal('host'), hostId: word(64) }),
]);
const fence = z.strictObject({ target: word(256), generation: count });

const request = {
  t: z.literal('req'),
  id: requestId,
  caller: PluginIdSchema,
  method: methodName,
  body: payload,
  fence: fence.optional(),
  deadlineMs: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
};

const response = { t: z.literal('res'), id: requestId, caller: PluginIdSchema, result, replayed: z.boolean() };
const cancel = { t: z.literal('cancel'), id: requestId, caller: PluginIdSchema };

const exchange = [
  z.strictObject({ t: z.literal('evt'), topic: word(128), body: payload }),
  z.strictObject({
    t: z.literal('stream-open'),
    stream: streamId,
    caller: PluginIdSchema,
    topic: word(128),
    from: z.union([z.literal('none'), version]),
    window: z.number().int().min(1).max(BUS_LIMITS.maxStreamWindow),
  }),
  z.strictObject({ t: z.literal('stream-item'), stream: streamId, version, body: payload }),
  z.strictObject({ t: z.literal('stream-reset'), stream: streamId, version, page: payload, more: z.boolean() }),
  z.strictObject({
    t: z.literal('stream-credit'),
    stream: streamId,
    n: z.number().int().min(1).max(BUS_LIMITS.maxStreamWindow),
  }),
  z.strictObject({ t: z.literal('stream-end'), stream: streamId, error: error.optional() }),
  z.strictObject({ t: z.literal('stream-close'), stream: streamId }),
] as const;

/** The limits a welcome may carry: each at or under its ceiling; the beat pair anywhere inside its range. */
const limits = z
  .strictObject(
    Object.fromEntries(Object.keys(BUS_LIMITS).map(key => [key, z.number().int().min(1)])) as {
      [K in keyof BusLimits]: z.ZodNumber;
    },
  )
  .refine(
    (given: BusLimits) =>
      (Object.keys(BUS_LIMITS) as (keyof BusLimits)[]).every(key =>
        key === 'heartbeatMs' || key === 'missedBeats' ? true : given[key] <= BUS_LIMITS[key],
      ) &&
      given.heartbeatMs >= BUS_HEARTBEAT_RANGE.heartbeatMs.min &&
      given.heartbeatMs <= BUS_HEARTBEAT_RANGE.heartbeatMs.max &&
      given.missedBeats >= BUS_HEARTBEAT_RANGE.missedBeats.min &&
      given.missedBeats <= BUS_HEARTBEAT_RANGE.missedBeats.max,
  );

const hello = z.strictObject({
  t: z.literal('hello'),
  // A well-formed numeric version reaches admission, which sends the specific protocol-mismatch refusal.
  protocol: count,
  build: z.string().regex(/^[0-9a-f]{64}$/),
  identity: z.strictObject({ kind: word(64), owner: PluginIdSchema, instance: word(64), epoch: count }),
});
const welcome = z.strictObject({
  t: z.literal('welcome'),
  protocol: z.literal(BUS_PROTOCOL),
  grants: z.strictObject({
    roots: z.array(z.strictObject({ name: word(64), path: word(4096), access: z.literal('read') })).max(64),
    masks: z.boolean(),
    state: z.array(z.strictObject({ name: word(128), path: word(4096) })).max(64),
  }),
  hostMethods: z.array(z.enum(HOST_METHODS)).max(HOST_METHODS.length),
  limits,
  budget: z.strictObject({ crashes: count, of: count, windowMs: count }),
});
const refused = z.strictObject({
  t: z.literal('refused'),
  code: z.enum(Object.keys(HELLO_REFUSALS) as [keyof typeof HELLO_REFUSALS, ...(keyof typeof HELLO_REFUSALS)[]]),
  sentence: z.string().max(500),
});

const toHost = z.discriminatedUnion('t', [
  hello,
  z.strictObject({ t: z.literal('beat'), n: count }),
  z.strictObject({ t: z.literal('unwell'), sentence: z.string().max(500) }),
  z.strictObject({ t: z.literal('drained') }),
  z.strictObject(request),
  // a process echoes the principal of the host request it answers, never anything else
  z.strictObject({ ...response, principal: principal.optional() }),
  z.strictObject(cancel),
  ...exchange,
]);
const toProcess = z.discriminatedUnion('t', [
  welcome,
  refused,
  z.strictObject({ t: z.literal('drain'), deadlineMs: z.number().int().min(1).max(BUS_LIMITS.drainMs) }),
  z.strictObject({ ...request, principal }),
  z.strictObject(response),
  z.strictObject({ ...cancel, principal: principal.optional() }),
  ...exchange,
]);

/** What the HOST accepts from a process, or `undefined` when it does not parse. */
export function parseProcessFrame(raw: unknown): ProcessToHostFrame | undefined {
  const parsed = toHost.safeParse(raw);
  return parsed.success ? (parsed.data as unknown as ProcessToHostFrame) : undefined;
}

/** What a PROCESS accepts from its host, or `undefined` when it does not parse. */
export function parseHostFrame(raw: unknown): HostToProcessFrame | undefined {
  const parsed = toProcess.safeParse(raw);
  return parsed.success ? (parsed.data as unknown as HostToProcessFrame) : undefined;
}
