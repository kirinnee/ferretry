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
export const REMOTE_CAPABILITIES = ['android', 'ios', 'watchos', 'browser', 'proxy'] as const;
export type RemoteCapability = (typeof REMOTE_CAPABILITIES)[number];

/** A hello is a name and a short list; anything bigger is not a hello. */
export const HELLO_MAX_BYTES = 2_048;
export const WORKER_NAME_MAX = 64;

const NO_CONTROL_CHARACTERS = /^[^\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+$/u;

/**
 * The worker's first message. `name` is what the worker CALLS itself: display only, never an identity (the device
 * key the session proved is the identity). `capabilities` are checked against {@link REMOTE_CAPABILITIES} by
 * `parseHello`, so the refusal can name the one it did not know.
 */
export const HelloShape = z.strictObject({
  t: z.literal('hello'),
  protocol: z.literal(REMOTES_PROTOCOL),
  name: z.string().trim().min(1).max(WORKER_NAME_MAX).regex(NO_CONTROL_CHARACTERS),
  capabilities: z
    .array(z.string().max(64))
    .min(1)
    .max(REMOTE_CAPABILITIES.length * 2),
});

export interface Hello {
  readonly name: string;
  readonly capabilities: readonly RemoteCapability[];
}

export type HelloParse =
  | { readonly ok: true; readonly hello: Hello }
  | { readonly ok: false; readonly sentence: string };

const refuse = (sentence: string): HelloParse => ({ ok: false, sentence });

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
  return { ok: true, hello: { name: parsed.data.name, capabilities: known } };
}

/** The daemon's answer to an accepted hello. */
export const WelcomeSchema = z.strictObject({
  t: z.literal('welcome'),
  protocol: z.literal(REMOTES_PROTOCOL),
  /** The worker's own id: its device id, as the owner's Machines list names it. */
  worker: z.string().min(1),
});
export type Welcome = z.infer<typeof WelcomeSchema>;

/** One live worker, as `GET /v1/remotes` lists it. Names and ids only: nothing the worker can run is secret. */
export const RemoteWorkerSchema = z.strictObject({
  id: z.string().min(1),
  name: z.string().min(1),
  capabilities: z.array(z.enum(REMOTE_CAPABILITIES)),
  /** When this link came up, ISO 8601. */
  linkedAt: z.string().min(1),
});
export type RemoteWorker = z.infer<typeof RemoteWorkerSchema>;

export const RemotesAnswerSchema = z.strictObject({ workers: z.array(RemoteWorkerSchema) });
export type RemotesAnswer = z.infer<typeof RemotesAnswerSchema>;
