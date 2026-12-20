import { z } from 'zod';

/**
 * The link's wire (docs/remotes.md is the prose; this is the table). A worker machine dials OUT to
 * `GET /v1/remotes/link` as a stream session. TEXT frames are this file's control messages, in a fixed order:
 * the worker's `hello`, the daemon's `welcome` (a refusal is a close whose reason is the sentence). After `welcome`, BINARY frames are the
 * process bus's bytes, in both directions, and a text frame is a protocol error.
 */

/** One version, no negotiation: a worker that speaks another protocol is refused with a sentence. */
export const REMOTES_PROTOCOL = 'ferretry-remotes/1';

/** What a worker may offer to run. A name not in this list is refused at the hello, never stored. */
export const REMOTE_CAPABILITIES = ['android', 'ios', 'ipados', 'watchos', 'browser', 'proxy'] as const;
export type RemoteCapability = (typeof REMOTE_CAPABILITIES)[number];

/** A hello is a name and a short list; anything bigger is not a hello. */
export const HELLO_MAX_BYTES = 2_048;
export const WORKER_NAME_MAX = 64;
/** The most of one capability a worker can say it has (phones on one machine): a bound, not a promise. */
export const MAX_COUNT = 64;
/** The most a hello's count may SAY before it is not a count at all: a number past `MAX_COUNT` but within this is clipped to it, with a note. */
export const MAX_COUNT_SAID = 1_000_000;

const NO_CONTROL_CHARACTERS = /^[^\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+$/u;

/**
 * The worker's first message. `name` is what the worker CALLS itself: display only, never an identity (the device
 * key the session proved is the identity). `capabilities` are checked against {@link REMOTE_CAPABILITIES} by
 * `parseHello`, so the refusal can name the one it did not know.
 */
export const HelloShape = z.strictObject({
  t: z.literal('hello'),
  protocol: z.literal(REMOTES_PROTOCOL),
  /** Absence means an older worker without the inherited-launch guard. */
  proxyGuard: z.literal(2).optional(),
  name: z.string().trim().min(1).max(WORKER_NAME_MAX).regex(NO_CONTROL_CHARACTERS),
  capabilities: z
    .array(z.string().max(64))
    .min(1)
    .max(REMOTE_CAPABILITIES.length * 2),
  /**
   * How many of each it can run (`android` × 3), for names it also offered. Optional: a worker with one of each says nothing.
   * A count past {@link MAX_COUNT} is CAPPED by `parseHello` (and said so), never refused: a big phone farm still links.
   */
  counts: z.record(z.string().max(64), z.number().int().min(1).max(MAX_COUNT_SAID)).optional(),
});

export interface Hello {
  readonly proxyGuard?: 2;
  readonly name: string;
  readonly capabilities: readonly RemoteCapability[];
  readonly counts?: Counts;
}

export type Counts = Readonly<Partial<Record<RemoteCapability, number>>>;

export type HelloParse =
  | { readonly ok: true; readonly hello: Hello; readonly notes?: readonly string[] }
  | { readonly ok: false; readonly sentence: string };

const refuse = (sentence: string): HelloParse => ({ ok: false, sentence });

/**
 * The shape of a paired device's id. Access owns it (`PairedDeviceIdSchema`); a plugin contract may not import another's, so this
 * copy is pinned to that schema by `tests/unit/hello.test.ts`, which fails the moment the two disagree.
 */
const DEVICE_ID_SHAPE = /^fy_device_id_[A-Za-z0-9_-]{22}$/u;

/**
 * Whether a machine reference is SHAPED like a paired device's id. Such a reference names a worker by the id its session proved
 * and never by anything a worker said, so a worker may not call itself one and a lookup never reads one as a name.
 */
export const isDeviceIdShaped = (text: string): boolean => DEVICE_ID_SHAPE.test(text);

/** Reads a worker's first text frame. Every failure is ONE sentence the worker's log can print; nothing here throws. */
export function parseHello(text: string): HelloParse {
  if (text.length > HELLO_MAX_BYTES) return refuse('The hello is larger than a hello can be.');
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return refuse('The first message must be a hello in JSON.');
  }
  const parsed = HelloShape.safeParse(raw);
  if (!parsed.success)
    return refuse(
      `The first message must be a hello: {"t":"hello","protocol":"${REMOTES_PROTOCOL}","name":"…","capabilities":[…]}.`,
    );
  if (isDeviceIdShaped(parsed.data.name))
    return refuse(
      'A worker cannot call itself by a device id: its identity is the device id its session proved, never a name it says.',
    );
  const known: RemoteCapability[] = [];
  for (const offered of parsed.data.capabilities) {
    const capability = REMOTE_CAPABILITIES.find(name => name === offered);
    if (capability === undefined)
      return refuse(
        `This worker offers ${JSON.stringify(offered)}, which Ferretry cannot run. It can run: ${REMOTE_CAPABILITIES.join(', ')}.`,
      );
    if (known.includes(capability)) return refuse(`This worker lists ${capability} twice.`);
    known.push(capability);
  }
  const counts: Partial<Record<RemoteCapability, number>> = {};
  const notes: string[] = [];
  for (const [named, count] of Object.entries(parsed.data.counts ?? {})) {
    const capability = known.find(name => name === named);
    if (capability === undefined) return refuse(`This worker counts ${JSON.stringify(named)}, which it did not offer.`);
    counts[capability] = Math.min(count, MAX_COUNT);
    if (count > MAX_COUNT)
      notes.push(
        `This worker said ${count} for ${capability}; Ferretry lists at most ${MAX_COUNT}, so it shows ${MAX_COUNT}.`,
      );
  }
  return {
    ok: true,
    hello: {
      name: parsed.data.name,
      capabilities: known,
      ...(parsed.data.proxyGuard === undefined ? {} : { proxyGuard: parsed.data.proxyGuard }),
      ...(Object.keys(counts).length === 0 ? {} : { counts }),
    },
    ...(notes.length === 0 ? {} : { notes }),
  };
}

/** The daemon's answer to an accepted hello. */
export const WelcomeSchema = z.strictObject({
  t: z.literal('welcome'),
  protocol: z.literal(REMOTES_PROTOCOL),
  proxyGuard: z.literal(2).optional(),
  /** The worker's own id: its device id, as the owner's Machines list names it. */
  worker: z.string().min(1),
  /** Sentences for the worker's own log: what the daemon changed about its hello (a count clipped). Absent when nothing was. */
  notes: z.array(z.string().max(200)).max(8).optional(),
});
export type Welcome = z.infer<typeof WelcomeSchema>;

/** One live worker, as `GET /v1/remotes` lists it. Names and ids only: nothing the worker can run is secret. */
export const RemoteWorkerSchema = z.strictObject({
  proxyGuard: z.literal(2).optional(),
  id: z.string().min(1),
  name: z.string().min(1),
  capabilities: z.array(z.enum(REMOTE_CAPABILITIES)),
  /** How many of each, when the worker said (a phone machine: `android` × 3). */
  counts: z.partialRecord(z.enum(REMOTE_CAPABILITIES), z.number().int().min(1).max(MAX_COUNT)).optional(),
  /** When this link came up, ISO 8601. */
  linkedAt: z.string().min(1),
});
export type RemoteWorker = z.infer<typeof RemoteWorkerSchema>;

export const RemotesAnswerSchema = z.strictObject({ workers: z.array(RemoteWorkerSchema) });
export type RemotesAnswer = z.infer<typeof RemotesAnswerSchema>;
